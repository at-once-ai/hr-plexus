"use client";

import { type ComponentProps, useState } from "react";

// 값은 입력 요소에만 두고 표시 여부만 관리한다. 저장·복사·외부 전송은 하지 않는다.
export function PasswordField({
  id,
  label,
  ...props
}: Omit<ComponentProps<"input">, "type" | "id"> & { id: string; label: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="password-field">
      <input {...props} id={id} type={visible ? "text" : "password"} />
      <button
        type="button"
        className="secondary password-toggle"
        aria-label={`${label} 표시`}
        aria-controls={id}
        aria-pressed={visible}
        disabled={props.disabled}
        onClick={() => setVisible((value) => !value)}
      >
        {visible ? "숨기기" : "표시"}
      </button>
    </div>
  );
}

export function BusyButton({
  busy,
  busyLabel,
  children,
  disabled,
  ...props
}: ComponentProps<"button"> & { busy: boolean; busyLabel: string }) {
  return (
    <button {...props} disabled={disabled || busy} aria-busy={busy}>
      {busy && <span className="busy-spinner" aria-hidden="true" />}
      {busy ? busyLabel : children}
    </button>
  );
}

export function PendingStatus({ busy, children }: { busy: boolean; children: string }) {
  return (
    <p className="pending-status" role="status" aria-live="polite" aria-atomic="true">
      {busy ? children : ""}
    </p>
  );
}
