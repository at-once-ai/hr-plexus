"use client";

import { useActionState, useEffect, useState } from "react";
import { type FormState, finishEmailLinkAction, requestPasswordResetAction } from "./actions";
import { BusyButton, PasswordField, PendingStatus } from "./ui-feedback";

function Feedback({ state }: { state: FormState }) {
  if (!state) return null;
  const text = "error" in state ? state.error : state.ok;
  return (
    <p
      id="email-feedback"
      className={"error" in state ? "error" : "alert success"}
      role={"error" in state ? "alert" : "status"}
    >
      {text}
    </p>
  );
}

function useLinkToken() {
  const [token, setToken] = useState("");
  useEffect(() => {
    const found = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    // StrictMode의 effect 재실행에서도 이미 읽고 주소에서 지운 토큰을 빈 값으로 덮지 않는다.
    if (!found) return;
    setToken(found);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  return token;
}

function SetPasswordForm({ token, purpose }: { token: string; purpose: "invite" | "reset" }) {
  const [state, action, pending] = useActionState(finishEmailLinkAction, null);
  return (
    <form className="form" action={action}>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="purpose" value={purpose} />
      <label htmlFor="newPassword">새 비밀번호</label>
      <PasswordField
        id="newPassword"
        label="새 비밀번호"
        name="newPassword"
        autoComplete="new-password"
        minLength={10}
        aria-describedby={`password-rule${state ? " email-feedback" : ""}`}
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
        minLength={10}
        aria-describedby={`password-rule${state ? " email-feedback" : ""}`}
        required
      />
      <Feedback state={state} />
      <BusyButton type="submit" busy={pending} busyLabel="저장 중…">
        비밀번호 설정
      </BusyButton>
      <PendingStatus busy={pending}>비밀번호 설정 결과를 확인하고 있습니다.</PendingStatus>
    </form>
  );
}

export function ActivateAccountForm() {
  const token = useLinkToken();
  return token ? (
    <SetPasswordForm token={token} purpose="invite" />
  ) : (
    <p role="status">
      메일의 초대 링크를 열어 주세요. 링크가 만료되었거나 이미 사용했다면 관리자에게 새 초대를
      요청하세요.
    </p>
  );
}

export function PasswordResetForm() {
  const token = useLinkToken();
  const [state, action, pending] = useActionState(requestPasswordResetAction, null);
  const [email, setEmail] = useState("");
  return token ? (
    <SetPasswordForm token={token} purpose="reset" />
  ) : (
    <form className="form" action={action}>
      <label htmlFor="reset-email">계정 이메일</label>
      <input
        id="reset-email"
        name="email"
        type="email"
        autoComplete="email"
        defaultValue={email}
        onChange={(event) => setEmail(event.target.value)}
        maxLength={254}
        aria-describedby={state ? "email-feedback" : undefined}
        required
      />
      <Feedback state={state} />
      <BusyButton type="submit" busy={pending} busyLabel="요청 중…">
        재설정 안내 받기
      </BusyButton>
      <PendingStatus busy={pending}>재설정 안내 요청을 처리하고 있습니다.</PendingStatus>
    </form>
  );
}
