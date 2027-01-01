"use client";

import { useRef, useState, useSyncExternalStore } from "react";

const never = () => () => {};

// 공고 주소와 복사 단추(N14, P6). 밖에서 볼 수 있는 공고에만 보인다.
export function PostingAddress({ path }: { path: string }) {
  const origin = useSyncExternalStore(
    never,
    () => window.location.origin,
    () => "",
  );
  const input = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      setSaid("주소를 복사했습니다.");
    } catch {
      input.current?.select();
      setSaid("자동으로 복사하지 못했습니다. 선택된 주소를 직접 복사해 주세요.");
    }
  };
  return (
    <div className="posting-address">
      <label>
        공고 주소
        <input ref={input} type="text" readOnly value={`${origin}${path}`} />
      </label>
      <button type="button" className="secondary" onClick={copy}>
        주소 복사
      </button>
      <p className="field-help" role="status">
        {said}
      </p>
    </div>
  );
}
