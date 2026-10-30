import { NextResponse } from "next/server";
import type { Tx } from "@/db/client";
import { getDb } from "@/db/client";
import { AuthError, type Session, withSession } from "@/modules/auth";
import { CoreHrError } from "@/modules/core-hr";
import { currentSession } from "../../session";
import { type HistoryUpload, readHistoryUpload, readUpload, type Upload } from "./upload";

// 이관 화면이 부르는 처리(PRD 14.4-12). 로그인 사용자 문맥으로 실행하고 거부 사유를 그대로 알려 준다.
// 그 밖의 오류는 내부 내용을 응답에 담지 않고 서버 로그에만 남긴다(PRD 14.4-13).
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
    // 업무 규칙 위반은 사용자용 사유만 담는다(예: 되돌리는 사유 없음)
    if (error instanceof CoreHrError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[migration]", error);
    return NextResponse.json(
      { error: "처리하지 못했습니다. 잠시 뒤 다시 시도하세요." },
      { status: 500 },
    );
  }
}

// 업로드를 읽고, 문제가 있으면 사유를 담은 응답을 돌려준다
export async function withUpload(
  request: Request,
  fn: (upload: Upload) => Promise<Response>,
): Promise<Response> {
  const upload = await readUpload(request);
  if ("error" in upload) {
    return NextResponse.json({ error: upload.error }, { status: upload.status });
  }
  return fn(upload);
}

export async function withHistoryUpload(
  request: Request,
  fn: (upload: HistoryUpload) => Promise<Response>,
): Promise<Response> {
  const upload = await readHistoryUpload(request);
  if ("error" in upload) {
    return NextResponse.json({ error: upload.error }, { status: upload.status });
  }
  return fn(upload);
}
