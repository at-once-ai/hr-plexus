import { createHmac } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { helpdeskRequestKey } from "@/config/env";
import type { Tx } from "@/db/client";
import { AccessDeniedError, currentActor, recordAudit, requirePermission } from "@/modules/auth";
import { requireSubscribed } from "@/modules/subscription";
import { lockCredits } from "@/modules/subscription/credit-lock";
import { creditUsages } from "@/modules/subscription/schema";
import {
  helpdeskCreditAlerts,
  helpdeskCreditBudget,
  helpdeskCreditGrants,
  helpdeskCreditMonths,
  helpdeskCreditRequests,
} from "./credit-schema";
import { conflict, HelpdeskError, idOf, notFound, plainText, revisionOf } from "./fields";
import { helpdeskVersions } from "./schema";

export const HELPDESK_ANSWER_FEATURE = "helpdesk.answer";
type Scope = { tenant: string; user: string | null; month: string };
// context는 대화 요청의 이전 질문과 선택이다. 같은 ID로 이것만 바꿔도 다른 요청으로 본다.
type RequestInput = { requestId: string; question: string; context?: string };
const fingerprintOf = (key: Buffer, c: Scope, id: string, input: RequestInput) =>
  createHmac("sha256", key)
    .update(
      JSON.stringify(
        input.context === undefined
          ? ["helpdesk-request-v1", c.tenant, c.user, id, input.question]
          : ["helpdesk-conversation-v1", c.tenant, c.user, id, input.question, input.context],
      ),
    )
    .digest("hex");
const stateError = () =>
  new HelpdeskError("STATE", "요청 처리 상태를 다시 확인하세요. 자동 재호출하지 마세요.");

async function scope(tx: Tx, system = false): Promise<Scope> {
  await lockCredits(tx);
  const actor = await currentActor(tx);
  if (system && actor?.kind !== "system")
    throw new AccessDeniedError("서버 운영 명령에서만 처리할 수 있습니다.", {
      action: "helpdesk.credit.manage",
    });
  const result = await tx.execute(
    sql`select app_tenant_id() as tenant,app_user_id() as "user",date_trunc('month',app_today())::date::text as month,app_helpdesk_actor() as ok`,
  );
  const row = result.rows[0] as Scope & { ok: boolean };
  if (!row.ok || (!system && (actor?.kind !== "user" || !row.user))) throw notFound();
  return row;
}
async function ensureMonth(tx: Tx, c: Scope) {
  await tx
    .insert(helpdeskCreditMonths)
    .values({ tenantId: c.tenant, month: c.month })
    .onConflictDoNothing();
}
async function totals(tx: Tx, month: string) {
  const result = await tx.execute(sql`select * from helpdesk_credit_totals(${month}::date)`);
  const b = result.rows[0] as Record<
    "used" | "held" | "extra" | "cap" | "revision",
    number | string
  >;
  const v = {
    used: Number(b.used),
    reserved: Number(b.held),
    extra: Number(b.extra),
    limit: Number(b.cap),
    revision: Number(b.revision),
  };
  return { month, ...v, available: Math.max(0, v.limit + v.extra - v.used - v.reserved) };
}
// 무엇을 기다리거나 확인해야 하는지 알 수 있도록 DB가 구분한 한도를 그대로 옮긴다.
function limitMessage(cause: string) {
  if (cause.includes("rate limit"))
    return "질문이 짧은 시간에 몰렸습니다. 1분 뒤 다시 보내 주세요.";
  if (cause.includes("concurrency limit"))
    return "처리 중이거나 결과가 확인되지 않은 질문이 있습니다. 잠시 뒤 다시 보내고, 계속되면 관리자에게 문의하세요.";
  if (cause.includes("global budget limit"))
    return "오늘 시험할 수 있는 전체 질문 수를 모두 썼습니다. 한국 시간 오전 9시 이후 다시 이용해 주세요.";
  if (cause.includes("credit limit"))
    return "이번 달 크레딧을 모두 썼습니다. 시스템 관리자에게 문의하세요.";
  return "크레딧 또는 공유 요청 한도에 도달했습니다. 처리 상태를 확인하세요.";
}
async function atomic<T>(tx: Tx, fn: (sp: Tx) => Promise<T>): Promise<T> {
  try {
    return await tx.transaction(fn);
  } catch (error) {
    const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
    if (cause?.code === "23505") throw conflict();
    if (cause?.code === "23514" && /limit|commitments/.test(cause.message ?? ""))
      throw new HelpdeskError("LIMIT", limitMessage(cause.message ?? ""));
    throw error;
  }
}

