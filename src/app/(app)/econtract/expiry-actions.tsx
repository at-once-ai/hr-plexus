"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { type Area, BASE, EXPIRY_NOTE_MAX } from "@/modules/econtract/client";
import { useTask } from "../client-task";
import { contractApi } from "./api";

// 만료·갱신 처리 단추(E6): 갱신(내용 복사해 새 초안), 종료, 나중에(다시 알릴 날 지정).
export function ExpiryActions({
  id,
  area,
  upload,
  external = false,
  partiesOk,
  tomorrow,
  maxRemindOn,
  defaultRemindOn,
}: {
  id: string;
  area: Area;
  upload: boolean;
  external?: boolean;
  partiesOk: boolean;
  tomorrow: string;
  maxRemindOn: string;
  defaultRemindOn: string;
}) {
  const router = useRouter();
  const base = BASE[area];
  const { busy: running, run, notice } = useTask();
  const [done, setDone] = useState(false);
  const busy = running || done;
  const [endNote, setEndNote] = useState("");
  const [snoozeDate, setSnoozeDate] = useState(defaultRemindOn);
  const [snoozeNote, setSnoozeNote] = useState("");
  const [news, setNews] = useState("");

  return (
    <div className="form">
      <div className="workspace-actions">
        {upload ? (
          <a className="btn" href={`${BASE.business}/upload?from=${encodeURIComponent(id)}`}>
            새 PDF 올려 갱신
          </a>
        ) : (
          <button
            type="button"
            disabled={busy || !partiesOk}
            onClick={() => {
              setNews("");
              void run(async () => {
                const { id: nextId } = await contractApi<{ id: string }>("expiry-renew", { id });
                setDone(true);
                router.push(`${base}/${nextId}/edit`);
              });
            }}
          >
            갱신 초안 만들기
          </button>
        )}
      </div>
      {!upload && !partiesOk && (
        <p className="hint">
          {external
            ? "회사 서명자가 퇴사했거나 계정을 쓸 수 없어 갱신 초안을 만들 수 없습니다."
            : "직원이나 회사 서명자가 퇴사했거나 계정을 쓸 수 없어 갱신 초안을 만들 수 없습니다."}
        </p>
      )}
      <details className="workspace-help">
        <summary>종료 처리</summary>
        <form
          method="post"
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            setNews("");
            void run(async () => {
              await contractApi("expiry-end", { id, note: endNote });
              setDone(true);
              setNews("종료 처리했습니다.");
              router.refresh();
            });
          }}
        >
          <div className="field">
            <label htmlFor={`end-note-${id}`}>메모 (선택, {EXPIRY_NOTE_MAX}자까지)</label>
            <textarea
              id={`end-note-${id}`}
              rows={2}
              maxLength={EXPIRY_NOTE_MAX}
              value={endNote}
              onChange={(event) => setEndNote(event.target.value)}
            />
          </div>
          <button type="submit" className="secondary" disabled={busy}>
            종료로 기록하기
          </button>
        </form>
      </details>
      <details className="workspace-help">
        <summary>나중에 다시 알림</summary>
        <form
          method="post"
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            setNews("");
            void run(async () => {
              await contractApi("expiry-snooze", {
                id,
                remindOn: snoozeDate,
                note: snoozeNote,
              });
              setSnoozeNote("");
              setNews(`${snoozeDate}에 다시 알리도록 기록했습니다.`);
              router.refresh();
            });
          }}
        >
          <div className="field">
            <label htmlFor={`snooze-date-${id}`}>다시 알릴 날</label>
            <input
              id={`snooze-date-${id}`}
              type="date"
              min={tomorrow}
              max={maxRemindOn}
              value={snoozeDate}
              required
              onChange={(event) => setSnoozeDate(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={`snooze-note-${id}`}>메모 (선택, {EXPIRY_NOTE_MAX}자까지)</label>
            <textarea
              id={`snooze-note-${id}`}
              rows={2}
              maxLength={EXPIRY_NOTE_MAX}
              value={snoozeNote}
              onChange={(event) => setSnoozeNote(event.target.value)}
            />
          </div>
          <button type="submit" className="secondary" disabled={busy || !snoozeDate}>
            다시 알림 설정하기
          </button>
        </form>
      </details>
      {news && <p role="status">{news}</p>}
      {notice}
    </div>
  );
}
