"use client";

import { type ReactNode, useEffect, useRef } from "react";

// 요청·취소로 상태가 바뀌면 누른 단추가 사라지므로 제목으로 초점을 옮겨 새 상태를 읽어 준다.
export function ContractHeading({
  title,
  status,
  children,
}: {
  title: string;
  status: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  const before = useRef(status);
  useEffect(() => {
    if (before.current !== status) ref.current?.focus();
    before.current = status;
  }, [status]);
  return (
    <div>
      <h2 ref={ref} tabIndex={-1} aria-describedby="contract-status">
        {title}
      </h2>
      <p id="contract-status">{children}</p>
    </div>
  );
}
