import { EnvError } from "@/config/env";
import type { Tx } from "@/db/client";
import { getDb } from "@/db/client";
import { AuthError, type Session, withSession } from "@/modules/auth";
import { ContractError } from "@/modules/econtract";
import { SubscriptionError } from "@/modules/subscription";

export const PRIVATE_META = { robots: { index: false, follow: false } };
// 예상한 거절만 화면 문구로 바꾼다. 그 밖의 오류는 숨기지 않고 공통 오류 화면으로 보낸다.
export async function contractView<T>(
  session: Session,
  fn: (tx: Tx) => Promise<T>,
): Promise<{ data: T; error?: undefined } | { data?: undefined; error: string }> {
  try {
    return { data: await withSession(getDb(), session, fn) };
  } catch (error) {
    if (
      error instanceof ContractError ||
      error instanceof AuthError ||
      error instanceof SubscriptionError
    )
      return { error: error.message };
    if (error instanceof EnvError)
      return { error: "전자계약 보호 키가 설정되지 않았습니다. 담당자에게 알려 주세요." };
    throw error;
  }
}
