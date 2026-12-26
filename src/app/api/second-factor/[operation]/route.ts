import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS, readJsonRequest } from "@/lib/json-request";
import {
  AuthError,
  forgetBrowsers,
  recordAudit,
  rememberBrowser,
  SecondFactor,
  withLiveSession,
} from "@/modules/auth";
import { currentSession, sessionToken, TRUST_COOKIE, trustCookieOptions } from "../../../session";

export const dynamic = "force-dynamic";
// 본인 계정의 2단계 인증 등록·확인·해제(PRD 5.8 T1~T7). 초기화는 시스템 관리자의 계정 화면에서 한다.
const fields: Record<string, "password" | "code" | null> = {
  begin: "password",
  finish: "code",
  verify: "code",
  release: "code",
  forget: null,
};
// 번호를 확인한 뒤 이 브라우저를 기억할 수 있는 처리
const REMEMBERS = new Set(["finish", "verify"]);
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
    const allowed = [...(name ? [name] : []), ...(REMEMBERS.has(operation) ? ["remember"] : [])];
    const input = await readJsonRequest(request, allowed, 2048, inputError);
    const value = name ? input[name] : "";
    if (typeof value !== "string" || (name && !value) || value.length > 100)
      throw inputError("입력 내용을 확인하세요.");
    const remember = input.remember ?? false;
    if (typeof remember !== "boolean") throw inputError("입력 내용을 확인하세요.");
    let trusted: string | null = null;
    const factor = new SecondFactor();
    const result = await withLiveSession(getDb(), token, async (tx, live) => {
      if (operation === "begin") return factor.begin(tx, live, value);
      if (operation === "release") return factor.release(tx, live, value);
      if (operation === "forget") {
        await forgetBrowsers(tx, live.userId);
        await recordAudit(tx, {
          action: "second_factor.forget",
          targetType: "user",
          targetId: live.userId,
        });
        return null;
      }
      const done =
        operation === "finish"
          ? await factor.finish(tx, live, value)
          : await factor.verify(tx, live, value);
      if (remember && !(done instanceof AuthError)) trusted = await rememberBrowser(tx, live);
      return done;
    });
    // 틀린 횟수를 커밋한 뒤 거절한다.
    if (result instanceof AuthError) throw result;
    const response = NextResponse.json({ result }, { headers: PRIVATE_HEADERS });
    if (trusted) response.cookies.set(TRUST_COOKIE, trusted, trustCookieOptions());
    if (operation === "forget" || operation === "release") response.cookies.delete(TRUST_COOKIE);
    return response;
  } catch (error) {
    return error instanceof AuthError
      ? refuse(error.message, 400)
      : refuse("처리하지 못했습니다. 담당자에게 보호 설정 확인을 요청하세요.", 503);
  }
}
