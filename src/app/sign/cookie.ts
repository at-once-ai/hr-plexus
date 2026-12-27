import { isProduction } from "@/config/env";
import { LINK_MINUTES } from "@/modules/econtract/client";

// 본인 확인을 마친 외부인의 표시. 직원 로그인과 따로 쓰며 DB에는 해시만 둔다.
export const SIGN_COOKIE = "hr_sign";
export const signCookieOptions = () => ({
  httpOnly: true,
  secure: isProduction(),
  sameSite: "strict" as const,
  path: "/",
  maxAge: LINK_MINUTES * 60,
});
