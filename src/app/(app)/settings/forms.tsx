"use client";

import { type ReactNode, useActionState } from "react";
import type { SettingsState } from "./actions";

type Action = (state: SettingsState, form: FormData) => Promise<SettingsState>;

// 처리 결과. 임시 비밀번호는 이 화면에 한 번만 보이고 어디에도 저장하지 않는다(PRD 14.4-10).
export function Result({ state }: { state: SettingsState }) {
  if (!state) return null;
  if ("error" in state) {
    return (
      <p className="alert danger" role="alert">
        {state.error}
      </p>
    );
  }
  return (
    <div className="alert success" role="status">
      <p>{state.ok}</p>
      {state.temporaryPassword && (
        <>
          <p>
            {state.email && (
              <>
                이메일: <strong>{state.email}</strong>
                <br />
              </>
            )}
            임시 비밀번호: <code className="secret">{state.temporaryPassword}</code>
          </p>
          <p className="hint">
            이 비밀번호는 지금 한 번만 보입니다. 본인에게 직접 전달하세요. 첫 로그인 때 바꿔야
            합니다.
          </p>
        </>
      )}
    </div>
  );
}

// 서버 액션 양식. 숨은 값과 입력 칸은 children으로 넣는다.
export function ActionForm({
  action,
  submit,
  pending: pendingLabel = "처리 중…",
  className = "form",
  confirm,
  variant,
  children,
}: {
  action: Action;
  submit: string;
  pending?: string;
  className?: string;
  // 실수 방지 확인 문구(브라우저 확인 창 대신 체크 칸)
  confirm?: string;
  // 단추 종류: 기본(주요), secondary(보조), danger(되돌리기 어려운 처리)
  variant?: "secondary" | "danger";
  children?: ReactNode;
}) {
  const [state, run, pending] = useActionState(action, null);
  return (
    <form action={run} className={className}>
      {children}
      {confirm && (
        <label className="consent">
          <input type="checkbox" required /> <span>{confirm}</span>
        </label>
      )}
      <button type="submit" className={variant} disabled={pending}>
        {pending ? pendingLabel : submit}
      </button>
      <Result state={state} />
    </form>
  );
}
