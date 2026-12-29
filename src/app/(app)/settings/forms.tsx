"use client";

import type { ReactNode } from "react";
import { useFormAction } from "../../form-tools";
import type { SettingsState } from "./actions";

type Action = (state: SettingsState, form: FormData) => Promise<SettingsState>;

// 계정 초대·메일 처리 결과. 인증 링크와 비밀번호 원문은 화면에 출력하지 않는다.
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
      {state.email && (
        <p>
          초대 대상: <strong>{state.email}</strong>
        </p>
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
  onReset,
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
  // 성공 뒤 양식을 비울 때 부른다. 화면 상태로 값을 잡는 칸을 다시 맞출 때 쓴다.
  onReset?: () => void;
  children?: ReactNode;
}) {
  const { state, pending, form } = useFormAction(
    action,
    null,
    (next) => !!next && !("error" in next),
  );
  return (
    <form {...form} className={className} onReset={onReset}>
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
