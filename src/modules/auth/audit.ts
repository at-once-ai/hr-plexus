import { and, desc, eq, or, type SQL, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { requirePermission } from "./access";
import { AUDIT_GROUPS, type AuditGroupKey } from "./audit-labels";
import { currentActor } from "./context";
import { auditLogs, users } from "./schema";

// 감사 로그(PRD 14.4-10). 건·정정 기록은 DB 트리거가 남기고, 열람·로그인·계정 기록은 여기서 남긴다.

export type AuditEntry = {
  action: string;
  // 시스템 문맥에서 처리하는 로그인 기록 등은 처리 대상 사용자를 직접 넣는다
  actorUserId?: string;
  targetType?: string;
  targetId?: string;
  asOf?: string;
  detail?: Record<string, unknown>;
};

// 운영사 직원이 고객사 업무를 대신할 때 남기는 표시
async function operatorDetail(tx: Tx): Promise<Record<string, unknown>> {
  const { rows } = await tx.execute(sql`
    select nullif(current_setting('app.operator_id', true), '') as operator_id,
      nullif(current_setting('app.operator_work_id', true), '') as work_id
  `);
  const operator = rows[0] as { operator_id: string | null; work_id: string | null };
  return operator.operator_id && operator.work_id
    ? { operator: true, operatorId: operator.operator_id, operatorWorkId: operator.work_id }
    : {};
}

export async function recordAudit(tx: Tx, entry: AuditEntry) {
  const extra = await operatorDetail(tx);
  await tx.insert(auditLogs).values({ ...entry, detail: { ...entry.detail, ...extra } });
}

// 묶음 처리처럼 여러 건을 한 번에 남긴다.
export async function recordAudits(tx: Tx, entries: AuditEntry[]) {
  if (!entries.length) return;
  const extra = await operatorDetail(tx);
  await tx
    .insert(auditLogs)
    .values(entries.map((entry) => ({ ...entry, detail: { ...entry.detail, ...extra } })));
}

// 다른 사람의 정보를 본 기록. 시스템 처리와 본인 정보 조회는 남기지 않는다.
export async function recordView(tx: Tx, entry: AuditEntry) {
  const actor = await currentActor(tx);
  if (actor?.kind !== "user") return;
  if (entry.targetType === "employee") {
    const [me] = await tx
      .select({ employeeId: users.employeeId })
      .from(users)
      .where(eq(users.id, actor.userId));
    if (me?.employeeId === entry.targetId) return;
  }
  await recordAudit(tx, entry);
}

// 시스템 관리자만 조회하고, 조회한 사실도 남긴다.
export async function listAuditLogs(
  tx: Tx,
  filter: { action?: string; targetId?: string; actorUserId?: string; limit?: number } = {},
) {
  await requirePermission(tx, "admin", { action: "audit.view" });
  const conditions = [
    filter.action ? eq(auditLogs.action, filter.action) : undefined,
    filter.targetId ? eq(auditLogs.targetId, filter.targetId) : undefined,
    filter.actorUserId ? eq(auditLogs.actorUserId, filter.actorUserId) : undefined,
  ].filter((c) => c !== undefined);
  const rows = await tx
    .select({
      id: auditLogs.id,
      tenantId: auditLogs.tenantId,
      at: auditLogs.at,
      actorUserId: auditLogs.actorUserId,
      action: auditLogs.action,
      targetType: auditLogs.targetType,
      targetId: auditLogs.targetId,
      asOf: auditLogs.asOf,
      detail: auditLogs.detail,
    })
    .from(auditLogs)
    .where(conditions.length ? and(...conditions) : sql`true`)
    .orderBy(desc(auditLogs.at))
    .limit(filter.limit ?? 100);
  await recordAudit(tx, { action: "audit.view", detail: { filter, count: rows.length } });
  return rows;
}

export const AUDIT_PAGE_SIZE = 100;

export type AuditSearch = {
  // 고객사 시간대 기준 날짜(포함)
  from?: string;
  to?: string;
  group?: AuditGroupKey;
  actorUserId?: string;
  page?: number;
};

// 감사 로그 조회 화면(1-1): 기간·종류 묶음·처리자로 거르고 100건씩 넘겨 본다. 조회도 기록한다.
export async function searchAuditLogs(tx: Tx, search: AuditSearch = {}) {
  await requirePermission(tx, "admin", { action: "audit.view" });
  const page =
    Number.isInteger(search.page) && (search.page ?? 1) > 0 ? (search.page as number) : 1;
  const tz = sql`(select timezone from tenants where id = app_tenant_id())`;
  const conditions: SQL[] = [];
  if (search.from && isCalendarDate(search.from)) {
    conditions.push(sql`${auditLogs.at} >= (${search.from}::date::timestamp at time zone ${tz})`);
  }
  if (search.to && isCalendarDate(search.to)) {
    conditions.push(
      sql`${auditLogs.at} < ((${search.to}::date + 1)::timestamp at time zone ${tz})`,
    );
  }
  const group = AUDIT_GROUPS.find((g) => g.key === search.group);
  if (group) {
    const likes = group.prefixes.map((p) =>
      p.endsWith(".") ? sql`${auditLogs.action} like ${`${p}%`}` : sql`${auditLogs.action} = ${p}`,
    );
    const any = or(...likes);
    if (any) conditions.push(any);
  }
  if (search.actorUserId) conditions.push(eq(auditLogs.actorUserId, search.actorUserId));
  const rows = await tx
    .select({
      id: auditLogs.id,
      at: auditLogs.at,
      action: auditLogs.action,
      actorUserId: auditLogs.actorUserId,
      actorEmail: users.email,
      targetType: auditLogs.targetType,
      targetId: auditLogs.targetId,
      asOf: auditLogs.asOf,
      detail: auditLogs.detail,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .where(conditions.length ? and(...conditions) : sql`true`)
    .orderBy(desc(auditLogs.at), desc(auditLogs.id))
    .limit(AUDIT_PAGE_SIZE + 1)
    .offset((page - 1) * AUDIT_PAGE_SIZE);
  await recordAudit(tx, {
    action: "audit.view",
    detail: { search: { ...search, page }, count: Math.min(rows.length, AUDIT_PAGE_SIZE) },
  });
  return { rows: rows.slice(0, AUDIT_PAGE_SIZE), hasMore: rows.length > AUDIT_PAGE_SIZE, page };
}
