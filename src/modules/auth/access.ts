import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { currentActor } from "./context";
import { AccessDeniedError } from "./errors";

// 권한 검사(PRD 14.4-10). 읽기 범위는 RLS가 막고, 여기서는 쓰기 권한과 대상 범위를 확인해
// 거부 사유를 알려 준다. 시스템 문맥은 모두 허용한다.

// hr: HR 담당자(전사·지정 범위), hr.all: 전사 범위 HR, admin: 시스템 관리자
export type Permission = "hr" | "hr.all" | "admin";

const NEEDED: Record<Permission, string> = {
  hr: "HR 담당자만 할 수 있습니다.",
  "hr.all": "전사 범위 HR 담당자만 할 수 있습니다.",
  admin: "시스템 관리자만 할 수 있습니다.",
};

type Attempt = { action: string; targetType?: string; targetId?: string; asOf?: string };

export async function hasPermission(tx: Tx, permission: Permission) {
  const actor = await currentActor(tx);
  if (!actor) return false;
  if (actor.kind === "system") return true;
  const [role, allScope] =
    permission === "admin" ? ["sysadmin", false] : ["hr", permission === "hr.all"];
  const result = await tx.execute(sql`select app_has_role(${role}, ${allScope}) as ok`);
  return (result.rows[0] as { ok: boolean }).ok;
}

export async function requirePermission(tx: Tx, permission: Permission, attempt: Attempt) {
  if (!(await hasPermission(tx, permission))) {
    throw new AccessDeniedError(NEEDED[permission], attempt);
  }
}

// 지금 조회 기준일(app.as_of, 없으면 오늘)에 로그인 사용자가 이 사원을 볼 수 있는지
export async function canSeeEmployee(tx: Tx, employeeId: string) {
  const actor = await currentActor(tx);
  if (!actor) return false;
  if (actor.kind === "system") return true;
  const result = await tx.execute(
    sql`select ${employeeId}::uuid = any(app_visible_employees()) as ok`,
  );
  return (result.rows[0] as { ok: boolean }).ok;
}

export async function requireEmployeeInScope(tx: Tx, employeeId: string, attempt: Attempt) {
  if (!(await canSeeEmployee(tx, employeeId))) {
    throw new AccessDeniedError("권한 범위 밖의 사원입니다.", {
      targetType: "employee",
      targetId: employeeId,
      ...attempt,
    });
  }
}

// 로그인 사용자의 조직 범위. null이면 전사.
export async function scopeOrgIds(tx: Tx): Promise<string[] | null> {
  const actor = await currentActor(tx);
  if (actor?.kind === "system") return null;
  if (!actor) return [];
  const result = await tx.execute(sql`select app_scope_orgs() as orgs`);
  return (result.rows[0] as { orgs: string[] | null }).orgs;
}

export async function requireOrgInScope(tx: Tx, orgId: string, attempt: Attempt) {
  const orgs = await scopeOrgIds(tx);
  if (orgs !== null && !orgs.includes(orgId)) {
    throw new AccessDeniedError("권한 범위 밖의 조직입니다.", {
      targetType: "org",
      targetId: orgId,
      ...attempt,
    });
  }
}

export type RoleName = "member" | "leader" | "interviewer" | "hr" | "executive" | "sysadmin";

// 로그인 사용자의 역할(PRD 2.2의 6종). 구성원·리더는 사원·직책에서 자동으로 정해진다.
export async function myRoles(tx: Tx): Promise<RoleName[]> {
  const result = await tx.execute(sql`
    select u.employee_id,
      coalesce((select array_agg(r.role::text order by r.role) from user_roles r
        where r.user_id = u.id), '{}') as roles,
      cardinality(app_leader_orgs(u.tenant_id, u.employee_id, app_today())) > 0 as leader
    from users u where u.id = app_user_id()
  `);
  const row = result.rows[0] as
    | { employee_id: string | null; roles: string[]; leader: boolean }
    | undefined;
  if (!row) return [];
  const roles: RoleName[] = [];
  if (row.employee_id) roles.push("member");
  if (row.leader) roles.push("leader");
  return [...roles, ...(row.roles as RoleName[])];
}

// 로그인 사용자와 연결된 사원 ID(없으면 null). "내 정보" 화면용
export async function myEmployeeId(tx: Tx): Promise<string | null> {
  const result = await tx.execute(sql`select employee_id from users where id = app_user_id()`);
  return (result.rows[0] as { employee_id: string | null } | undefined)?.employee_id ?? null;
}
