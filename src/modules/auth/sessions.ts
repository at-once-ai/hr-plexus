import { eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { LIMITS, tooLong } from "@/lib/input";
import { recordAudit } from "./audit";
import { asSystem, type ContextOptions, withContext, withUser } from "./context";
import { AuthError } from "./errors";
import {
  hashPassword,
  hashToken,
  needsRehash,
  newSessionToken,
  PASSWORD_TOO_LONG,
  passwordBytes,
  passwordProblem,
  verifyPassword,
} from "./password";
import { sessions, users } from "./schema";
import { forgetBrowsers } from "./trusted-browsers";

// 로그인·로그아웃·세션·비밀번호 변경(PRD 14.4-10)
export const IDLE_MINUTES = 30;
export const MAX_SESSION_HOURS = 12;
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_MINUTES = 15;

export type Session = {
  sessionId: string;
  tenantId: string;
  userId: string;
  email: string;
  mustChangePassword: boolean;
};

const SYSTEM = { kind: "system" } as const;
const MINUTE = 60_000;
const loginFailed = () => new AuthError("LOGIN_FAILED", "이메일 또는 비밀번호가 맞지 않습니다.");

// 계정이 없을 때도 비밀번호 확인과 비슷한 시간이 걸리게 해 계정 유무를 드러내지 않는다.
let dummyHash: Promise<string> | undefined;

// 연결된 사원이 오늘 재직(휴직 포함) 중인지. 퇴사 발령 효력일부터 로그인할 수 없다.
async function employedToday(tx: Tx, tenantId: string, employeeId: string | null) {
  if (!employeeId) return true;
  const result = await tx.execute(sql`
    select 1 from app_emp_state(${tenantId}::uuid, app_today(), ${employeeId}::uuid)
    where dimension = 'status' and text_value in ('active', 'leave')
  `);
  return result.rows.length > 0;
}

export async function login(
  db: Db,
  input: { email: string; password: string },
  opts: { now?: Date } = {},
): Promise<{ token: string; session: Session }> {
  const now = opts.now ?? new Date();
  // 너무 긴 입력은 계정 찾기·해시 계산 없이 거부한다(PRD 14.4-13)
  if (tooLong(input.email, LIMITS.email) || passwordBytes(input.password) > LIMITS.passwordBytes) {
    throw new AuthError(
      "INPUT_TOO_LONG",
      `이메일은 ${LIMITS.email}자까지 입력할 수 있습니다. ${PASSWORD_TOO_LONG}`,
    );
  }
  const found = await db.execute(sql`select * from auth_find_user(${input.email.trim()})`);
  const account = found.rows[0] as { user_id: string; tenant_id: string } | undefined;
  if (!account) {
    dummyHash ??= hashPassword("dummy-password-0");
    await verifyPassword(input.password, await dummyHash);
    throw loginFailed();
  }

  const outcome = await withContext(
    db,
    account.tenant_id,
    SYSTEM,
    async (tx): Promise<{ error: AuthError } | { token: string; session: Session }> => {
      const [user] = await tx
        .select()
        .from(users)
        .where(eq(users.id, account.user_id))
        .for("update");
      const audit = (action: string, detail: Record<string, unknown> = {}) =>
        recordAudit(tx, {
          action,
          actorUserId: user.id,
          targetType: "user",
          targetId: user.id,
          detail,
        });

      if (user.lockedUntil && user.lockedUntil > now) {
        await audit("login.locked", { until: user.lockedUntil });
        return {
          error: new AuthError(
            "ACCOUNT_LOCKED",
            `비밀번호를 ${MAX_FAILED_ATTEMPTS}번 잘못 입력해 잠겼습니다. ${LOCK_MINUTES}분 뒤 다시 시도하세요.`,
            { until: user.lockedUntil },
          ),
        };
      }
      if (!(await verifyPassword(input.password, user.passwordHash))) {
        const failed = user.failedAttempts + 1;
        const lock = failed >= MAX_FAILED_ATTEMPTS;
        await tx
          .update(users)
          .set({
            failedAttempts: lock ? 0 : failed,
            lockedUntil: lock ? new Date(now.getTime() + LOCK_MINUTES * MINUTE) : null,
          })
          .where(eq(users.id, user.id));
        await audit("login.fail", { failedAttempts: failed });
        if (lock) await audit("login.lock", { minutes: LOCK_MINUTES });
        return { error: loginFailed() };
      }
      if (user.disabledAt) {
        await audit("login.disabled");
        return {
          error: new AuthError(
            "ACCOUNT_DISABLED",
            "사용 중지된 계정입니다. 회사의 시스템 관리자에게 문의하세요.",
          ),
        };
      }
      if (!(await employedToday(tx, account.tenant_id, user.employeeId))) {
        await audit("login.retired");
        return {
          error: new AuthError("ACCOUNT_RETIRED", "퇴사한 사원의 계정은 로그인할 수 없습니다."),
        };
      }

      // 이전 방식(scrypt)으로 저장된 비밀번호는 맞게 입력한 지금 bcrypt로 바꿔 저장한다(PRD 14.4-13)
      const rehash = needsRehash(user.passwordHash)
        ? { passwordHash: await hashPassword(input.password) }
        : {};
      await tx
        .update(users)
        .set({ failedAttempts: 0, lockedUntil: null, ...rehash })
        .where(eq(users.id, user.id));
      const token = newSessionToken();
      const [row] = await tx
        .insert(sessions)
        .values({ userId: user.id, tokenHash: hashToken(token), createdAt: now, lastSeenAt: now })
        .returning({ id: sessions.id });
      await audit("login.success");
      return {
        token,
        session: {
          sessionId: row.id,
          tenantId: account.tenant_id,
          userId: user.id,
          email: user.email,
          mustChangePassword: user.mustChangePassword,
        },
      };
    },
    { now },
  );
  if ("error" in outcome) throw outcome.error;
  return outcome;
}

async function findSession(db: Db, token: string) {
  const found = await db.execute(sql`select * from auth_find_session(${hashToken(token)})`);
  return found.rows[0] as { session_id: string; user_id: string; tenant_id: string } | undefined;
}

// 요청마다 세션을 확인한다. 30분 동안 활동이 없거나 로그인 후 12시간이 지났으면 끝낸다.
export async function getSession(
  db: Db,
  token: string,
  opts: { now?: Date } = {},
): Promise<Session | null> {
  const now = opts.now ?? new Date();
  const found = await findSession(db, token);
  if (!found) return null;
  return withContext(
    db,
    found.tenant_id,
    SYSTEM,
    async (tx) => {
      const [row] = await tx
        .select({ session: sessions, user: users })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(eq(sessions.id, found.session_id));
      if (!row || row.session.endedAt) return null;
      const idle = now.getTime() - row.session.lastSeenAt.getTime() > IDLE_MINUTES * MINUTE;
      const tooLong =
        now.getTime() - row.session.createdAt.getTime() > MAX_SESSION_HOURS * 60 * MINUTE;
      const retired = !(await employedToday(tx, found.tenant_id, row.user.employeeId));
      if (idle || tooLong || retired || row.user.disabledAt) {
        await tx.update(sessions).set({ endedAt: now }).where(eq(sessions.id, row.session.id));
        return null;
      }
      await tx.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, row.session.id));
      return {
        sessionId: row.session.id,
        tenantId: found.tenant_id,
        userId: row.user.id,
        email: row.user.email,
        mustChangePassword: row.user.mustChangePassword,
      };
    },
    { now },
  );
}

