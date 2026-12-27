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
  attachment: "attached" | "too_large" | null;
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
  recipients,
}: {
  id: string;
  rows: Delivery[];
  // 지금 메일을 받을 사람이 있는 상태인지
  sendable: boolean;
  // 일괄 등록한 계약이면 회사 서명자 안내는 묶음 화면에 있다.
  batchId: string | null;
  external: boolean;
  // 완료된 계약에서 서명본을 받을 사람과 주소
  recipients: string[] | null;
}) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [news, setNews] = useState("");
  const [checked, setChecked] = useState(false);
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
              {row.attachment === "attached" &&
                (row.status === "failed"
                  ? " · 서명본 PDF를 첨부해 보내려 했음"
                  : " · 서명본 PDF 첨부")}
              {row.attachment === "too_large" && (
                <strong> · 파일이 커서 첨부하지 못함(링크만 보냄)</strong>
              )}
            </li>
          ))}
        </ul>
      )}
      {sendable && recipients && (
        <>
          <p>서명본 PDF를 받을 곳</p>
          <ul>
            {recipients.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
          <label className="consent">
            <input
              type="checkbox"
              checked={checked}
              onChange={(event) => setChecked(event.target.checked)}
            />
            받을 곳을 확인했습니다. 앞서 실패한 사람이 있으면 그 사람에게만 보냅니다.
          </label>
          <p className="hint">
            직원이 주소를 잘못 적었다면 다시 보내지 말고, 앱에서 내려받게 하거나 직접 전달하세요.
          </p>
        </>
      )}
      {sendable && (
        <button
          type="button"
          className="secondary"
          disabled={busy || (recipients !== null && !checked)}
          onClick={() => {
            setNews("");
            void run(async () => {
              const { mail } = await contractApi<{ mail: MailResult | "unreachable" | null }>(
                "resend",
                {
                  id,
                },
              );
              if (!mail) throw new Error("지금 메일을 받을 사람이 없습니다.");
              router.refresh();
              setChecked(false);
              if (mail === "unreachable")
                throw new Error(
                  "직원의 계정을 쓸 수 없고 따로 정한 메일이 없어 보낼 수 없습니다. PDF를 내려받아 직접 전달하세요.",
                );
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
        서명 차례에는 링크만 보내고, 모두 서명하면 두 사람에게 서명본 PDF를 첨부해 보냅니다. 메일이
        접수됐어도 읽었다는 뜻은 아닙니다.
        {external && " 다시 보내면 외부인에게 간 앞 링크는 쓸 수 없게 됩니다."}
      </p>
    </section>
  );
}
