import { getDb, type Tx } from "@/db/client";
import { AtsError } from "@/modules/ats";
import { AccessDeniedError, withSession } from "@/modules/auth";
import { SubscriptionError } from "@/modules/subscription";
import { requireSession } from "../../session";

// 사용자에게 그대로 보여도 되는 오류만 문구로 바꾼다.
export const atsMessage = (error: unknown) =>
  error instanceof AtsError ||
  error instanceof AccessDeniedError ||
  error instanceof SubscriptionError
    ? error.message
    : null;

// 권한 거부는 withSession 밖으로 나와야 감사 로그에 남는다.
export async function loadAts<T>(fn: (tx: Tx) => Promise<T>) {
  const session = await requireSession();
  try {
    return { ok: true as const, value: await withSession(getDb(), session, fn) };
  } catch (error) {
    const message = atsMessage(error);
    if (message === null) throw error;
    return { ok: false as const, message };
  }
}
