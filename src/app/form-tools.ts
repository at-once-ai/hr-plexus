"use client";

import { type FormEvent, startTransition, useActionState, useEffect, useRef } from "react";

// 서버 액션 양식 공통 처리: 오류가 나면 입력한 값을 그대로 두고, 성공했을 때만 비운다.
export function useFormAction<S>(
  action: (state: Awaited<S>, data: FormData) => S | Promise<S>,
  initial: Awaited<S>,
  succeeded: (state: Awaited<S>) => boolean,
  { reset = true }: { reset?: boolean } = {},
) {
  const [state, run, pending] = useActionState(action, initial);
  const ref = useRef<HTMLFormElement>(null);
  const check = useRef(succeeded);
  useEffect(() => {
    if (reset && state !== initial && check.current(state)) ref.current?.reset();
  }, [state, initial, reset]);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    // 어떤 단추를 눌렀는지(승인·반려 등)도 함께 보낸다.
    const data = new FormData(
      event.currentTarget,
      (event.nativeEvent as SubmitEvent).submitter as HTMLElement | null,
    );
    startTransition(() => run(data));
  };
  return { state, pending, form: { ref, action: run, onSubmit } };
}
