"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { REASON_MAX } from "@/modules/econtract/client";
import { useTask } from "../../../client-task";
import { contractApi } from "../../api";
import { MAIL_RESULTS, type MailResult } from "../../mail-results";

export function ResendMail({
  id,
  party,
  label,
}: {
  id: string;
  party: "company" | "employee";
  label: string;
}) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [news, setNews] = useState("");
  return (
    <div>
      <button
        type="button"
        className="secondary"
        disabled={busy}
        onClick={() => {
          setNews("");
          void run(async () => {
            const { mail, mails } = await contractApi<{
              mail?: MailResult | null;
              mails?: { sent: number; failed: number };
            }>("resend-batch", { id, party });
            router.refresh();
            if (mails) {
              if (mails.failed)
                throw new Error(`${mails.failed}명에게 보내지 못했습니다. 1분 뒤 다시 보내세요.`);
              if (!mails.sent)
                throw new Error("지금 보낼 사람이 없습니다. 방금 시도했으면 1분 뒤 다시 보내세요.");
              setNews(`${mails.sent}명에게 다시 보냈습니다(시험용).`);
              return;
            }
            if (!mail) throw new Error("지금 메일을 받을 사람이 없습니다.");
            if (mail === "failed")
              throw new Error("메일을 보내지 못했습니다. 1분 뒤 다시 보내세요.");
            setNews(`다시 보냈습니다: ${MAIL_RESULTS[mail]}`);
          });
        }}
      >
        {label}
      </button>
      <p role="status">{news}</p>
      {notice}
    </div>
  );
}

// 파일을 잘못 올렸을 때 하나씩 취소하지 않도록 한 번에 끝낸다(B9).
export function RecallBatch({
  id,
  count,
  solo = false,
}: {
  id: string;
  count: number;
  solo?: boolean;
}) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [done, setDone] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <details className="workspace-help">
      <summary>아직 끝나지 않은 요청 {count}건 모두 취소</summary>
      <p>
        {solo
          ? "이미 완료된 문서와 따로 진행하는 문서는 그대로 둡니다. 한 명만 취소하려면 표에서 그 문서를 여세요."
          : "이미 받은 회사 서명도 쓸 수 없게 됩니다. 두 사람이 모두 서명한 계약과 따로 진행하는 계약은 그대로 둡니다. 한 명만 취소하려면 표에서 그 계약을 여세요."}
      </p>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await contractApi("recall-batch", { id, reason });
            setDone(true);
            router.refresh();
          });
        }}
      >
        <div className="field">
          <label htmlFor="recall-reason">취소 사유 (필수, {REASON_MAX}자까지)</label>
          <textarea
            id="recall-reason"
            value={reason}
            maxLength={REASON_MAX}
            rows={3}
            required
            onChange={(event) => setReason(event.target.value)}
          />
          <p className="hint">HR 담당자만 봅니다.</p>
        </div>
        <button type="submit" className="danger" disabled={busy || done || !reason.trim()}>
          {count}건 모두 취소
        </button>
      </form>
      {notice}
    </details>
  );
}
