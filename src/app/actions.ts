"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { AuthError, changePassword, login, logout } from "@/modules/auth";
import { requireSession, SESSION_COOKIE, sessionToken, setSessionCookie } from "./session";

export type FormState = { error: string } | null;

const message = (error: unknown) =>
  error instanceof AuthError ? error.message : "처리하지 못했습니다. 잠시 뒤 다시 시도하세요.";

export async function loginAction(_: FormState, form: FormData): Promise<FormState> {
  let mustChange = false;
  try {
    const { token, session } = await login(getDb(), {
      email: String(form.get("email") ?? ""),
      password: String(form.get("password") ?? ""),
    });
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
