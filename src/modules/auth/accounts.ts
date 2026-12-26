import { and, asc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { tenants } from "@/db/tenants";
import { lockTimeline } from "@/db/timeline-lock";
import { LIMITS, tooLong, tooLongMessage } from "@/lib/input";
import { requirePermission } from "./access";
import { recordAudit } from "./audit";
import { asSystem, currentActor } from "./context";
import { issueEmailToken } from "./email-tokens";
import { AuthError } from "./errors";
import { generateTemporaryPassword, hashPassword, passwordProblem } from "./password";
import { secondFactors, sessions, userRoles, users } from "./schema";
import { forgetBrowsers } from "./trusted-browsers";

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

// 메일 초대 계정은 임의의 비밀번호 해시만 보관하고, 임시 비밀번호 원문은 반환하지 않는다.
export async function createInvitedUser(tx: Tx, input: { email: string; employeeId?: string }) {
  const { userId } = await createUser(tx, {
    ...input,
    password: generateTemporaryPassword(),
    mustChangePassword: true,
  });
  const invite = await issueEmailToken(tx, userId, "invite");
  await recordAudit(tx, {
    action: "account.invite.send",
    targetType: "user",
    targetId: userId,
  });
  return { userId, email: invite.email, token: invite.token };
}

// 역할 지정. 같은 역할을 다시 지정하면 범위를 바꾼다.
// HR 담당자 범위는 전사(all) 또는 지정 조직(orgs, 하위 조직 포함)이다.
export async function assignRole(
  tx: Tx,
  userId: string,
  input: { role: AssignableRole; scope?: "all" | "orgs"; orgIds?: string[] },
) {
  await lockTimeline(tx);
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
  await lockTimeline(tx);
  await requirePermission(tx, "admin", {
    action: "role.remove",
    targetType: "user",
    targetId: userId,
  });
  if (role === "sysadmin") await protectAdmin(tx, userId, "remove");
  await tx.delete(userRoles).where(and(eq(userRoles.userId, userId), eq(userRoles.role, role)));
  await recordAudit(tx, {
    action: "role.remove",
    targetType: "user",
    targetId: userId,
    detail: { role },
  });
}

// 관리자 보호(PRD 14.4-10 v1.23): 자기 자신, 또는 사용 중인 마지막 시스템 관리자는 막는다.
async function protectAdmin(tx: Tx, userId: string, op: "remove" | "disable") {
  // 같은 고객사의 관리자 보호 검사를 순서대로 실행한다.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(app_tenant_id()::text || ':admin', 0))`,
  );
  await requirePermission(tx, "admin", {
    action: op === "remove" ? "role.remove" : "account.disable",
  });
  const what = op === "remove" ? "역할을 뺄" : "사용 중지할";
  const actor = await currentActor(tx);
  if (actor?.kind === "user" && actor.userId === userId) {
    throw new AuthError(
      "SELF_PROTECTED",
      op === "remove"
        ? "자기 자신의 시스템 관리자 역할은 뺄 수 없습니다."
        : "자기 계정은 사용 중지할 수 없습니다.",
    );
  }
  const result = await asSystem(tx, () =>
    tx.execute(sql`
      select
        exists (select 1 from user_roles where user_id = ${userId} and role = 'sysadmin') as target,
        (select count(*) from user_roles r join users u on u.id = r.user_id
          where r.role = 'sysadmin' and u.disabled_at is null and u.id <> ${userId})::int as others
    `),
  );
  const row = result.rows[0] as { target: boolean; others: number };
  if (row.target && row.others === 0) {
    throw new AuthError(
      "LAST_ADMIN",
      `마지막 시스템 관리자는 ${what} 수 없습니다. 다른 계정에 시스템 관리자 역할을 먼저 주세요.`,
    );
  }
}

async function targetUser(tx: Tx, userId: string) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) throw new AuthError("USER_NOT_FOUND", "계정을 찾을 수 없습니다.");
  return user;
}

