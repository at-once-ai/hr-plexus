import { and, asc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { tenants } from "@/db/tenants";
import { LIMITS, tooLong, tooLongMessage } from "@/lib/input";
import { requirePermission } from "./access";
import { recordAudit } from "./audit";
import { asSystem } from "./context";
import { AuthError } from "./errors";
import { generateTemporaryPassword, hashPassword, passwordProblem } from "./password";
import { userRoles, users } from "./schema";

// 계정·역할·고객사 설정 관리(PRD 14.4-10). 시스템 관리자만 한다.
// 화면은 1단계 설정 화면에서 만들고, 0-3에서는 기능과 테스트만 만든다.

type AssignableRole = (typeof userRoles.$inferSelect)["role"];

function uniqueConstraint(error: unknown): string | null {
  let e = error as { code?: string; message?: string; cause?: unknown } | undefined;
  while (e) {
    if (e.code === "23505") return e.message ?? "";
    e = e.cause as typeof e;
  }
  return null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function createUser(
  tx: Tx,
  input: {
    email: string;
    employeeId?: string;
    // 지정하지 않으면 임시 비밀번호를 만들어 한 번 돌려준다
    password?: string;
    mustChangePassword?: boolean;
  },
) {
  await requirePermission(tx, "admin", { action: "account.create" });
  const email = input.email.trim().toLowerCase();
  if (tooLong(email, LIMITS.email)) {
    throw new AuthError("INVALID_EMAIL", tooLongMessage("이메일", LIMITS.email));
  }
  if (!EMAIL.test(email)) throw new AuthError("INVALID_EMAIL", "이메일 형식이 맞지 않습니다.");
  if (input.employeeId) {
    const employeeId = input.employeeId;
    const found = await asSystem(tx, () =>
      tx.execute(sql`select 1 from employees where id = ${employeeId} and registered`),
    );
    if (found.rows.length === 0) {
      throw new AuthError("EMPLOYEE_NOT_FOUND", "연결할 사원을 찾을 수 없습니다.");
    }
  }
  if (input.password) {
    const problem = passwordProblem(input.password);
    if (problem) throw new AuthError("WEAK_PASSWORD", problem);
  }
  const password = input.password ?? generateTemporaryPassword();
  let userId: string;
  try {
    const [row] = await tx
      .insert(users)
      .values({
        email,
        employeeId: input.employeeId,
        passwordHash: await hashPassword(password),
        mustChangePassword: input.mustChangePassword ?? !input.password,
      })
      .returning({ id: users.id });
    userId = row.id;
  } catch (error) {
    const message = uniqueConstraint(error);
    if (message?.includes("users_email")) {
      throw new AuthError("EMAIL_TAKEN", "이미 사용 중인 이메일입니다.");
    }
    if (message?.includes("users_employee")) {
      throw new AuthError("EMPLOYEE_HAS_ACCOUNT", "이 사원에게는 이미 계정이 있습니다.");
    }
    throw error;
  }
  await recordAudit(tx, {
    action: "account.create",
    targetType: "user",
    targetId: userId,
    detail: { email, employeeId: input.employeeId ?? null },
  });
  return { userId, temporaryPassword: input.password ? undefined : password };
}

// 역할 지정. 같은 역할을 다시 지정하면 범위를 바꾼다.
// HR 담당자 범위는 전사(all) 또는 지정 조직(orgs, 하위 조직 포함)이다.
export async function assignRole(
  tx: Tx,
  userId: string,
  input: { role: AssignableRole; scope?: "all" | "orgs"; orgIds?: string[] },
) {
  await requirePermission(tx, "admin", {
    action: "role.assign",
    targetType: "user",
    targetId: userId,
  });
  const scope = input.role === "hr" ? (input.scope ?? "all") : "all";
  const orgIds = scope === "orgs" ? (input.orgIds ?? []) : [];
  if (scope === "orgs" && orgIds.length === 0) {
    throw new AuthError("SCOPE_REQUIRED", "지정 범위 HR 담당자에게는 조직을 하나 이상 지정하세요.");
  }
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) throw new AuthError("USER_NOT_FOUND", "계정을 찾을 수 없습니다.");
  if ((input.role === "hr" || input.role === "executive") && !user.employeeId) {
    throw new AuthError(
      "EMPLOYEE_REQUIRED",
      "HR 담당자·경영진 계정은 사원과 연결되어 있어야 합니다.",
    );
  }
  await tx
    .insert(userRoles)
    .values({ userId, role: input.role, scope, orgIds })
    .onConflictDoUpdate({ target: [userRoles.userId, userRoles.role], set: { scope, orgIds } });
  await recordAudit(tx, {
    action: "role.assign",
    targetType: "user",
    targetId: userId,
    detail: { role: input.role, scope, orgIds },
  });
}

export async function removeRole(tx: Tx, userId: string, role: AssignableRole) {
  await requirePermission(tx, "admin", {
    action: "role.remove",
    targetType: "user",
    targetId: userId,
  });
  await tx.delete(userRoles).where(and(eq(userRoles.userId, userId), eq(userRoles.role, role)));
  await recordAudit(tx, {
    action: "role.remove",
    targetType: "user",
    targetId: userId,
    detail: { role },
  });
}

export async function listUsers(tx: Tx) {
  await requirePermission(tx, "admin", { action: "account.list" });
  const rows = await tx
    .select({
      id: users.id,
      email: users.email,
      employeeId: users.employeeId,
      mustChangePassword: users.mustChangePassword,
      lockedUntil: users.lockedUntil,
    })
    .from(users)
    .orderBy(asc(users.email));
  const roles = await tx.select().from(userRoles);
  return rows.map((u) => ({
    ...u,
    roles: roles
      .filter((r) => r.userId === u.id)
      .map((r) => ({ role: r.role, scope: r.scope, orgIds: r.orgIds })),
  }));
}

// 계정 연결용 사원 목록: 사번·이름·오늘 소속만
export async function listEmployeesForAccounts(tx: Tx) {
  await requirePermission(tx, "admin", { action: "account.employee_list" });
  const result = await tx.execute(sql`select * from app_employee_picker() order by emp_no`);
  return (
    result.rows as { employee_id: string; emp_no: string; name: string; primary_org_id: string }[]
  ).map((r) => ({
    employeeId: r.employee_id,
    empNo: r.emp_no,
    name: r.name,
    orgId: r.primary_org_id,
  }));
}

export async function getTenantSettings(tx: Tx) {
  const [row] = await tx.select({ directoryPublic: tenants.directoryPublic }).from(tenants);
  return row;
}

// 조직도 전사 공개 켜기/끄기. 바로 적용된다.
export async function setDirectoryPublic(tx: Tx, value: boolean) {
  await requirePermission(tx, "admin", { action: "settings.directory_public" });
  const before = await getTenantSettings(tx);
  await tx.update(tenants).set({ directoryPublic: value }).where(sql`true`);
  await recordAudit(tx, {
    action: "settings.directory_public",
    targetType: "tenant",
    detail: { before: before.directoryPublic, after: value },
  });
}
