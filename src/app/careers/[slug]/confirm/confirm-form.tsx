"use client";

import { useEffect, useState } from "react";
import { postJson, useTask } from "../../../(app)/client-task";

type Done = { company: string; title: string };

// 메일 검사 프로그램이 링크를 미리 열어도 접수되지 않게, 사람이 단추를 눌러야 마친다.
export function ConfirmForm({ slug }: { slug: string }) {
  const { busy, run, notice } = useTask();
  const [token, setToken] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  useEffect(() => {
    const read = () => {
      const found = new URLSearchParams(window.location.hash.slice(1)).get("token");
      // 개발 모드에서 두 번 실행돼도 이미 읽은 값을 빈 값으로 덮지 않는다.
      if (!found) return setToken((now) => now ?? "");
      setToken(found);
      setDone(null);
      // 주소창과 방문 기록에 링크 값이 남지 않게 한다.
      window.history.replaceState(null, "", window.location.pathname);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  if (done) {
    return (
      <div role="status">
        <h2>접수했습니다</h2>
        <p>
          {done.company}의 &quot;{done.title}&quot; 공고에 지원서를 접수했습니다. 이 창을 닫아도
          됩니다.
        </p>
      </div>
    );
  }
  if (token === null) return null;
  if (!token) return <p role="status">메일로 받은 링크를 다시 열어 주세요.</p>;
  return (
    <>
      <p>아래 단추를 누르면 지원서가 접수됩니다. 지원한 적이 없으면 이 창을 닫아 주세요.</p>
      {notice}
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void run(async () =>
            setDone(
              await postJson<Done>(
                "/api/careers/confirm",
                { slug, token },
                "결과를 확인하지 못했습니다. 단추를 다시 눌러 확인해 주세요.",
              ),
            ),
          )
        }
      >
        지원서 접수하기
      </button>
    </>
  );
}