export async function logout(db: Db, token: string, opts: { now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const found = await findSession(db, token);
  if (!found) return;
  await withContext(db, found.tenant_id, SYSTEM, async (tx) => {
    await tx.update(sessions).set({ endedAt: now }).where(eq(sessions.id, found.session_id));
    await recordAudit(tx, { action: "logout", actorUserId: found.user_id });
  });
}

export async function changePassword(
  db: Db,
  session: Session,
  input: { currentPassword: string; newPassword: string },
  opts: { now?: Date } = {},
): Promise<Session> {
  const problem = passwordProblem(input.newPassword);
  if (problem) throw new AuthError("WEAK_PASSWORD", problem);
  if (input.newPassword === input.currentPassword) {
    throw new AuthError("SAME_PASSWORD", "지금과 다른 비밀번호를 입력하세요.");
  }
  const error = await withContext(db, session.tenantId, SYSTEM, async (tx) => {
    const refused = await confirmPassword(
      tx,
      session,
      input.currentPassword,
      opts.now,
      "password.change_fail",
    );
    if (refused) return refused;
    await tx
      .update(users)
      .set({ passwordHash: await hashPassword(input.newPassword), mustChangePassword: false })
      .where(eq(users.id, session.userId));
    await forgetBrowsers(tx, session.userId);
    await recordAudit(tx, { action: "password.change", actorUserId: session.userId });
    return null;
  });
  if (error) throw error;
  return { ...session, mustChangePassword: false };
}

// 로그인한 사람의 비밀번호를 다시 확인한다. 틀린 횟수는 로그인 실패와 함께 센다(PRD 5.8 T6).
// 횟수가 남도록 오류를 던지지 않고 돌려준다. 부르는 쪽은 커밋한 뒤 던진다.
export async function confirmPassword(
  tx: Tx,
  session: Session,
  password: string,
  now: Date = new Date(),
  failAction = "password.confirm_fail",
): Promise<AuthError | null> {
  const wrong = () => new AuthError("WRONG_PASSWORD", "지금 비밀번호가 맞지 않습니다.");
  if (passwordBytes(password) > LIMITS.passwordBytes) return wrong();
  return asSystem(tx, async () => {
    const [user] = await tx.select().from(users).where(eq(users.id, session.userId)).for("update");
    if (!user) return wrong();
    const locked = () =>
      new AuthError(
        "ACCOUNT_LOCKED",
        `비밀번호를 ${MAX_FAILED_ATTEMPTS}번 잘못 입력해 잠겼습니다. ${LOCK_MINUTES}분 뒤 다시 시도하세요.`,
      );
    const entry = { actorUserId: user.id, targetType: "user", targetId: user.id };
    if (user.lockedUntil && user.lockedUntil > now) {
      await recordAudit(tx, {
        ...entry,
        action: "login.locked",
        detail: { until: user.lockedUntil },
      });
      return locked();
    }
    const correct = await verifyPassword(password, user.passwordHash);
    const failed = correct ? 0 : user.failedAttempts + 1;
    const lock = failed >= MAX_FAILED_ATTEMPTS;
    if (user.failedAttempts || user.lockedUntil || failed)
      await tx
        .update(users)
        .set({
          failedAttempts: lock ? 0 : failed,
          lockedUntil: lock ? new Date(now.getTime() + LOCK_MINUTES * MINUTE) : null,
        })
        .where(eq(users.id, user.id));
    if (correct) return null;
    await recordAudit(tx, {
      ...entry,
      action: failAction,
      detail: { failedAttempts: failed },
    });
    if (!lock) return wrong();
    await recordAudit(tx, { ...entry, action: "login.lock", detail: { minutes: LOCK_MINUTES } });
    return locked();
  });
}

// 로그인 사용자로 작업한다. 임시 비밀번호를 바꾸기 전에는 다른 기능을 쓸 수 없다.
export async function withSession<T>(
  db: Db,
  session: Session,
  fn: (tx: Tx) => Promise<T>,
  opts: ContextOptions = {},
) {
  if (session.mustChangePassword) {
    throw new AuthError("PASSWORD_CHANGE_REQUIRED", "비밀번호를 바꾼 뒤 사용할 수 있습니다.");
  }
  return withUser(db, session, fn, opts);
}
