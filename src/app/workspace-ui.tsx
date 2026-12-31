"use client";

import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef } from "react";

export function WorkspaceRouteTabs({
  links,
  label,
}: {
  links: { href: string; label: string }[];
  label: string;
}) {
  const path = usePathname();
  const active = links
    .filter((link) => path === link.href || path.startsWith(`${link.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return (
    <nav className="workspace-tabs" aria-label={label}>
      {links.map((link) => (
        <a
          key={link.href}
          href={link.href}
          aria-current={active === link.href ? "page" : undefined}
        >
          {link.label}
        </a>
      ))}
    </nav>
  );
}

// 업무 실행 중에는 Escape나 닫기로 처리 상태를 잃지 않는다.
export function WorkspaceDialog({
  title,
  busy,
  close,
  sheet = false,
  children,
}: {
  title: string;
  busy: boolean;
  close: () => void;
  // 휴대폰에서 화면 아래에 붙여 올린다
  sheet?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={sheet ? "workspace-dialog sheet" : "workspace-dialog"}
      aria-label={title}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={() => {
        // 개발 모드의 효과 재실행에서 이미 다시 열린 창의 과거 close 이벤트는 무시한다.
        if (ref.current?.open) return;
        // 일부 브라우저는 Escape를 거듭 누르면 취소 차단을 무시하고 닫는다.
        if (busy) ref.current?.showModal();
        else close();
      }}
    >
      <header className="workspace-dialog-head">
        <h2>{title}</h2>
        <button type="button" className="secondary small" disabled={busy} onClick={close}>
          닫기
        </button>
      </header>
      {children}
    </dialog>
  );
}
