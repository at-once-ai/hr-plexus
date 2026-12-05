"use client";

import { useActionState } from "react";
import { changePasswordAction, type FormState, loginAction } from "./actions";

function ErrorMessage({ state }: { state: FormState }) {
  if (!state || !("error" in state)) return null;
  return (
    <p className="error" role="alert">
      {state.error}
    </p>
  );
}

export function LoginForm() {
  const [state, action, pending] = useActionState(loginAction, null);
  return (
    <form action={action} className="form">
      <label htmlFor="email">이메일</label>
      <input id="email" name="email" type="email" autoComplete="username" required />
      <label htmlFor="password">비밀번호</label>
      <input
        id="password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
      />
      <ErrorMessage state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "확인 중…" : "로그인"}
      </button>
      <p>
        <a href="/password-reset">비밀번호를 잊으셨나요?</a>
      </p>
    </form>
  );
}

export function ChangePasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, null);
  return (
    <form action={action} className="form">
      <label htmlFor="currentPassword">지금 비밀번호</label>
      <input
        id="currentPassword"
        name="currentPassword"
        type="password"
        autoComplete="current-password"
        required
      />
      <label htmlFor="newPassword">새 비밀번호</label>
      <input
        id="newPassword"
        name="newPassword"
        type="password"
        autoComplete="new-password"
        aria-describedby="password-rule"
        required
      />
      <p id="password-rule" className="hint">
        10자 이상, 영문과 숫자를 모두 넣으세요.
      </p>
      <label htmlFor="confirmPassword">새 비밀번호 확인</label>
      <input
        id="confirmPassword"
        name="confirmPassword"
        type="password"
        autoComplete="new-password"
        required
      />
      <ErrorMessage state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "바꾸는 중…" : "비밀번호 바꾸기"}
      </button>
    </form>
  );
}
