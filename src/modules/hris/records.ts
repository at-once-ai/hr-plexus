import { and, asc, desc, eq, sql } from "drizzle-orm";
import { EnvError, type RecordKeys, recordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import {
  currentActor,
  myEmployeeId,
  recordAudit,
  recordView,
  requirePermission,
  todayOf,
} from "@/modules/auth";
import { employeeAsOf } from "@/modules/core-hr";
import { requireSubscribed, SubscriptionError } from "@/modules/subscription";
import { type Address, seal, unseal } from "./crypto";
import {
  CardError,
  type CardRow,
  editable,
  FIELD_KEYS,
  mergeRows,
  normalizePhoneDigits,
  reasonOf,
  SECTIONS,
  type Section,
  type Settings,
  sectionNeedsReveal,
  sectionOf,
  UUID,
  versionOf,
  visibleRows,
} from "./fields";
import { cardBlocks, cardRequests, cardSettings, cardVersions } from "./schema";

type Payload = { rows: CardRow[]; reason: string; fields?: string[] };
type Scope = { tenant: string; user: string | null; hr: boolean; own: boolean };
const unavailable = () =>
  new CardError("NOT_FOUND", "정보를 찾을 수 없거나 사용할 권한이 없습니다.");
const conflict = () =>
  new CardError("CONFLICT", "정보가 변경됐습니다. 다시 조회한 뒤 수정하거나 요청하세요.");
const sectionCondition = (employee: string, section: Section) =>
  and(eq(cardBlocks.employeeId, employee), eq(cardBlocks.section, section));

async function context(tx: Tx) {
  await requireSubscribed(tx, "hris");
  const r = await tx.execute(
    sql`select app_tenant_id() as tenant, app_user_id() as user, app_record_actor() as ok`,
  );
  const row = r.rows[0] as { tenant: string; user: string | null; ok: boolean };
  if (!row.ok) throw unavailable();
  return row;
}
async function target(
  tx: Tx,
  employee: string,
  mode: "read" | "hr" | "own" = "read",
): Promise<Scope> {
  const c = await context(tx);
  if (!UUID.test(employee)) throw unavailable();
  const r = await tx.execute(
    sql`select app_record_hr(e.id) as hr, app_record_self(e.id) as own from employees e where e.id = ${employee} and e.registered`,
  );
  const row = r.rows[0] as { hr: boolean; own: boolean } | undefined;
  if (!row || !(mode === "hr" ? row.hr : mode === "own" ? row.own : row.hr || row.own))
    throw unavailable();
  return { ...c, ...row };
}
const address = (
  scope: Scope | { tenant: string },
  employee: string,
  section: string,
  version: string | number,
  purpose: Address["purpose"],
): Address => ({ tenant: scope.tenant, employee, section, version: String(version), purpose });

// 암호 제공자는 운영에서는 env.ts만 사용한다. 시험은 별도 합성 키 묶음을 주입한다.
export class RecordCards {
  constructor(private readonly keys: () => RecordKeys = recordKeys) {}

  async settings(tx: Tx) {
    await context(tx);
    const [row] = await tx.select().from(cardSettings);
    return {
      version: row?.version ?? 0,
      enabled: Object.fromEntries(
        FIELD_KEYS.map((key) => [key, row?.enabled[key] === true]),
      ) as Settings,
    };
  }

  async configure(tx: Tx, expected: number, patch: Record<string, unknown>) {
    await lockTimeline(tx);
    await context(tx);
    await requirePermission(tx, "admin", { action: "record.settings" });
    versionOf(expected);
    const current = await this.settings(tx);
    if (current.version !== expected) throw conflict();
    if (!patch || typeof patch !== "object" || Array.isArray(patch))
      throw new CardError("INPUT", "수집 설정을 확인하세요.");
    const enabled = { ...current.enabled };
    for (const [key, value] of Object.entries(patch)) {
      if (!FIELD_KEYS.includes(key) || typeof value !== "boolean")
        throw new CardError("INPUT", "수집 설정을 확인하세요.");
      enabled[key] = value;
    }
    const fields = FIELD_KEYS.filter((key) => enabled[key] !== current.enabled[key]);
    if (!fields.length) throw new CardError("NO_CHANGE", "바뀐 항목이 없습니다.");
    return tx.transaction(async (sp) => {
      const version = current.version + 1;
      await sp
        .insert(cardSettings)
        .values({ version, enabled })
        .onConflictDoUpdate({ target: cardSettings.tenantId, set: { version, enabled } });
      await recordAudit(sp, { action: "record.settings", detail: { version, fields } });
      return version;
    });
  }

  private async current(tx: Tx, scope: Scope, employee: string, section: Section) {
    const [block] = await tx.select().from(cardBlocks).where(sectionCondition(employee, section));
    if (!block) return { version: 0, rows: [] as CardRow[] };
    const [version] = await tx
      .select()
      .from(cardVersions)
      .where(
        and(
          eq(cardVersions.employeeId, employee),
          eq(cardVersions.section, section),
          eq(cardVersions.version, block.version),
        ),
      );
    if (!version) throw unavailable();
    const payload = unseal<Payload>(
      version.sealed,
      address(scope, employee, section, block.version, "version"),
      this.keys(),
    );
    return { version: block.version, rows: payload.rows };
  }

  async card(tx: Tx, employee: string, reveal?: Section) {
    const scope = await target(tx, employee);
    if (reveal !== undefined) sectionOf(reveal);
    const settings = await this.settings(tx);
    const view = await employeeAsOf(tx, employee, await todayOf(tx));
    if (!view) throw unavailable();
    const sections = [];
    for (const section of Object.keys(SECTIONS) as Section[]) {
      if (
        !Object.keys(SECTIONS[section].fields).some((key) => settings.enabled[`${section}.${key}`])
      ) {
        sections.push({
          section,
          version: 0,
          rows: [] as CardRow[],
          canEdit: false,
          revealed: false,
        });
        continue;
      }
      const current = await this.current(tx, scope, employee, section);
      const revealed = !sectionNeedsReveal(section, settings.enabled) || reveal === section;
      sections.push({
        section,
        version: current.version,
        rows: visibleRows(section, current.rows, settings.enabled, revealed),
        canEdit: scope.hr && editable(settings.enabled, section) && revealed,
        revealed,
      });
    }
    await recordView(tx, {
      action: "record.view",
      targetType: "employee",
      targetId: employee,
      detail: { ...(reveal ? { section: reveal } : {}) },
    });
    return {
      employee: {
        id: view.id,
        name: view.name,
        empNo: view.empNo,
        hireDate: view.hireDate,
        org: view.org?.name ?? "-",
        status: view.status,
      },
      sections,
      settings,
      hr: scope.hr,
      own: scope.own,
    };
  }

  private async persist(
    tx: Tx,
    scope: Scope,
    employee: string,
    section: Section,
    version: number,
    rows: CardRow[],
    reason: string,
  ) {
    const next = version + 1;
    const sealed = seal(
      { rows, reason },
      address(scope, employee, section, next, "version"),
      this.keys(),
    );
    await tx
      .insert(cardVersions)
      .values({ employeeId: employee, section, version: next, sealed, changedBy: scope.user });
    await tx
      .insert(cardBlocks)
      .values({ employeeId: employee, section, version: next })
      .onConflictDoUpdate({
        target: [cardBlocks.tenantId, cardBlocks.employeeId, cardBlocks.section],
        set: { version: next },
      });
    await recordAudit(tx, {
      action: "record.change",
      targetType: "employee",
      targetId: employee,
      detail: { section, version: next },
    });
    return next;
  }

  async save(
    tx: Tx,
    employee: string,
    sectionInput: string,
    expected: number,
    input: unknown,
    reasonInput: unknown,
  ) {
    await lockTimeline(tx);
    const section = sectionOf(sectionInput);
    const scope = await target(tx, employee, "hr");
    const reason = reasonOf(reasonInput);
    versionOf(expected);
    const settings = await this.settings(tx);
    const current = await this.current(tx, scope, employee, section);
    if (current.version !== expected) throw conflict();
    const rows = mergeRows(section, input, current.rows, settings.enabled, await todayOf(tx));
    if (JSON.stringify(rows) === JSON.stringify(current.rows))
      throw new CardError("NO_CHANGE", "바뀐 값이 없습니다.");
    return tx.transaction((sp) =>
      this.persist(sp, scope, employee, section, expected, rows, reason),
    );
  }

  async history(tx: Tx, employee: string, reveal?: Section) {
    const scope = await target(tx, employee, "hr");
    if (reveal !== undefined) sectionOf(reveal);
    const settings = await this.settings(tx);
    const versions = await tx
      .select()
      .from(cardVersions)
      .where(eq(cardVersions.employeeId, employee))
      .orderBy(asc(cardVersions.section), asc(cardVersions.version));
    const prior = new Map<string, CardRow[]>();
    const result = versions
      .filter((version) =>
        Object.keys(SECTIONS[sectionOf(version.section)].fields).some(
          (f) => settings.enabled[`${version.section}.${f}`],
        ),
      )
      .map((version) => {
        const section = sectionOf(version.section);
        const data = unseal<Payload>(
          version.sealed,
          address(scope, employee, section, version.version, "version"),
          this.keys(),
        );
        const full = !sectionNeedsReveal(section, settings.enabled) || reveal === section;
        const before = visibleRows(section, prior.get(section) ?? [], settings.enabled, full);
        prior.set(section, data.rows);
        return {
          section,
          version: version.version,
          before,
          after: visibleRows(section, data.rows, settings.enabled, full),
          reason:
            full &&
            Object.keys(SECTIONS[section].fields).every((f) => settings.enabled[`${section}.${f}`])
              ? data.reason
              : "전체 보기와 수집 설정을 확인하세요.",
          by: version.changedBy,
          at: version.changedAt,
        };
      });
    await recordView(tx, {
      action: "record.history",
      targetType: "employee",
      targetId: employee,
      detail: { ...(reveal ? { section: reveal } : {}) },
    });
    return result.reverse();
  }

  async request(
    tx: Tx,
    employee: string,
    sectionInput: string,
    expected: number,
    input: unknown,
    reasonInput: unknown,
  ) {
    await lockTimeline(tx);
    const section = sectionOf(sectionInput);
    if (section !== "family" && section !== "bank")
      throw new CardError("INPUT", "가족·계좌 변경만 요청할 수 있습니다.");
    const scope = await target(tx, employee, "own");
    if (!scope.user) throw unavailable();
    const reason = reasonOf(reasonInput);
    versionOf(expected);
    const settings = await this.settings(tx);
    const current = await this.current(tx, scope, employee, section);
    if (current.version !== expected) throw conflict();
    const pending = await tx
      .select({ id: cardRequests.id })
      .from(cardRequests)
      .where(
        and(
          eq(cardRequests.employeeId, employee),
          eq(cardRequests.section, section),
          eq(cardRequests.status, "pending"),
        ),
      );
    if (pending.length)
      throw new CardError("PENDING", "기존 대기 요청을 취소하거나 처리한 뒤 다시 요청하세요.");
    const rows = mergeRows(section, input, current.rows, settings.enabled, await todayOf(tx));
    if (JSON.stringify(rows) === JSON.stringify(current.rows))
      throw new CardError("NO_CHANGE", "바뀐 값이 없습니다.");
    const fields = Object.keys(SECTIONS[section].fields).filter(
      (f) => settings.enabled[`${section}.${f}`],
    );
    const id = crypto.randomUUID();
    const sealed = seal(
      { rows, reason, fields },
      address(scope, employee, section, id, "request"),
      this.keys(),
    );
    return tx.transaction(async (sp) => {
      await sp.insert(cardRequests).values({
        id,
        employeeId: employee,
        section,
        baseVersion: expected,
        sealed,
        createdBy: scope.user as string,
      });
      await recordAudit(sp, {
        action: "record.request",
        targetType: "employee",
        targetId: employee,
        detail: { requestId: id, section, version: expected },
      });
      return id;
    });
  }

  async requests(tx: Tx, page = 1) {
    await context(tx);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000)
      throw new CardError("INPUT", "페이지를 확인하세요.");
    const rows = await tx
      .select({
        id: cardRequests.id,
        employeeId: cardRequests.employeeId,
        section: cardRequests.section,
        status: cardRequests.status,
        createdAt: cardRequests.createdAt,
        reviewedAt: cardRequests.reviewedAt,
        baseVersion: cardRequests.baseVersion,
      })
      .from(cardRequests)
      .orderBy(desc(cardRequests.createdAt))
      .limit(51)
      .offset((page - 1) * 50);
    const count = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(cardRequests)
      .where(eq(cardRequests.status, "pending"));
    return { rows: rows.slice(0, 50), more: rows.length > 50, pending: count[0].n, page };
  }

  private async requestRow(tx: Tx, id: string) {
    await context(tx);
    if (!UUID.test(id)) throw unavailable();
    const [row] = await tx.select().from(cardRequests).where(eq(cardRequests.id, id));
    if (!row) throw unavailable();
    return row;
  }

  async requestDetail(tx: Tx, id: string, reveal = false) {
    const row = await this.requestRow(tx, id);
    const scope = await target(tx, row.employeeId);
    const section = sectionOf(row.section);
    const data = unseal<Payload>(
      row.sealed,
      address(scope, row.employeeId, section, id, "request"),
      this.keys(),
    );
    const settings = await this.settings(tx);
    const decision = row.decision
      ? unseal<{ reason: string }>(
          row.decision,
          address(scope, row.employeeId, section, id, "decision"),
          this.keys(),
        ).reason
      : null;
    const contentAllowed =
      editable(settings.enabled, section) &&
      (data.fields ?? []).every((f) => settings.enabled[`${section}.${f}`]);
    await recordView(tx, {
      action: "record.request_view",
      targetType: "employee",
      targetId: row.employeeId,
      detail: { requestId: row.id },
    });
    return {
      id,
      employeeId: row.employeeId,
      section,
      status: row.status,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      reviewedBy: row.reviewedBy,
      reviewedAt: row.reviewedAt,
      baseVersion: row.baseVersion,
      rows: contentAllowed ? visibleRows(section, data.rows, settings.enabled, reveal) : [],
      reason: contentAllowed && reveal ? data.reason : "전체 보기와 수집 설정을 확인하세요.",
      decision: contentAllowed && reveal ? decision : null,
      canReview: scope.hr && row.createdBy !== scope.user && row.status === "pending",
      canCancel: row.createdBy === scope.user && scope.own && row.status === "pending",
    };
  }

  async decide(
    tx: Tx,
    id: string,
    action: "approved" | "rejected" | "cancelled",
    reasonInput?: unknown,
  ) {
    await lockTimeline(tx);
    if (!["approved", "rejected", "cancelled"].includes(action))
      throw new CardError("INPUT", "처리 종류를 확인하세요.");
    const row = await this.requestRow(tx, id);
    const scope = await target(tx, row.employeeId, action === "cancelled" ? "own" : "hr");
    if (
      !scope.user ||
      (action === "cancelled" ? row.createdBy !== scope.user : row.createdBy === scope.user)
    )
      throw unavailable();
    if (row.status !== "pending") throw new CardError("FINAL", "이미 처리된 요청입니다.");
    const section = sectionOf(row.section);
    const decisionReason = action === "rejected" ? reasonOf(reasonInput) : "";
    const decision =
      action === "rejected"
        ? seal(
            { reason: decisionReason },
            address(scope, row.employeeId, section, id, "decision"),
            this.keys(),
          )
        : null;
    return tx.transaction(async (sp) => {
      if (action === "approved") {
        const data = unseal<Payload>(
          row.sealed,
          address(scope, row.employeeId, section, id, "request"),
          this.keys(),
        );
        const settings = await this.settings(sp);
        if (!data.fields || data.fields.some((f) => !settings.enabled[`${section}.${f}`]))
          throw new CardError("DISABLED", "요청한 수집 항목이 꺼져 있습니다.");
        const current = await this.current(sp, scope, row.employeeId, section);
        if (current.version !== row.baseVersion) throw conflict();
        const patch = data.rows.map((r) =>
          Object.fromEntries(
            Object.entries(r).filter(([k]) => k === "id" || data.fields?.includes(k)),
          ),
        );
        const rows = mergeRows(section, patch, current.rows, settings.enabled, await todayOf(sp));
        await this.persist(sp, scope, row.employeeId, section, current.version, rows, data.reason);
      }
      await recordAudit(sp, {
        action: `record.${action}`,
        targetType: "employee",
        targetId: row.employeeId,
        detail: { requestId: row.id, section },
      });
      await sp
        .update(cardRequests)
        .set({ status: action, reviewedBy: scope.user, reviewedAt: new Date(), decision })
        .where(eq(cardRequests.id, id));
    });
  }

  async list(tx: Tx, page = 1) {
    await context(tx);
    await requirePermission(tx, "hr", { action: "record.list" });
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000)
      throw new CardError("INPUT", "페이지를 확인하세요.");
    const result =
      await tx.execute(sql`select e.id, e.name, e.emp_no as "empNo", coalesce(o.text_value, '-') as org
      from employees e left join lateral (select f.org_id from emp_facts f where f.employee_id = e.id and f.active and f.dimension = 'primary_org' and f.effective_from <= app_today() and (f.effective_to is null or f.effective_to >= app_today()) order by f.effective_from desc limit 1) p on true
      left join lateral (select f.text_value from org_facts f where f.org_id = p.org_id and f.active and f.dimension = 'name' and f.effective_from <= app_today() order by f.effective_from desc limit 1) o on true
      where e.registered and app_record_hr(e.id) order by e.emp_no, e.id limit 51 offset ${(page - 1) * 50}`);
    await recordView(tx, { action: "record.list", targetType: "employee" });
    const rows = result.rows as { id: string; name: string; empNo: string; org: string }[];
    return { rows: rows.slice(0, 50), more: rows.length > 50, page };
  }

  async me(tx: Tx) {
    await context(tx);
    return myEmployeeId(tx);
  }

  async rotate(tx: Tx, limit = 100) {
    if ((await currentActor(tx))?.kind !== "system") throw unavailable();
    if (!Number.isInteger(limit) || limit < 1 || limit > 500)
      throw new CardError("INPUT", "처리 크기를 확인하세요.");
    await lockTimeline(tx);
    const c = await tx.execute(sql`select app_tenant_id() as tenant`);
    const scope = c.rows[0] as { tenant: string };
    const keys = this.keys();
    return tx.transaction(async (sp) => {
      const versions = await sp
        .select()
        .from(cardVersions)
        .where(sql`${cardVersions.sealed}->>'keyVersion' <> ${keys.active}`)
        .orderBy(asc(cardVersions.employeeId), asc(cardVersions.section), asc(cardVersions.version))
        .limit(limit);
      for (const version of versions) {
        const at = address(scope, version.employeeId, version.section, version.version, "version");
        const data = unseal<Payload>(version.sealed, at, keys);
        const sealed = seal(data, at, keys);
        unseal(sealed, at, keys);
        await sp
          .update(cardVersions)
          .set({ sealed })
          .where(
            and(
              eq(cardVersions.employeeId, version.employeeId),
              eq(cardVersions.section, version.section),
              eq(cardVersions.version, version.version),
            ),
          );
      }
      const requests = await sp
        .select()
        .from(cardRequests)
        .where(
          sql`${cardRequests.sealed}->>'keyVersion' <> ${keys.active} or (${cardRequests.decision}->>'keyVersion') <> ${keys.active}`,
        )
        .orderBy(asc(cardRequests.id))
        .limit(limit);
      for (const request of requests) {
        const at = address(scope, request.employeeId, request.section, request.id, "request");
        const sealed = seal(unseal(request.sealed, at, keys), at, keys);
        const decisionAt = { ...at, purpose: "decision" as const };
        const decision = request.decision
          ? seal(unseal(request.decision, decisionAt, keys), decisionAt, keys)
          : null;
        await sp
          .update(cardRequests)
          .set({ sealed, decision })
          .where(eq(cardRequests.id, request.id));
      }
      if (versions.length || requests.length)
        await recordAudit(sp, {
          action: "record.keys_rotate",
          detail: { keyVersion: keys.active, versions: versions.length, requests: requests.length },
        });
      return { versions: versions.length, requests: requests.length };
    });
  }
  // 전자계약이 현재 세션 권한(담당 HR 또는 본인) 안에서 직원의 기본 연락처(휴대폰·개인 이메일)만 최소한으로 읽는다.
  // HRIS 미구독·권한 없음은 unavailable, 저장된 카드의 키 누락·복호화 오류는 error로 구분해 fail-closed 처리할 수 있게 한다.
  async contactFor(
    tx: Tx,
    employee: string,
    want: readonly ContactField[] = ["phone"],
  ): Promise<ContactLookup> {
    let scope: Scope;
    let settings: Awaited<ReturnType<RecordCards["settings"]>>;
    try {
      scope = await target(tx, employee, "read");
      settings = await this.settings(tx);
    } catch (error) {
      if (error instanceof SubscriptionError) return { status: "unavailable" };
      if (error instanceof CardError && error.code === "NOT_FOUND")
        return { status: "unavailable" };
      throw error;
    }
    const wantPhone = want.includes("phone") && settings.enabled["basic.phone"] === true;
    const wantEmail =
      want.includes("personalEmail") && settings.enabled["basic.personalEmail"] === true;
    if (!wantPhone && !wantEmail) return { status: "ok", phone: null, personalEmail: null };
    try {
      const current = await this.current(tx, scope, employee, "basic");
      const row = current.rows[0];
      if (current.version > 0)
        await recordView(tx, {
          action: "record.view",
          targetType: "employee",
          targetId: employee,
          detail: { section: "basic", source: "econtract" },
        });
      return {
        status: "ok",
        phone: wantPhone && row?.phone ? normalizePhoneDigits(row.phone) : null,
        personalEmail: wantEmail && row?.personalEmail ? row.personalEmail : null,
      };
    } catch (error) {
      if (error instanceof EnvError || (error instanceof CardError && error.code === "CRYPTO"))
        return { status: "error" };
      if (error instanceof CardError && error.code === "NOT_FOUND")
        return { status: "unavailable" };
      return { status: "error" };
    }
  }
}
export type ContactField = "phone" | "personalEmail";
export type ContactLookup =
  | { status: "ok"; phone: string | null; personalEmail: string | null }
  | { status: "unavailable" }
  | { status: "error" };
export const recordCards = new RecordCards();
