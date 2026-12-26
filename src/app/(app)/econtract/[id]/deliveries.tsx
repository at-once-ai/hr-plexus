"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PARTY_NAMES, type Party } from "@/modules/econtract/client";
import { useTask } from "../../client-task";
import { contractApi } from "../api";

type Delivery = {
  id: string;
  kind: "turn" | "completed";
  party: Party;
  status: "pending" | "mocked" | "sent" | "failed";
  at: string;
};
const KINDS = { turn: "서명 차례 안내", completed: "완료 안내" };
const RESULTS = {
  pending: "결과 확인 안 됨",
  mocked: "시험용 처리(실제 발송 안 함)",
  sent: "발송 접수",
  failed: "실패",
};

// 메일이 접수돼도 받은 사람이 읽었다는 뜻은 아니다.
export function Deliveries({
  id,
  rows,
  sendable,
}: {
  id: string;
  rows: Delivery[];
  // 지금 메일을 받을 사람이 있는 상태인지
  sendable: boolean;
}) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [news, setNews] = useState("");
  return (
    <section className="panel" aria-labelledby="mail-title">
      <h3 id="mail-title">안내 메일</h3>
      {rows.length === 0 ? (
        <p className="muted">보낸 기록이 없습니다.</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row.id}>
              {row.at} · {PARTY_NAMES[row.party]} · {KINDS[row.kind]} ·{" "}
              {row.status === "failed" ? <strong>실패</strong> : RESULTS[row.status]}
            </li>
          ))}
        </ul>
      )}
      {sendable && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            setNews("");
            void run(async () => {
              const { mail } = await contractApi<{ mail: Delivery["status"] | null }>("resend", {
                id,
              });
              if (!mail) throw new Error("지금 메일을 받을 사람이 없습니다.");
              router.refresh();
              if (mail === "failed")
                throw new Error("메일을 보내지 못했습니다. 잠시 뒤 다시 보내세요.");
              setNews(`다시 보냈습니다: ${RESULTS[mail]}`);
            });
          }}
        >
          다시 보내기
        </button>
      )}
      <p role="status">{news}</p>
      {notice}
      <p className="hint">메일에는 로그인이 필요한 링크만 넣습니다. 계약 내용은 넣지 않습니다.</p>
    </section>
  );
}
