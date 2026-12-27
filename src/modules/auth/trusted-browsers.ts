import { and, eq, isNotNull, lte, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { recordAudit } from "./audit";
import { asSystem, withContext } from "./context";
import { hashToken, newSessionToken } from "./password";
import { secondFactors, sessions, trustedBrowsers } from "./schema";
import type { Session } from "./sessions";

// 2단계 인증을 마친 브라우저를 기억한다(PRD 5.8 T2). 기간은 늘어나지 않으며 원문은 쿠키에만 둔다.
export const TRUST_DAYS = 14;
const MAX_BROWSERS = 10;

// 비밀번호 변경·재설정, 등록 해제·초기화, 계정 중지 때 모두 잊는다.
export function forgetBrowsers(tx: Tx, userId: string) {
  return asSystem(tx, () => tx.delete(trustedBrowsers).where(eq(trustedBrowsers.userId, userId)));
}

// 방금 번호를 확인한 로그인에서만 부른다. 돌려준 값을 쿠키로 보낸다.
export async function rememberBrowser(tx: Tx, session: Session, now = new Date()) {
  const token = newSessionToken();
  await asSystem(tx, async () => {
    await tx
      .delete(trustedBrowsers)
      .where(and(eq(trustedBrowsers.userId, session.userId), lte(trustedBrowsers.expiresAt, now)));
    await tx.insert(trustedBrowsers).values({
      userId: session.userId,
      tokenHash: hashToken(token),
      createdAt: now,
      expiresAt: new Date(now.getTime() + TRUST_DAYS * 86_400_000),
    });
    // 오래된 것부터 버린다.
    await tx.execute(sql`delete from auth_trusted_browsers where user_id = ${session.userId}::uuid
      and id not in (select id from auth_trusted_browsers where user_id = ${session.userId}::uuid
        order by created_at desc, id limit ${MAX_BROWSERS})`);
  });
  await recordAudit(tx, {
    action: "second_factor.remember",
    targetType: "user",
    targetId: session.userId,
  });
  return token;
}

// 로그인 직후 기억한 브라우저면 이번 로그인의 인증을 마친 것으로 본다.
// 번호를 실제로 넣은 시각은 남기지 않으므로 회사 서명에는 쓸 수 없다.
export async function applyTrustedBrowser(
  db: Db,
  session: Session,
  token: string | null,
  opts: { now?: Date } = {},
) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token) || session.mustChangePassword) return false;
  const now = opts.now ?? new Date();
  return withContext(db, session.tenantId, { kind: "system" }, async (tx) => {
    const [found] = await tx
      .select({ id: trustedBrowsers.id })
      .from(trustedBrowsers)
      .innerJoin(secondFactors, eq(secondFactors.userId, trustedBrowsers.userId))
      .where(
        and(
          eq(trustedBrowsers.userId, session.userId),
          eq(trustedBrowsers.tokenHash, hashToken(token)),
          sql`${trustedBrowsers.expiresAt} > ${now.toISOString()}::timestamptz`,
          isNotNull(secondFactors.secret),
        ),
      );
    if (!found) return false;
    await tx
      .update(sessions)
      .set({ secondFactorAt: now })
      .where(and(eq(sessions.id, session.sessionId), eq(sessions.userId, session.userId)));
    await recordAudit(tx, {
      action: "second_factor.trusted",
      actorUserId: session.userId,
      targetType: "user",
      targetId: session.userId,
    });
    return true;
  });
}
