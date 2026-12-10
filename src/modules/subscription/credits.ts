import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { LIMITS, tooLong, tooLongMessage } from "@/lib/input";
import { AccessDeniedError, currentActor, recordAudit, requirePermission } from "@/modules/auth";
import { lockCredits } from "./credit-lock";
import { NOT_SUBSCRIBED, SubscriptionError } from "./errors";
import { isModuleCode, moduleLabel } from "./modules";
import { creditUsages } from "./schema";
import { isSubscribed } from "./subscriptions";

// AI 크레딧 사용 기록(PRD 14.4-14).
// - AI 기능을 쓴 같은 트랜잭션에서 1건씩 남긴다. 질문·답변·문서 내용은 남기지 않는다.
// - 기록은 고치거나 지울 수 없다(DB 권한으로 막음). 바로잡기는 운영사가 반대 기록으로 한다.

export const FEATURE_MAX = 100;
// 한 번에 기록할 수 있는 크레딧 상한(입력 상한, 단가 확정 전 임시 안전장치)
export const CREDITS_MAX = 1_000_000;

function checkCredits(value: number, label: string) {
  if (!Number.isInteger(value) || value < 1 || value > CREDITS_MAX) {
    throw new SubscriptionError(
      `${label}은(는) 1 이상 ${CREDITS_MAX.toLocaleString()} 이하의 정수여야 합니다.`,
    );
  }
}

async function thisMonth(tx: Tx) {
  const result = await tx.execute(sql`select date_trunc('month', app_today())::date::text as m`);
  return (result.rows[0] as { m: string }).m;
}

// AI 기능을 쓴 사용자 문맥에서 부른다. 오늘 구독 중이 아닌 모듈은 거부한다.
export async function recordCreditUsage(
  tx: Tx,
  input: { module: string; feature: string; credits: number },
) {
  await lockCredits(tx);
  const actor = await currentActor(tx);
  if (actor?.kind !== "user") {
    throw new AccessDeniedError("로그인한 사용자만 AI 기능을 쓸 수 있습니다.", {
      action: "credit.use",
    });
  }
  if (!isModuleCode(input.module)) throw new SubscriptionError("없는 모듈입니다.");
  const feature = input.feature?.trim() ?? "";
  if (!feature) throw new SubscriptionError("기능 이름을 입력하세요.");
  if (tooLong(feature, FEATURE_MAX)) {
    throw new SubscriptionError(tooLongMessage("기능 이름", FEATURE_MAX));
  }
  checkCredits(input.credits, "크레딧");
  if (!(await isSubscribed(tx, input.module))) throw new SubscriptionError(NOT_SUBSCRIBED);
  // 사용자는 기록을 읽을 수 없으므로(시스템 관리자만) 돌려받지 않고 ID를 미리 만든다
  const id = crypto.randomUUID();
  await tx.insert(creditUsages).values({
    id,
    kind: "use",
    module: input.module,
    feature,
    credits: input.credits,
    userId: actor.userId,
    billingMonth: await thisMonth(tx),
  });
  return { id };
}