// 그 계정의 로그인 세션을 모두 끝낸다. 세션 표는 시스템 처리만 바꾸므로 권한 확인 뒤에 부른다.
async function endSessions(tx: Tx, userId: string) {
  await forgetBrowsers(tx, userId);
  await asSystem(tx, () =>
    tx
      .update(sessions)
      .set({ endedAt: sql`now()` })
      .where(and(eq(sessions.userId, userId), sql`${sessions.endedAt} is null`)),
  );
}

// 잠금 해제(PRD 14.4-10 v1.23)
export async function unlockUser(tx: Tx, userId: string) {
  await requirePermission(tx, "admin", {
    action: "account.unlock",
    targetType: "user",
    targetId: userId,
  });
  const user = await targetUser(tx, userId);
  await tx.update(users).set({ failedAttempts: 0, lockedUntil: null }).where(eq(users.id, userId));
  await recordAudit(tx, {
    action: "account.unlock",
    targetType: "user",
    targetId: userId,
    detail: { email: user.email, lockedUntil: user.lockedUntil },
  });
}

// 임시 비밀번호 재발급: 한 번만 돌려주고, 다음 로그인 때 바꾸게 하며, 기존 세션은 모두 끝낸다.
export async function resetPassword(
  tx: Tx,
  userId: string,
  options: { includeEmailInAudit?: boolean; auditDetail?: Record<string, unknown> } = {},
) {
  await lockTimeline(tx);
  await requirePermission(tx, "admin", {
    action: "account.reset_password",
    targetType: "user",
    targetId: userId,
  });
  const user = await targetUser(tx, userId);
  const temporaryPassword = generateTemporaryPassword();
  await tx
    .update(users)
    .set({
      passwordHash: await hashPassword(temporaryPassword),
      mustChangePassword: true,
      failedAttempts: 0,
      lockedUntil: null,
    })
    .where(eq(users.id, userId));
  await endSessions(tx, userId);
  // 비밀번호는 남기지 않는다
  await recordAudit(tx, {
    action: "account.reset_password",
    targetType: "user",
    targetId: userId,
    detail: {
      ...(options.includeEmailInAudit === false ? {} : { email: user.email }),
      ...(options.auditDetail ?? {}),
    },
  });
  return { temporaryPassword };
}

// 사용 중지(로그인 불가, 세션 종료). 계정은 지우지 않는다.
export async function disableUser(tx: Tx, userId: string) {
  await lockTimeline(tx);
  await requirePermission(tx, "admin", {
    action: "account.disable",
    targetType: "user",
    targetId: userId,
  });
  const user = await targetUser(tx, userId);
  if (user.disabledAt) throw new AuthError("ALREADY_DISABLED", "이미 사용 중지된 계정입니다.");
  await protectAdmin(tx, userId, "disable");
  await tx.update(users).set({ disabledAt: sql`now()` }).where(eq(users.id, userId));
  await endSessions(tx, userId);
  await recordAudit(tx, {
    action: "account.disable",
    targetType: "user",
    targetId: userId,
    detail: { email: user.email },
  });
}

// 다시 사용
export async function enableUser(tx: Tx, userId: string) {
  await lockTimeline(tx);
  await requirePermission(tx, "admin", {
    action: "account.enable",
    targetType: "user",
    targetId: userId,
  });
  const user = await targetUser(tx, userId);
  if (!user.disabledAt) throw new AuthError("NOT_DISABLED", "사용 중인 계정입니다.");
  await tx.update(users).set({ disabledAt: null }).where(eq(users.id, userId));
  await recordAudit(tx, {
    action: "account.enable",
    targetType: "user",
    targetId: userId,
    detail: { email: user.email },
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
      disabledAt: users.disabledAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(asc(users.email));
  const roles = await tx.select().from(userRoles);
  const enrolled = await asSystem(tx, () =>
    tx
      .select({ userId: secondFactors.userId })
      .from(secondFactors)
      .where(sql`${secondFactors.secret} is not null`),
  );
  return rows.map((u) => ({
    ...u,
    secondFactor: enrolled.some((f) => f.userId === u.id),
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
