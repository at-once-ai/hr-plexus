import type { Tx } from "@/db/client";
import { getDb } from "@/db/client";
import { AccessDeniedError, withSession } from "@/modules/auth";
import { loadShell } from "../shell";

// 설정 화면 공통: 기능이 시스템 관리자 권한을 확인한다. 거부되면 withSession이 감사 로그에 남기고,
// 화면에는 null을 돌려 안내만 보여 준다.
export async function adminView<T>(fn: (tx: Tx) => Promise<T>): Promise<T | null> {
  const shell = await loadShell();
  try {
    return await withSession(getDb(), shell.session, fn);
  } catch (error) {
    if (error instanceof AccessDeniedError) return null;
    throw error;
  }
}

export const NOT_ADMIN = "시스템 관리자만 볼 수 있는 화면입니다.";
