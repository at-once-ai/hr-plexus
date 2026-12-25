import type { Db, Tx } from "@/db/client";
import { type Session, validateLiveSession, withLiveSession } from "@/modules/auth";
import { requireSubscribed } from "@/modules/subscription";

export async function validateHelpdeskSession(
  tx: Tx,
  session: Session,
  now: () => Date = () => new Date(),
) {
  await validateLiveSession(tx, session, now);
  await requireSubscribed(tx, "hr_ops");
}
export async function withHelpdeskSession<T>(
  db: Db,
  token: string,
  fn: (tx: Tx, session: Session) => Promise<T>,
  now: () => Date = () => new Date(),
) {
  return withLiveSession(
    db,
    token,
    async (tx, session) => {
      await requireSubscribed(tx, "hr_ops");
      return fn(tx, session);
    },
    now,
  );
}
