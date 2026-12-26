"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import {
  AuthError,
  applyTrustedBrowser,
  changePassword,
  consumeEmailToken,
  login,
  logout,
  requestPasswordReset,
  safeEmailTokenPurpose,
} from "@/modules/auth";
import {
  requireSession,
  SESSION_COOKIE,
  sessionToken,
  setSessionCookie,
  TRUST_COOKIE,
} from "./session";

export type FormState = { error: string } | { ok: string } | null;

const message = (error: unknown) =>
  error instanceof AuthError ? error.message : "처리하지 못했습니다. 잠시 뒤 다시 시도하세요.";

export async function loginAction(_: FormState, form: FormData): Promise<FormState> {
  let mustChange = false;
  try {
    const { token, session } = await login(getDb(), {
      email: String(form.get("email") ?? ""),
      password: String(form.get("password") ?? ""),
    });
    try {
      await applyTrustedBrowser(
        getDb(),
        session,
        (await cookies()).get(TRUST_COOKIE)?.value ?? null,
      );
    } catch {
      // 기억한 브라우저를 확인하지 못해도 로그인은 이어 가고, 필요할 때 번호를 다시 묻는다.
      console.error("기억한 브라우저 확인에 실패했습니다.");
    }
    await setSessionCookie(token);
    mustChange = session.mustChangePassword;
  } catch (error) {
    return { error: message(error) };
  }
  redirect(mustChange ? "/change-password" : "/");
}

export async function logoutAction() {
  const token = await sessionToken();
  if (token) await logout(getDb(), token);
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}

export async function changePasswordAction(_: FormState, form: FormData): Promise<FormState> {
  const session = await requireSession({ allowPasswordChange: true });
  const newPassword = String(form.get("newPassword") ?? "");
  if (newPassword !== String(form.get("confirmPassword") ?? "")) {
    return { error: "새 비밀번호와 확인 값이 다릅니다." };
  }
  try {
    await changePassword(getDb(), session, {
      currentPassword: String(form.get("currentPassword") ?? ""),
      newPassword,
    });
  } catch (error) {
    return { error: message(error) };
  }
  redirect("/?changed=1");
}

export async function requestPasswordResetAction(_: FormState, form: FormData): Promise<FormState> {
  try {
    await requestPasswordReset(getDb(), String(form.get("email") ?? ""));
  } catch {
    // Same public response even if delivery is disabled or the provider is temporarily unavailable.
  }
  return { ok: "계정이 있다면 비밀번호 재설정 안내를 보냈습니다. 이메일을 확인하세요." };
}

export async function finishEmailLinkAction(_: FormState, form: FormData): Promise<FormState> {
  const purpose = String(form.get("purpose") ?? "");
  if (!safeEmailTokenPurpose(purpose)) return { error: "링크를 확인할 수 없습니다." };
  const password = String(form.get("newPassword") ?? "");
  if (password !== String(form.get("confirmPassword") ?? "")) {
    return { error: "새 비밀번호와 확인 값이 다릅니다." };
  }
  try {
    await consumeEmailToken(getDb(), {
      token: String(form.get("token") ?? ""),
      purpose,
      password,
    });
  } catch (error) {
    return { error: message(error) };
  }
  redirect("/login?emailLink=complete");
}
