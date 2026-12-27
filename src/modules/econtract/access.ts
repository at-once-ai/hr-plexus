import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { AuthError, recordAudit, requirePermission } from "@/modules/auth";
import type { AccessLevel } from "./content";
import { contractBusinessAccess } from "./schema";

const none = () => new AuthError("USER_NOT_FOUND", "사용 가능한 계정을 찾을 수 없습니다.");
// 감사 화면에서 누구에게 준 권한인지 알 수 있게 한다. self는 시스템 관리자가 자기에게 준 경우다(Z1).
async function targetOf(tx: Tx, userId: string) {
  const found = await tx.execute(
    sql`select email, disabled_at is not null as disabled, id = app_user_id() as self
      from users where id = ${userId}::uuid`,
  );
  const row = found.rows[0] as { email: string; disabled: boolean; self: boolean } | undefined;
  if (!row) throw none();
  return row;
}
async function levelOf(tx: Tx, userId: string): Promise<AccessLevel | null> {
  const [row] = await tx
    .select({ level: contractBusinessAccess.level })
    .from(contractBusinessAccess)
    .where(eq(contractBusinessAccess.userId, userId));
  return row?.level ?? null;
}

// 업무 계약 권한(X8, Z1). 시스템 관리자가 사람별로 주고 거둔다. 계약 내용은 이 권한만으로 관리자에게 열리지 않는다.
export const contractAccess = {
  // 로그인한 사람의 권한. 계약을 실제로 볼 수 있는지는 DB 함수가 계정·구독과 함께 다시 확인한다.
  async mine(tx: Tx): Promise<AccessLevel | null> {
    const result = await tx.execute(sql`select app_user_id() as id`);
    const { id } = result.rows[0] as { id: string | null };
    return id ? levelOf(tx, id) : null;
  },
  // 계정 설정 화면. mayGrant는 자기에게 줄 수 없는 경우에만 거짓이다.
  async of(tx: Tx, userId: string) {
    await requirePermission(tx, "admin", { action: "econtract.business.view" });
    const result = await tx.execute(sql`select app_econtract_may_grant(${userId}::uuid) as ok`);
    return {
      level: await levelOf(tx, userId),
      mayGrant: (result.rows[0] as { ok: boolean }).ok,
    };
  },
  async grant(tx: Tx, userId: string, level: AccessLevel) {
    await lockTimeline(tx);
    const { level: before, mayGrant } = await this.of(tx, userId);
    if (!mayGrant)
      throw new AuthError(
        "INVALID_ROLE",
        "시스템 관리자가 두 명 이상이면 자기에게 줄 수 없습니다. 다른 시스템 관리자에게 요청하세요.",
      );
    const { email, disabled, self } = await targetOf(tx, userId);
    if (disabled) throw none();
    if (before === level) return;
    const me = sql`app_user_id()`;
    await tx
      .insert(contractBusinessAccess)
      .values({ userId, level, grantedBy: me, grantedAt: sql`now()` })
      .onConflictDoUpdate({
        target: [contractBusinessAccess.tenantId, contractBusinessAccess.userId],
        set: { level, grantedBy: me, grantedAt: sql`now()` },
      });
    await recordAudit(tx, {
      action: "econtract.business.grant",
      targetType: "user",
      targetId: userId,
      detail: { level, before, email, ...(self && { self }) },
    });
  },
  async revoke(tx: Tx, userId: string) {
    await lockTimeline(tx);
    const { level: before } = await this.of(tx, userId);
    if (!before) throw new AuthError("INVALID_ROLE", "업무 계약 권한이 없는 계정입니다.");
    await tx.delete(contractBusinessAccess).where(and(eq(contractBusinessAccess.userId, userId)));
    await recordAudit(tx, {
      action: "econtract.business.revoke",
      targetType: "user",
      targetId: userId,
      detail: { before, email: (await targetOf(tx, userId)).email },
    });
  },
};
