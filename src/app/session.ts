import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isProduction } from "@/config/env";
import { getDb } from "@/db/client";
import { getSession, MAX_SESSION_HOURS, type Session, TRUST_DAYS } from "@/modules/auth";

// 브라우저에는 세션 토큰만 쿠키로 준다(PRD 14.4-10).
export const SESSION_COOKIE = "hr_session";

// 운영에서는 HTTPS로만 보내고(Secure), 스크립트로 읽을 수 없게 한다(PRD 14.4-13)
export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: isProduction(),
    sameSite: "lax" as const,
    path: "/",
    maxAge: MAX_SESSION_HOURS * 60 * 60,
  };
}

// 2단계 인증을 기억한 브라우저의 표시. 로그인할 때만 읽는다.
export const TRUST_COOKIE = "hr_trusted";
export const trustCookieOptions = () => ({
  ...sessionCookieOptions(),
  sameSite: "strict" as const,
  maxAge: TRUST_DAYS * 24 * 60 * 60,
});

export async function setSessionCookie(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions());
}

export async function sessionToken() {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export async function currentSession(): Promise<Session | null> {
  const token = await sessionToken();
  return token ? getSession(getDb(), token) : null;
}

// 로그인이 필요한 화면. 임시 비밀번호면 비밀번호 변경 화면으로 보낸다.
export async function requireSession(opts: { allowPasswordChange?: boolean } = {}) {
  const session = await currentSession();
  if (!session) redirect("/login");
  if (session.mustChangePassword && !opts.allowPasswordChange) redirect("/change-password");
  return session;
}
