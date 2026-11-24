import type { Tx } from "@/db/client";
import { getDb } from "@/db/client";
import { withSession } from "@/modules/auth";
import { requireSession } from "../../session";

export async function cardView<T>(fn: (tx: Tx) => Promise<T>): Promise<T | null> {
  const session = await requireSession();
  try {
    return await withSession(getDb(), session, fn);
  } catch {
    return null;
  }
}
export const UNAVAILABLE =
  "정보를 찾을 수 없거나 사용할 수 없습니다. 권한·구독·키 설정을 확인하세요.";
