"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { REQUEST_DAYS } from "@/modules/econtract/client";
import { useTask } from "../../client-task";
import { contractApi } from "../api";

// 마감일 = 오늘 + N일. 서버의 app_today() + N과 같은 계산이며 화면 안내에만 쓴다.
function dueDate(today: string, days: number) {
  if (!Number.isInteger(days) || days < REQUEST_DAYS.min || days > REQUEST_DAYS.max) return null;
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function DraftActions({
  id,
  revision,
  editable,
  ready,
  employee,
  signer,
  today,
}: {
  id: string;
  revision: number;
  editable: boolean;
  ready: boolean;
  employee: string;
  signer: string;
  today: string;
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
          <a className="btn secondary" href={`/econtract/${id}/edit`}>
            내용 고치기
          </a>
        </p>
      )}
      {ready && (
        <section className="panel" aria-labelledby="request-title">
          <h3 id="request-title">서명 요청</h3>
          <p>
            {signer}(회사) → {employee}(직원) 순서로 서명합니다. 요청하면 내용·서명자·기한이
            고정됩니다.
          </p>
          <p className="muted">
            지금 버전에서는 요청한 뒤 취소하거나 서명할 수 없습니다. 메일이나 알림도 보내지
            않습니다.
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
              계약 내용과 두 서명자를 확인했습니다.
            </label>
            <button type="submit" disabled={busy}>
              서명 요청
            </button>
          </form>
        </section>
      )}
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
      {notice}
    </>
  );
}
