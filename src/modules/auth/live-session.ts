import { and, eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { asSystem } from "./context";
import { AuthError } from "./errors";
import { sessions } from "./schema";
import { getSession, IDLE_MINUTES, MAX_SESSION_HOURS, type Session, withSession } from "./sessions";

const denied = () => new AuthError("LOGIN_FAILED", "로그인을 다시 확인하세요.");
// 미리 인증한 세션도 본문 수신/업무 잠금 대기 뒤에 현재 행과 시각을 재검증한다.
export async function validateLiveSession(
  tx: Tx,
  session: Session,
  now: () => Date = () => new Date(),
) {
  await lockTimeline(tx);
  const context = await tx.execute(sql`select app_tenant_id() as tenant,app_user_id() as actor`);
  const c = context.rows[0] as { tenant: string; actor: string };
  if (c.tenant !== session.tenantId || c.actor !== session.userId) throw denied();
  const [current] = await asSystem(tx, () =>
    tx
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.tenantId, session.tenantId),
          eq(sessions.userId, session.userId),
          eq(sessions.id, session.sessionId),
        ),
      )
      .for("update"),
  );
  const at = now().getTime();
  if (
    !current ||
    current.endedAt ||
    at - current.createdAt.getTime() > MAX_SESSION_HOURS * 3600_000 ||
    at - current.lastSeenAt.getTime() > IDLE_MINUTES * 60_000
  )
    throw denied();
}
export async function withLiveSession<T>(
  db: Db,
  token: string,
  fn: (tx: Tx, session: Session) => Promise<T>,
  now: () => Date = () => new Date(),
) {
  if (typeof token !== "string" || token.length < 1 || token.length > 256) throw denied();
  const session = await getSession(db, token, { now: now() });
  if (!session) throw denied();
  return withSession(
    db,
    session,
    async (tx) => {
      await validateLiveSession(tx, session, now);
      return fn(tx, session);
    },
    { now: now() },
  );
}
