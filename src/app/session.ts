import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getSession, MAX_SESSION_HOURS, type Session } from "@/modules/auth";

// 브라우저에는 세션 토큰만 쿠키로 준다(PRD 14.4-10).
export const SESSION_COOKIE = "hr_session";

export async function setSessionCookie(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_SESSION_HOURS * 60 * 60,
  });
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
