import { randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { requirePermission } from "./access";
import { recordAudit } from "./audit";
import { asSystem, withContext } from "./context";
import { AuthError } from "./errors";
import { hashPassword, hashToken, passwordProblem } from "./password";
import { emailTokens, sessions, users } from "./schema";
import { forgetBrowsers } from "./trusted-browsers";

const DAY = 24 * 60 * 60_000;
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const PURPOSES = ["invite", "reset"] as const;
export type EmailTokenPurpose = (typeof PURPOSES)[number];

// 호출자는 이미 권한을 확인했거나 고객사 개통 시스템 문맥이어야 한다.
export async function issueEmailToken(
  tx: Tx,
  userId: string,
  purpose: EmailTokenPurpose,
  now = new Date(),
) {
  const [user] = await tx
    .select({
      id: users.id,
      tenantId: users.tenantId,
      email: users.email,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!user || user.disabledAt)
    throw new AuthError("USER_NOT_FOUND", "사용 가능한 계정을 찾을 수 없습니다.");

  const token = randomBytes(32).toString("base64url");
  await asSystem(tx, async () => {
    await tx.execute(sql`select id from users where id = ${userId} for update`);
    const recent = await tx
      .select({ id: emailTokens.id })
      .from(emailTokens)
      .where(
        and(
          eq(emailTokens.userId, userId),
          gt(emailTokens.createdAt, new Date(now.getTime() - DAY)),
        ),
      );
    if (recent.length >= 5) {
      throw new AuthError("EMAIL_RATE_LIMIT", "요청이 많습니다. 잠시 뒤 다시 시도하세요.");
    }

    await tx
      .update(emailTokens)
      .set({ consumedAt: now })
      .where(and(eq(emailTokens.userId, userId), isNull(emailTokens.consumedAt)));
    await tx.insert(emailTokens).values({
      tenantId: user.tenantId,
      userId,
      purpose,
      tokenHash: hashToken(token),
      createdAt: now,
      expiresAt: new Date(now.getTime() + DAY),
    });
  });
  return { token, email: user.email, tenantId: user.tenantId };
}

export async function prepareAccountEmail(
  tx: Tx,
  userId: string,
  purpose: EmailTokenPurpose,
  now = new Date(),
) {
  await requirePermission(tx, "admin", {
    action: purpose === "invite" ? "account.invite" : "account.reset_password",
    targetType: "user",
    targetId: userId,
  });
  const [user] = await tx
    .select({
      tenantId: users.tenantId,
      email: users.email,
      mustChangePassword: users.mustChangePassword,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) throw new AuthError("USER_NOT_FOUND", "계정을 찾을 수 없습니다.");
  if (user.disabledAt)
    throw new AuthError("USER_NOT_FOUND", "사용 가능한 계정을 찾을 수 없습니다.");
  if (purpose === "invite" && !user.mustChangePassword) {
    throw new AuthError("INVITE_NOT_PENDING", "초대가 필요한 계정이 아닙니다.");
  }
  const issued = await issueEmailToken(tx, userId, purpose, now);
  await recordAudit(tx, {
    action: purpose === "invite" ? "account.invite.send" : "password.reset.request",
    targetType: "user",
    targetId: userId,
  });
  return { ...issued, purpose };
}

export async function consumeEmailToken(
  db: Db,
  input: { token: string; purpose: EmailTokenPurpose; password: string },
  opts: { now?: Date } = {},
) {
  const problem = passwordProblem(input.password);
  if (problem) throw new AuthError("WEAK_PASSWORD", problem);
  if (!TOKEN_FORMAT.test(input.token))
    throw new AuthError("INVALID_EMAIL_TOKEN", "링크가 만료되었거나 이미 사용되었습니다.");
  const now = opts.now ?? new Date();
  const hash = hashToken(input.token);
  const found = await db.transaction(async (tx) => {
    await tx.execute(sql`set local role app_user`);
    return tx.execute(
      sql`select * from auth_find_email_token(${hash}, ${input.purpose}, ${now.toISOString()}::timestamptz)`,
    );
  });
  const row = found.rows[0] as { tenant_id: string; user_id: string } | undefined;
  if (!row) throw new AuthError("INVALID_EMAIL_TOKEN", "링크가 만료되었거나 이미 사용되었습니다.");

  const consumed = await withContext(
    db,
    row.tenant_id,
    { kind: "system" },
    async (tx) => {
      const result = await tx.execute(
        sql`select user_id from auth_consume_email_token(${hash}, ${input.purpose}, ${now.toISOString()}::timestamptz)`,
      );
      if (result.rows.length !== 1) return false;
      const passwordHash = await hashPassword(input.password);
      await tx
        .update(users)
        .set({
          passwordHash,
          mustChangePassword: false,
          failedAttempts: 0,
          lockedUntil: null,
        })
        .where(eq(users.id, row.user_id));
      await tx
        .update(sessions)
        .set({ endedAt: now })
        .where(and(eq(sessions.userId, row.user_id), sql`${sessions.endedAt} is null`));
      await forgetBrowsers(tx, row.user_id);
      // Completing either link invalidates every outstanding invite/reset link for this account.
      await tx
        .update(emailTokens)
        .set({ consumedAt: now })
        .where(and(eq(emailTokens.userId, row.user_id), isNull(emailTokens.consumedAt)));
      await recordAudit(tx, {
        action: input.purpose === "invite" ? "account.invite.accept" : "password.reset",
        actorUserId: row.user_id,
        targetType: "user",
        targetId: row.user_id,
      });
      return true;
    },
    { now },
  );
  if (!consumed)
    throw new AuthError("INVALID_EMAIL_TOKEN", "링크가 만료되었거나 이미 사용되었습니다.");
}

export function safeEmailTokenPurpose(value: unknown): value is EmailTokenPurpose {
  return typeof value === "string" && PURPOSES.includes(value as EmailTokenPurpose);
}
