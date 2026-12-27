"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { type Party, partyName } from "@/modules/econtract/client";
import { useTask } from "../../client-task";
import { contractApi } from "../api";
import { type MailResult, MAIL_RESULTS as RESULTS } from "../mail-results";

type Delivery = {
  id: string;
  kind: "turn" | "completed";
  party: Party;
  status: MailResult;
  at: string;
};
const KINDS = { turn: "서명 차례 안내", completed: "완료 안내" };

// 메일이 접수돼도 받은 사람이 읽었다는 뜻은 아니다.
export function Deliveries({
  id,
  rows,
  sendable,
  batchId,
  external,
}: {
  id: string;
  rows: Delivery[];
  // 지금 메일을 받을 사람이 있는 상태인지
  sendable: boolean;
  // 일괄 등록한 계약이면 회사 서명자 안내는 묶음 화면에 있다.
  batchId: string | null;
  external: boolean;
}) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [news, setNews] = useState("");
  return (
    <section className="panel" aria-labelledby="mail-title">
      <h3 id="mail-title">안내 메일</h3>
      {batchId && (
        <p>
          일괄 등록한 계약입니다. 회사 서명자에게는 묶음으로 한 번 안내합니다.{" "}
          <a href={`/econtract/batch/${batchId}`}>묶음 보기</a>
        </p>
      )}
      {rows.length === 0 ? (
        <p className="muted">보낸 기록이 없습니다.</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row.id}>
              {row.at} · {partyName(row.party, external)} · {KINDS[row.kind]} ·{" "}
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
      <p className="hint">
        메일에는 링크만 넣고 계약 내용은 넣지 않습니다. 열려면 로그인이나 본인 확인이 필요합니다.
        {external && " 다시 보내면 외부인에게 간 앞 링크는 쓸 수 없게 됩니다."}
      </p>
    </section>
  );
}
