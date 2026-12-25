import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS, readJsonRequest } from "@/lib/json-request";
import { AuthError, SecondFactor, withLiveSession } from "@/modules/auth";
import { currentSession, sessionToken } from "../../../session";

export const dynamic = "force-dynamic";
// 본인 계정의 2단계 인증 등록·확인·해제(PRD 5.8 T1~T7). 초기화는 시스템 관리자의 계정 화면에서 한다.
const fields: Record<string, "password" | "code"> = {
  begin: "password",
  finish: "code",
  verify: "code",
  release: "code",
};
const inputError = (message: string) => new AuthError("INPUT", message);
const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: PRIVATE_HEADERS });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ operation: string }> },
) {
  try {
    const { operation } = await params;
    if (!Object.hasOwn(fields, operation)) throw inputError("처리 종류를 확인하세요.");
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return refuse("같은 사이트에서 다시 요청하세요.", 403);
    const session = await currentSession();
    const token = await sessionToken();
    if (!session || session.mustChangePassword || !token)
      return refuse("로그인을 다시 확인하세요.", 401);
    const name = fields[operation];
    const input = await readJsonRequest(request, [name], 2048, inputError);
    const value = input[name];
    if (typeof value !== "string" || !value || value.length > 100)
      throw inputError("입력 내용을 확인하세요.");
    const factor = new SecondFactor();
    const result = await withLiveSession(getDb(), token, async (tx, live) => {
      if (operation === "begin") return factor.begin(tx, live, value);
      if (operation === "finish") return factor.finish(tx, live, value);
      return operation === "verify"
        ? factor.verify(tx, live, value)
        : factor.release(tx, live, value);
    });
    // 틀린 횟수를 커밋한 뒤 거절한다.
    if (result instanceof AuthError) throw result;
    return NextResponse.json({ result }, { headers: PRIVATE_HEADERS });
  } catch (error) {
    return error instanceof AuthError
      ? refuse(error.message, 400)
      : refuse("처리하지 못했습니다. 담당자에게 보호 설정 확인을 요청하세요.", 503);
  }
}
