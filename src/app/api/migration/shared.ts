import { NextResponse } from "next/server";
import type { Tx } from "@/db/client";
import { getDb } from "@/db/client";
import { AuthError, type Session, withSession } from "@/modules/auth";
import { currentSession } from "../../session";

// 이관 화면이 부르는 처리(PRD 14.4-12). 로그인 사용자 문맥으로 실행하고 거부 사유를 그대로 알려 준다.
export async function asUser(fn: (tx: Tx, session: Session) => Promise<Response>) {
  const session = await currentSession();
  if (!session) {
    return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  }
  try {
    return await withSession(getDb(), session, (tx) => fn(tx, session));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    throw error;
  }
}

// 올린 파일은 메모리에서만 읽는다(저장하지 않음)
export async function readUpload(request: Request) {
  const form = await request.formData();
  const file = form.get("file");
  const baseDate = String(form.get("baseDate") ?? "");
  if (!(file instanceof File)) return null;
  return { file: new Uint8Array(await file.arrayBuffer()), baseDate };
}
