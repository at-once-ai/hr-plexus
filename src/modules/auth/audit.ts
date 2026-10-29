import { and, desc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { requirePermission } from "./access";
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

export async function recordAudit(tx: Tx, entry: AuditEntry) {
  await tx.insert(auditLogs).values({ ...entry, detail: entry.detail ?? {} });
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
    .select()
    .from(auditLogs)
    .where(conditions.length ? and(...conditions) : sql`true`)
    .orderBy(desc(auditLogs.at))
    .limit(filter.limit ?? 100);
  await recordAudit(tx, { action: "audit.view", detail: { filter, count: rows.length } });
  return rows;
}
