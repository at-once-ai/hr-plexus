"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { counterpart, REASON_MAX, REQUEST_DAYS } from "@/modules/econtract/client";
import { useTask } from "../../client-task";
import { contractApi } from "../api";

// 마감일 = 오늘 + N일. 서버의 app_today() + N과 같은 계산이며 화면 안내에만 쓴다.
function dueDate(today: string, days: number) {
  if (!Number.isInteger(days) || days < REQUEST_DAYS.min || days > REQUEST_DAYS.max) return null;
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// 양쪽이 서명하기 전까지 HR이 사유를 적고 요청을 취소한다.
export function RecallAction({ id, revision }: { id: string; revision: number }) {
  const router = useRouter();
  const { busy, run, notice } = useTask();
  const [done, setDone] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <details className="workspace-help">
      <summary>서명 요청 취소</summary>
      <p>
        이 요청이 끝나고 이미 받은 서명도 쓸 수 없게 됩니다. 기록은 남으며, 내용을 고쳐 다시 요청할
        수 있습니다.
      </p>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await contractApi("recall", { id, expectedRevision: revision, reason });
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
          <p className="hint">계약을 관리하는 사람만 봅니다.</p>
        </div>
        <button type="submit" className="danger" disabled={busy || done || !reason.trim()}>
          요청 취소
        </button>
      </form>
      {notice}
    </details>
  );
}

export function DraftActions({
  base,
  id,
  revision,
  draft,
  editable,
  ready,
  employee,
  signer,
  today,
  dropped,
  external,
  solo = false,
}: {
  // 구역별 화면 주소
  base: string;
  id: string;
  revision: number;
  // 끝난 요청이면 고쳐서 새 판을 만드는 것만 할 수 있다.
  draft: boolean;
  editable: boolean;
  ready: boolean;
  employee: string;
  signer: string;
  today: string;
  // 필수 조항에서 빼거나 이름을 바꾼 칸. 빠진 항목 점검에 나오지 않아 따로 확인받는다.
  dropped: string[];
  external: boolean;
  // 회사 서명자 없이 직원만 단독 서명하는 서식인지(C2)
  solo?: boolean;
}) {
  const router = useRouter();
  const { busy: running, run, notice } = useTask();
  // 처리한 뒤 새 상태가 그려질 때까지 단추를 다시 켜지 않는다.
  const [done, setDone] = useState(false);
  const busy = running || done;
  const [days, setDays] = useState(String(REQUEST_DAYS.default));
  const due = dueDate(today, Number(days));
  const act = (operation: string, input: object) =>
    run(async () => {
      await contractApi(operation, { id, expectedRevision: revision, ...input });
      setDone(true);
      router.refresh();
    });
  return (
    <>
      {editable && (
        <p>
          <a className="btn secondary" href={`${base}/${id}/edit`}>
            {draft ? "내용 고치기" : "고쳐서 다시 요청하기"}
          </a>
        </p>
      )}
      {ready && (
        <section className="panel" aria-labelledby="request-title">
          <h3 id="request-title">서명 요청</h3>
          <p>
            {solo
              ? `${employee}(직원)이 단독으로 서명합니다. 요청하면 내용·서명자·기한이 고정됩니다.`
              : `${signer}(회사) → ${employee}(${counterpart(external)}) 순서로 서명합니다. 요청하면 내용·서명자·기한이 고정됩니다.`}
          </p>
          <p className="muted">
            완료 전까지는 사유를 적고 취소할 수 있습니다. 안내 메일은 시험용이라 실제로 발송되지
            않으니 {solo ? "직원에게" : "회사 서명자에게"} 직접 알려 주세요.
          </p>
          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              void act("request", { days: Number(days) });
            }}
          >
            <label className="field">
              서명 기한(일)
              <input
                type="number"
                min={REQUEST_DAYS.min}
                max={REQUEST_DAYS.max}
                step={1}
                required
                value={days}
                onChange={(event) => setDays(event.target.value)}
                aria-describedby="days-note"
              />
            </label>
            <p className="hint" id="days-note">
              {REQUEST_DAYS.min}~{REQUEST_DAYS.max}일. 내일부터 셉니다.{" "}
              {due && `오늘 요청하면 ${due} 밤 12시(24:00, 회사 시간)까지입니다.`}
            </p>
            <label className="consent">
              <input type="checkbox" required />
              {solo
                ? "문서 내용과 서명할 직원을 확인했습니다."
                : "계약 내용과 두 서명자를 확인했습니다."}
            </label>
            {dropped.length > 0 && (
              <label className="consent">
                <input type="checkbox" required />
                필수 조항에서 빼거나 이름을 바꾼 칸({dropped.join(", ")})의 내용이 본문이나 새 칸에
                있는 것을 확인했습니다.
              </label>
            )}
            <button type="submit" disabled={busy}>
              서명 요청
            </button>
          </form>
        </section>
      )}
      {draft && (
        <details className="workspace-help">
          <summary>이 초안 취소</summary>
          <p>취소하면 되돌리거나 고칠 수 없습니다. 기록은 남습니다.</p>
          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              void act("cancel", {});
            }}
          >
            <label className="consent">
              <input type="checkbox" required />이 초안을 취소합니다.
            </label>
            <button type="submit" className="danger" disabled={busy}>
              초안 취소
            </button>
          </form>
        </details>
      )}
      {notice}
    </>
  );
}