// 운영사: 잘못된 사용 기록 바로잡기(고객사 문의 또는 운영사 자체 점검).
// 원래 기록을 지정하고 뺄 크레딧(양수)과 사유를 받아 반대(마이너스) 기록을 추가한다.
// 원래 기록의 달 합계에 반영하고, 원래 기록에서 남은 크레딧을 넘을 수 없다. 해지한 모듈도 가능.
export async function correctCreditUsage(
  tx: Tx,
  input: { usageId: string; credits: number; reason: string; expectedRemaining?: number },
) {
  await lockCredits(tx);
  const actor = await currentActor(tx);
  if (actor?.kind !== "system") {
    throw new AccessDeniedError("운영사만 할 수 있습니다.", {
      action: "credit.correct",
      targetType: "credit_usage",
      targetId: input.usageId,
    });
  }
  const reason = input.reason?.trim() ?? "";
  if (!reason) throw new SubscriptionError("사유를 입력하세요.");
  if (tooLong(reason, LIMITS.text))
    throw new SubscriptionError(tooLongMessage("사유", LIMITS.text));
  checkCredits(input.credits, "바로잡을 크레딧");
  // 원기록은 수정 권한이 없으므로 같은 원기록의 정정만 트랜잭션 잠금으로 직렬화한다.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(app_tenant_id()::text || ':credit:' || ${input.usageId}::uuid::text, 0))`,
  );
  const [original] = await tx
    .select()
    .from(creditUsages)
    .where(and(eq(creditUsages.id, input.usageId), eq(creditUsages.kind, "use")));
  if (!original) throw new SubscriptionError("없는 사용 기록입니다.");
  const [{ corrected }] = await tx
    .select({ corrected: sql<number>`coalesce(sum(${creditUsages.credits}), 0)::int` })
    .from(creditUsages)
    .where(eq(creditUsages.correctsId, original.id));
  const remaining = original.credits + corrected;
  if (input.expectedRemaining !== undefined && input.expectedRemaining !== remaining) {
    throw new SubscriptionError(
      "원래 크레딧 기록이 다른 요청에서 바로잡혔습니다. 새로고침 후 다시 확인하세요.",
    );
  }
  if (input.credits > remaining) {
    throw new SubscriptionError(
      `원래 기록에서 남은 크레딧(${remaining})보다 많이 바로잡을 수 없습니다.`,
    );
  }
  const id = crypto.randomUUID();
  await tx.insert(creditUsages).values({
    id,
    kind: "correction",
    module: original.module,
    feature: original.feature,
    credits: -input.credits,
    billingMonth: original.billingMonth,
    correctsId: original.id,
    reason,
  });
  await recordAudit(tx, {
    action: "credit.correct",
    targetType: "credit_usage",
    targetId: original.id,
    detail: {
      operator: true,
      correctionId: id,
      module: original.module,
      billingMonth: original.billingMonth,
      credits: -input.credits,
      reason,
    },
  });
  return { id };
}

// 시스템 관리자: 월별·모듈별 합계(바로잡기 반영). 달은 고객사 시간대 기준.
export async function creditMonthlyTotals(tx: Tx) {
  await requirePermission(tx, "admin", { action: "credit.view" });
  const rows = await tx
    .select({
      month: creditUsages.billingMonth,
      module: creditUsages.module,
      total: sql<number>`sum(${creditUsages.credits})::int`,
      used: sql<number>`coalesce(sum(${creditUsages.credits}) filter (where ${creditUsages.kind} = 'use'), 0)::int`,
      corrected: sql<number>`coalesce(sum(${creditUsages.credits}) filter (where ${creditUsages.kind} = 'correction'), 0)::int`,
      count: sql<number>`(count(*) filter (where ${creditUsages.kind} = 'use'))::int`,
    })
    .from(creditUsages)
    .groupBy(creditUsages.billingMonth, creditUsages.module)
    .orderBy(desc(creditUsages.billingMonth), asc(creditUsages.module));
  return rows.map((r) => ({ ...r, month: r.month.slice(0, 7), label: moduleLabel(r.module) }));
}

// 시스템 관리자(운영사 명령도 사용): 건별 내역. month는 "2026-11".
export async function listCreditUsages(tx: Tx, filter: { month?: string } = {}) {
  await requirePermission(tx, "admin", { action: "credit.view" });
  if (filter.month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(filter.month)) {
    throw new SubscriptionError("달은 2026-11 같은 형식으로 입력하세요.");
  }
  const rows = await tx
    .select({
      id: creditUsages.id,
      kind: creditUsages.kind,
      module: creditUsages.module,
      feature: creditUsages.feature,
      credits: creditUsages.credits,
      // 사용한 사람(계정 이메일). 계정은 auth 모듈 테이블이라 열 이름으로만 참조한다
      userEmail: sql<
        string | null
      >`(select u.email from users u where u.id = ${creditUsages.userId})`,
      month: creditUsages.billingMonth,
      occurredAt: creditUsages.occurredAt,
      correctsId: creditUsages.correctsId,
      reason: creditUsages.reason,
    })
    .from(creditUsages)
    .where(filter.month ? eq(creditUsages.billingMonth, `${filter.month}-01`) : sql`true`)
    .orderBy(asc(creditUsages.occurredAt));
  return rows.map((r) => ({ ...r, month: r.month.slice(0, 7), label: moduleLabel(r.module) }));
}
