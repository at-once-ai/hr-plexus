"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  type ConsentWithdrawalStatus,
  WITHDRAWAL_NOTE_MAX,
  WITHDRAWAL_STATUS_NAMES,
} from "@/modules/econtract/client";
import { useTask } from "../../../client-task";
import { contractApi } from "../../api";

// C8: 눈에 띄는 철회 단추를 두지 않고, 동의서 본문 맨 아래 작은 글("동의 관련 요청")로만 제공한다.
export function ConsentWithdrawalRequest({
  id,
  withdrawal,
}: {
  id: string;
  withdrawal: {
    status: ConsentWithdrawalStatus;
    requestedAt: string;
    resolvedAt: string | null;
    requestNote: string | null;
    legalReason: string | null;
  } | null;
}) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [done, setDone] = useState(false);
  const [note, setNote] = useState("");

  if (withdrawal) {
    return (
      <section className="panel" aria-labelledby="consent-withdrawal-status">
        <h3 id="consent-withdrawal-status">동의 관련 요청 처리 현황</h3>
        <p>
          <span
            className={`badge ${
              withdrawal.status === "requested"
                ? "warning"
                : withdrawal.status === "stopped_deleted"
                  ? "success"
                  : "info"
            }`}
          >
            {WITHDRAWAL_STATUS_NAMES[withdrawal.status]}
          </span>{" "}
          <span className="muted">요청 {withdrawal.requestedAt}</span>
          {withdrawal.resolvedAt && <span className="muted"> · 처리 {withdrawal.resolvedAt}</span>}
        </p>
        {withdrawal.status === "requested" && (
          <p className="hint">
            요청이 접수되었습니다. HR 담당자가 확인하고 처리하면 상태가 바뀝니다.
          </p>
        )}
        {withdrawal.status === "stopped_deleted" && (
          <p className="hint">해당 항목의 수집을 멈추고 파기 처리가 완료되었습니다.</p>
        )}
        {withdrawal.status === "retained_legal" && (
          <>
            <p className="hint">
              개인정보 보호법 제37조에 따라 법령상 의무 또는 계약 이행상 사유로 계속 보관합니다.
            </p>
            {withdrawal.legalReason && (
              <p className="helpdesk-text">
                <strong>계속 보관 사유:</strong> {withdrawal.legalReason}
              </p>
            )}
          </>
        )}
        {withdrawal.requestNote && (
          <p className="hint helpdesk-text">남긴 메모: {withdrawal.requestNote}</p>
        )}
      </section>
    );
  }

  return (
    <details className="hint">
      <summary>동의 관련 요청</summary>
      <p>
        개인정보 보호법 제38조에 따라 동의 철회를 요청할 수 있습니다. 별도 사유를 적지 않아도 되며,
        HR 담당자가 확인해 처리해야 상태가 바뀝니다.
      </p>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await contractApi("consent-withdraw-request", {
              id,
              note: note.trim() ? note : null,
            });
            setDone(true);
            router.refresh();
          });
        }}
      >
        <div className="field">
          <label htmlFor="withdrawal-note">요청 메모 (선택, {WITHDRAWAL_NOTE_MAX}자까지)</label>
          <textarea
            id="withdrawal-note"
            value={note}
            maxLength={WITHDRAWAL_NOTE_MAX}
            rows={2}
            onChange={(event) => setNote(event.target.value)}
          />
          <p className="hint">비워 두고 요청하셔도 됩니다. HR 담당자에게만 전달됩니다.</p>
        </div>
        <label className="consent">
          <input type="checkbox" required />이 동의서의 동의 철회를 요청합니다.
        </label>
        <button type="submit" className="secondary small" disabled={busy || done}>
          동의 철회 요청 보내기
        </button>
      </form>
      {notice}
    </details>
  );
}
