"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTask } from "../../(app)/client-task";
import { downloadPdf } from "../../(app)/econtract/download";
import { signApi } from "../api";

export function ExternalDocument({ id, number }: { id: string; number: string | null }) {
  const { busy, run, notice } = useTask();
  const [news, setNews] = useState("");
  return (
    <section className="panel" aria-labelledby="document-title">
      <h3 id="document-title">완료 계약서</h3>
      {number && <p>문서번호 {number}</p>}
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setNews("");
          void run(async () => {
            await downloadPdf("/api/sign/download", { id });
            setNews("내려받았습니다. 받은 기록이 남았습니다.");
          });
        }}
      >
        PDF 내려받기
      </button>
      <p role="status">{news}</p>
      {notice}
      <p className="hint">
        PDF의 모든 쪽에 내 이메일과 받은 시각이 들어갑니다. 개인정보가 있으니 안전하게 보관하세요.
        시험용이며 법적 효력이 없습니다.
      </p>
    </section>
  );
}

// 여럿이 쓰는 기기에서 계약서가 열린 채 남지 않게 한다.
export function LeaveButton() {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  return (
    <div>
      <button
        type="button"
        className="secondary"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await signApi("leave");
            router.push("/sign?done=left");
          })
        }
      >
        계약서 닫기
      </button>
      {notice}
    </div>
  );
}
