"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PendingStatus } from "../../ui-feedback";

// 헬프데스크 화면이 함께 쓰는 요청 처리다. 자동 재요청은 하지 않는다.
export class ApiFailure extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export async function api<T>(operation: string, input: object = {}): Promise<T> {
  let response: Response;
  let data: { error?: unknown; result?: unknown };
  try {
    response = await fetch(`/api/helpdesk/${operation}`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    data = await response.json();
  } catch {
    throw new Error(
      "요청 결과를 확인하지 못했습니다. 자동 재요청하지 않습니다. 같은 요청의 처리 상태를 확인하세요.",
    );
  }
  if (!response.ok)
    throw new ApiFailure(
      typeof data.error === "string" ? data.error : "처리 상태를 확인하지 못했습니다.",
      response.status,
    );
  return data.result as T;
}
export function useTask() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      return await fn();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "처리하지 못했습니다. 자동으로 다시 요청하지 않습니다.",
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return {
    busy,
    error,
    run,
    notice: (
      <>
        <PendingStatus busy={busy}>
          요청을 처리하고 있습니다. 자동으로 다시 요청하지 않습니다.
        </PendingStatus>
        {error && (
          <p className="alert error" role="alert">
            {error}
          </p>
        )}
      </>
    ),
  };
}
export function useInitialTask(run: ReturnType<typeof useTask>["run"], load: () => Promise<void>) {
  useEffect(() => {
    let active = true;
    // Strict Mode의 첫 Effect 정리 후에만 조회한다. 변경 요청 취소/재시도는 하지 않는다.
    void Promise.resolve().then(() => {
      if (active) void run(load);
    });
    return () => {
      active = false;
    };
  }, [run, load]);
}

// 화면이 바뀌면 이전 버튼과 함께 초점이 사라지므로 새 단계의 제목으로 옮긴다.
export function useHeadingFocus(shown = true) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (shown) ref.current?.focus();
  }, [shown]);
  return ref;
}

export function useLeaveWarning(active = true) {
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);
}

const states: Record<string, string> = {
  open: "접수",
  resolved: "처리완료",
  expired: "원문 만료",
  reserved: "예약됨",
  calling: "처리 중",
  unknown: "처리 불명",
  used: "사용 확정",
  released: "예약 해제",
  not_received: "접수 기록 없음",
  already_started: "이미 처리 시작",
};
export const statusName = (value: string) => states[value] ?? "상태 확인 필요";
