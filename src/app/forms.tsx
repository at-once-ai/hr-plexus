"use client";

import { useActionState, useState } from "react";
import { changePasswordAction, type FormState, loginAction } from "./actions";
import { BusyButton, PasswordField, PendingStatus } from "./ui-feedback";

function ErrorMessage({ state }: { state: FormState }) {
  if (!state || !("error" in state)) return null;
  return (
    <p id="auth-error" className="error" role="alert">
      {state.error}
    </p>
  );
}

export function LoginForm() {
  const [state, action, pending] = useActionState(loginAction, null);
  // 로그인에 실패해 양식이 비워져도 이메일은 남긴다. 비밀번호는 비운다.
  const [email, setEmail] = useState("");
  return (
    <form action={action} className="form">
      <label htmlFor="email">이메일</label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="username"
        defaultValue={email}
        onChange={(event) => setEmail(event.target.value)}
        required
        aria-describedby={state && "error" in state ? "auth-error" : undefined}
      />
      <label htmlFor="password">비밀번호</label>
      <PasswordField
        id="password"
        label="비밀번호"
        name="password"
        autoComplete="current-password"
        aria-describedby={state && "error" in state ? "auth-error" : undefined}
        required
      />
      <ErrorMessage state={state} />
      <BusyButton type="submit" busy={pending} busyLabel="확인 중…">
        로그인
      </BusyButton>
      <PendingStatus busy={pending}>로그인 정보를 확인하고 있습니다.</PendingStatus>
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
      <PasswordField
        id="currentPassword"
        label="지금 비밀번호"
        name="currentPassword"
        autoComplete="current-password"
        aria-describedby={state && "error" in state ? "auth-error" : undefined}
        required
      />
      <label htmlFor="newPassword">새 비밀번호</label>
      <PasswordField
        id="newPassword"
        label="새 비밀번호"
        name="newPassword"
        autoComplete="new-password"
        aria-describedby={`password-rule${state && "error" in state ? " auth-error" : ""}`}
        required
      />
      <p id="password-rule" className="hint">
        10자 이상, 영문과 숫자를 모두 넣으세요.
      </p>
      <label htmlFor="confirmPassword">새 비밀번호 확인</label>
      <PasswordField
        id="confirmPassword"
        label="새 비밀번호 확인"
        name="confirmPassword"
        autoComplete="new-password"
        aria-describedby={`password-rule${state && "error" in state ? " auth-error" : ""}`}
        required
      />
      <ErrorMessage state={state} />
      <BusyButton type="submit" busy={pending} busyLabel="바꾸는 중…">
        비밀번호 바꾸기
      </BusyButton>
      <PendingStatus busy={pending}>비밀번호 변경 결과를 확인하고 있습니다.</PendingStatus>
    </form>
  );
}
