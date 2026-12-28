"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  type ConsentWithdrawalResolution,
  WITHDRAWAL_REASON_MAX,
} from "@/modules/econtract/client";
import { useTask } from "../../client-task";
import { contractApi } from "../api";

// HR의 동의 철회 처리(C9). 처리 시 타 모듈에 consent_withdrawn 이벤트를 알린다.
export function WithdrawalResolveForm({ id }: { id: string }) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [done, setDone] = useState(false);
  const [resolution, setResolution] = useState<ConsentWithdrawalResolution | null>(null);
  const [legalReason, setLegalReason] = useState("");
  const [hrNote, setHrNote] = useState("");

  const ready =
    resolution === "stopped_deleted" ||
    (resolution === "retained_legal" && legalReason.trim().length > 0);

  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!resolution) return;
        void run(async () => {
          await contractApi("consent-withdraw-resolve", {
            id,
            resolution,
            legalReason: resolution === "retained_legal" ? legalReason : null,
            hrNote: hrNote.trim() ? hrNote : null,
          });
          setDone(true);
          router.refresh();
        });
      }}
    >
      <fieldset>
        <legend>철회 처리 방식 (필수)</legend>
        <label className="contract-person">
          <input
            type="radio"
            name="resolution"
            value="stopped_deleted"
            checked={resolution === "stopped_deleted"}
            required
            onChange={() => setResolution("stopped_deleted")}
          />
          수집을 멈추고 파기함
        </label>
        <label className="contract-person">
          <input
            type="radio"
            name="resolution"
            value="retained_legal"
            checked={resolution === "retained_legal"}
            required
            onChange={() => setResolution("retained_legal")}
          />
          법에 정한 이유로 계속 보관함
        </label>
      </fieldset>
      {resolution === "retained_legal" && (
        <div className="field">
          <label htmlFor="withdrawal-legal-reason">
            직원에게 알릴 법령·보관 사유 (필수, {WITHDRAWAL_REASON_MAX}자까지)
          </label>
          <textarea
            id="withdrawal-legal-reason"
            value={legalReason}
            maxLength={WITHDRAWAL_REASON_MAX}
            rows={3}
            required
            onChange={(event) => setLegalReason(event.target.value)}
          />
          <p className="hint">
            개인정보 보호법 제37조 제4항에 따라 이 사유는 직원의 동의서 화면에 표시됩니다.
          </p>
        </div>
      )}
      <div className="field">
        <label htmlFor="withdrawal-hr-note">
          HR 내부 처리 메모 (선택, {WITHDRAWAL_REASON_MAX}자까지)
        </label>
        <textarea
          id="withdrawal-hr-note"
          value={hrNote}
          maxLength={WITHDRAWAL_REASON_MAX}
          rows={2}
          onChange={(event) => setHrNote(event.target.value)}
        />
        <p className="hint">직원에게는 보이지 않고 HR 담당자만 봅니다.</p>
      </div>
      <label className="consent">
        <input type="checkbox" required />
        처리 내용을 확인했습니다. 확정 후에는 되돌릴 수 없으며 다른 모듈에 동의 철회 이벤트가
        전달됩니다.
      </label>
      <button type="submit" disabled={busy || done || !ready}>
        철회 처리 완료
      </button>
      {notice}
    </form>
  );
}