// 서버 전용 상태 기계. 공급자 호출/답변 생성/원문 저장은 하지 않는다.
// 후속 호출기는 reserve→커밋→beginCall→커밋→DB 밖 단일 호출→commitAnswer로 연결한다.
export class HelpdeskCredits {
  constructor(
    private readonly key: () => Buffer = helpdeskRequestKey,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async balance(tx: Tx) {
    const c = await scope(tx);
    await requirePermission(tx, "admin", { action: "helpdesk.credit.view" });
    await requireSubscribed(tx, "hr_ops");
    const b = await totals(tx, c.month);
    const notifications = await tx
      .select({ stage: helpdeskCreditAlerts.stage })
      .from(helpdeskCreditAlerts)
      .where(
        and(eq(helpdeskCreditAlerts.tenantId, c.tenant), eq(helpdeskCreditAlerts.month, c.month)),
      )
      .orderBy(asc(helpdeskCreditAlerts.stage));
    return { ...b, testCredits: true, notifications: notifications.map((n) => n.stage) };
  }

  async setLimit(tx: Tx, input: { limit: number; expectedRevision: number }) {
    const c = await scope(tx);
    await requirePermission(tx, "admin", { action: "helpdesk.credit.limit" });
    await requireSubscribed(tx, "hr_ops");
    revisionOf(input.expectedRevision);
    if (!Number.isInteger(input.limit) || input.limit < 0 || input.limit > 1000)
      throw new HelpdeskError("INPUT", "월 기본 상한은 0~1000 테스트 크레딧입니다.");
    return atomic(tx, async (sp) => {
      await ensureMonth(sp, c);
      const b = await totals(sp, c.month);
      if (b.revision !== input.expectedRevision) throw conflict();
      if (b.used + b.reserved > input.limit + b.extra)
        throw new HelpdeskError("LIMIT", "확정 사용량과 예약량보다 낮게 설정할 수 없습니다.");
      await sp
        .update(helpdeskCreditMonths)
        .set({ limit: input.limit, revision: b.revision + 1 })
        .where(
          and(eq(helpdeskCreditMonths.tenantId, c.tenant), eq(helpdeskCreditMonths.month, c.month)),
        );
      await recordAudit(sp, {
        action: "helpdesk.credit.limit",
        detail: { month: c.month, limit: input.limit, revision: b.revision + 1 },
      });
      return totals(sp, c.month);
    });
  }

  async approveExtra(
    tx: Tx,
    input: {
      amount: number;
      mode: "prepaid" | "postpaid";
      basis: string;
      expectedRevision: number;
    },
  ) {
    const c = await scope(tx, true);
    await requireSubscribed(tx, "hr_ops");
    revisionOf(input.expectedRevision);
    const basis = plainText(input.basis, 2000, true);
    if (
      !Number.isInteger(input.amount) ||
      input.amount < 1 ||
      input.amount > 1_000_000 ||
      !["prepaid", "postpaid"].includes(input.mode)
    )
      throw new HelpdeskError("INPUT", "수기 승인 유형·추가량을 확인하세요.");
    return atomic(tx, async (sp) => {
      await ensureMonth(sp, c);
      const b = await totals(sp, c.month);
      if (b.revision !== input.expectedRevision) throw conflict();
      const id = crypto.randomUUID();
      await sp.insert(helpdeskCreditGrants).values({
        id,
        tenantId: c.tenant,
        month: c.month,
        amount: input.amount,
        mode: input.mode,
        basis,
      });
      await sp
        .update(helpdeskCreditMonths)
        .set({ revision: b.revision + 1 })
        .where(
          and(eq(helpdeskCreditMonths.tenantId, c.tenant), eq(helpdeskCreditMonths.month, c.month)),
        );
      await recordAudit(sp, {
        action: "helpdesk.credit.approve",
        targetType: "credit_grant",
        targetId: id,
        detail: {
          month: c.month,
          amount: input.amount,
          mode: input.mode,
          revision: b.revision + 1,
        },
      });
      return { id, ...(await totals(sp, c.month)) };
    });
  }

  // 기본0인 공유 시험 요청 상한. 실제 유료 예산/LLM 활성화를 대신하지 않는다.
  async setTestBudget(tx: Tx, input: { dailyLimit: number; expectedRevision: number }) {
    await scope(tx, true);
    if (!Number.isInteger(input.dailyLimit) || input.dailyLimit < 0 || input.dailyLimit > 100_000)
      throw new HelpdeskError("INPUT", "공유 시험 요청 한도를 확인하세요.");
    revisionOf(input.expectedRevision);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('helpdesk:global-budget',0))`,
    );
    const [b] = await tx.select().from(helpdeskCreditBudget).where(eq(helpdeskCreditBudget.id, 1));
    if (!b || b.revision !== input.expectedRevision) throw conflict();
    await tx
      .update(helpdeskCreditBudget)
      .set({ dailyLimit: input.dailyLimit, revision: b.revision + 1 })
      .where(eq(helpdeskCreditBudget.id, 1));
    await recordAudit(tx, {
      action: "helpdesk.credit.test_budget",
      detail: { dailyLimit: input.dailyLimit, revision: b.revision + 1 },
    });
    return { revision: b.revision + 1 };
  }

  async reserve(tx: Tx, input: RequestInput) {
    const c = await scope(tx);
    await requireSubscribed(tx, "hr_ops");
    const id = idOf(input.requestId);
    plainText(input.question, 2000, true);
    const key = this.key();
    if (key.length !== 32) throw new HelpdeskError("CRYPTO", "요청 지문 키 설정을 확인하세요.");
    const fingerprint = fingerprintOf(key, c, id, input);
    const [existing] = await tx
      .select()
      .from(helpdeskCreditRequests)
      .where(and(eq(helpdeskCreditRequests.tenantId, c.tenant), eq(helpdeskCreditRequests.id, id)));
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw conflict();
      return { id, state: existing.state, fresh: false };
    }
    return atomic(tx, async (sp) => {
      await ensureMonth(sp, c);
      await sp
        .insert(helpdeskCreditRequests)
        .values({ id, tenantId: c.tenant, userId: c.user as string, month: c.month, fingerprint });
      await recordAudit(sp, {
        action: "helpdesk.credit.reserve",
        targetType: "helpdesk_request",
        targetId: id,
      });
      return { id, state: "reserved" as const, fresh: true };
    });
  }

  // 거부/disabled 응답도 이전에 처리한 동일ID의 다른 본문을 덮어쓰지 않는다.
  async checkExisting(tx: Tx, input: RequestInput) {
    const c = await scope(tx);
    await requireSubscribed(tx, "hr_ops");
    const id = idOf(input.requestId);
    plainText(input.question, 2000, true);
    const key = this.key();
    if (key.length !== 32) throw new HelpdeskError("CRYPTO", "요청 지문 키 설정을 확인하세요.");
    const fingerprint = fingerprintOf(key, c, id, input);
    const [r] = await tx
      .select()
      .from(helpdeskCreditRequests)
      .where(and(eq(helpdeskCreditRequests.tenantId, c.tenant), eq(helpdeskCreditRequests.id, id)));
    if (!r) return null;
    if (r.fingerprint !== fingerprint) throw conflict();
    return {
      id: r.id,
      state: r.state,
      credits: r.state === "used" ? 1 : r.state === "released" ? 0 : null,
    };
  }

  private async request(tx: Tx, c: Scope, value: string) {
    const id = idOf(value);
    const [r] = await tx
      .select()
      .from(helpdeskCreditRequests)
      .where(and(eq(helpdeskCreditRequests.tenantId, c.tenant), eq(helpdeskCreditRequests.id, id)));
    if (!r) throw notFound();
    return r;
  }

  async status(tx: Tx, requestId: string) {
    const c = await scope(tx);
    const r = await this.request(tx, c, requestId);
    return {
      id: r.id,
      state: r.state,
      credits: r.state === "used" ? 1 : r.state === "released" ? 0 : null,
      responseRecoverable: false,
    };
  }

  async beginCall(tx: Tx, requestId: string) {
    const c = await scope(tx);
    await requireSubscribed(tx, "hr_ops");
    const r = await this.request(tx, c, requestId);
    if (r.state !== "reserved") return { invoke: false };
    if (r.month !== c.month) throw stateError();
    await tx
      .update(helpdeskCreditRequests)
      .set({ state: "calling" })
      .where(eq(helpdeskCreditRequests.id, r.id));
    return { invoke: true };
  }

  // 정상 답변/인용 검증을 마친 서버 코드만 호출한다. 호출기 자체는 D11-4에서 연결한다.
  async commitAnswer(tx: Tx, requestId: string, evidenceVersionIds: string[]) {
    const c = await scope(tx);
    await requireSubscribed(tx, "hr_ops");
    const r = await this.request(tx, c, requestId);
    if (r.state === "used") return { state: "used" as const, fresh: false };
    if (r.state !== "calling" || r.month !== c.month) throw stateError();
    if (
      !Array.isArray(evidenceVersionIds) ||
      evidenceVersionIds.length < 1 ||
      // 용건 3개에 근거가 5개씩일 때까지 받는다.
      evidenceVersionIds.length > 15
    )
      throw stateError();
    const ids = [...new Set(evidenceVersionIds.map(idOf))];
    const evidence = await tx
      .select({ id: helpdeskVersions.id })
      .from(helpdeskVersions)
      .where(
        and(
          eq(helpdeskVersions.tenantId, c.tenant),
          inArray(helpdeskVersions.id, ids),
          eq(helpdeskVersions.status, "published"),
          sql`${helpdeskVersions.effectiveFrom}<=app_today() and (${helpdeskVersions.effectiveTo} is null or ${helpdeskVersions.effectiveTo}>=app_today())`,
        ),
      );
    if (evidence.length !== ids.length) throw stateError();
    return atomic(tx, async (sp) => {
      const usageId = crypto.randomUUID();
      // 예약을 사용 상태로 먼저 바꾼다. 지연 FK/트리거가 같은 커밋의 원장을 검사한다.
      await sp
        .update(helpdeskCreditRequests)
        .set({ state: "used", usageId })
        .where(eq(helpdeskCreditRequests.id, r.id));
      await sp.insert(creditUsages).values({
        id: usageId,
        kind: "use",
        module: "hr_ops",
        feature: HELPDESK_ANSWER_FEATURE,
        credits: 1,
        userId: c.user,
        billingMonth: r.month,
      });
      await recordAudit(sp, {
        action: "helpdesk.credit.use",
        targetType: "helpdesk_request",
        targetId: r.id,
        detail: { usageId },
      });
      return { state: "used" as const, fresh: true };
    });
  }

  async finishWithoutAnswer(
    tx: Tx,
    requestId: string,
    result: "not_called" | "failed" | "withheld" | "unknown",
  ) {
    const c = await scope(tx);
    const r = await this.request(tx, c, requestId);
    if (!["not_called", "failed", "withheld", "unknown"].includes(result)) throw stateError();
    if (r.state === "released") return { state: "released" as const };
    if (r.state === "reserved" && result !== "not_called") throw stateError();
    if (r.state !== "reserved" && r.state !== "calling") throw stateError();
    if (r.state === "calling" && result === "not_called") throw stateError();
    const state = result === "unknown" ? "unknown" : "released";
    await tx
      .update(helpdeskCreditRequests)
      .set({ state })
      .where(eq(helpdeskCreditRequests.id, r.id));
    await recordAudit(tx, {
      action: "helpdesk.credit.finish",
      targetType: "helpdesk_request",
      targetId: r.id,
      detail: { state, result },
    });
    return { state };
  }

  async expireStale(tx: Tx) {
    const c = await scope(tx, true);
    // 5분은 미완료 처리의 기술적 점검 간격. 호출 중인 예약은 자동 해제하지 않는다.
    const rows = await tx
      .select()
      .from(helpdeskCreditRequests)
      .where(
        and(
          eq(helpdeskCreditRequests.tenantId, c.tenant),
          inArray(helpdeskCreditRequests.state, ["reserved", "calling"]),
          sql`${helpdeskCreditRequests.updatedAt}<${this.now()}::timestamptz-interval '5 minutes'`,
        ),
      )
      .orderBy(asc(helpdeskCreditRequests.id))
      .limit(50);
    for (const r of rows) {
      const state = r.state === "reserved" ? "released" : "unknown";
      await tx
        .update(helpdeskCreditRequests)
        .set({ state })
        .where(eq(helpdeskCreditRequests.id, r.id));
      await recordAudit(tx, {
        action: "helpdesk.credit.expire",
        targetType: "helpdesk_request",
        targetId: r.id,
        detail: { state },
      });
    }
    return { count: rows.length };
  }

  // 세션/구독 회수 뒤의 정리도 원문 없이 가능해야 한다. 시스템은 정상 답변 과금은 할 수 없다.
  async finishBySystem(
    tx: Tx,
    requestId: string,
    userId: string,
    result: "not_called" | "withheld" | "failed" | "unknown",
  ) {
    const c = await scope(tx, true);
    const r = await this.request(tx, c, requestId);
    if (
      r.userId !== idOf(userId) ||
      !["not_called", "withheld", "failed", "unknown"].includes(result)
    )
      throw stateError();
    if (r.state === "used" || r.state === "released" || r.state === "unknown")
      return { state: r.state };
    if (r.state === "reserved" && result !== "not_called") throw stateError();
    if (r.state === "calling" && result === "not_called") throw stateError();
    const state = result === "unknown" ? "unknown" : "released";
    await tx
      .update(helpdeskCreditRequests)
      .set({ state })
      .where(eq(helpdeskCreditRequests.id, r.id));
    await recordAudit(tx, {
      action: "helpdesk.credit.finish",
      targetType: "helpdesk_request",
      targetId: r.id,
      detail: { state, result, system: true },
    });
    return { state };
  }

  async resolveUnknown(tx: Tx, requestId: string, confirmation: "confirmed_no_answer") {
    const c = await scope(tx, true);
    if (confirmation !== "confirmed_no_answer") throw stateError();
    const r = await this.request(tx, c, requestId);
    if (r.state !== "unknown") throw stateError();
    await tx
      .update(helpdeskCreditRequests)
      .set({ state: "released" })
      .where(eq(helpdeskCreditRequests.id, r.id));
    await recordAudit(tx, {
      action: "helpdesk.credit.resolve",
      targetType: "helpdesk_request",
      targetId: r.id,
      detail: { confirmation },
    });
    return { state: "released" as const };
  }
}
export const helpdeskCredits = new HelpdeskCredits();
