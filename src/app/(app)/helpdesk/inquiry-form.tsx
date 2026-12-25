"use client";

import { useRef, useState } from "react";
import { ApiFailure, api, useHeadingFocus, useTask } from "./task";

// 직원이 내용을 고치고 확인한 뒤에만 HR에 접수한다.
export function CreateInquiry({
  question,
  enabled,
  cancel,
  setPending,
}: {
  question: string;
  enabled: boolean;
  cancel: () => void;
  setPending: (value: boolean) => void;
}) {
  const task = useTask();
  const [text, setText] = useState(question);
  const [confirmed, setConfirmed] = useState(false);
  const [sent, setSent] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const unknown = useRef(false);
  const [blocked, setBlocked] = useState(false);
  const heading = useHeadingFocus();
  const [id] = useState(() => crypto.randomUUID());
  return (
    <section className="panel">
      <h3 ref={heading} tabIndex={-1}>
        전달 내용 확인
      </h3>
      <p>원문을 보고 해결된 내용은 지우고, HR에 물을 내용만 남겨 주세요.</p>
      <p>
        수신 범위: 같은 고객사의 전사 HR 담당자. 접수 후에는 본인과 전사 HR만 읽습니다. 합성 원문은
        생성 후 30일 만료 시험 대상이며 실제 고객 보관 정책은 미확정입니다.
      </p>
      <form
        method="post"
        onSubmit={(e) => {
          e.preventDefault();
          if (!confirmed || sent || task.busy) return;
          setAttempted(true);
          setPending(true);
          void task.run(async () => {
            try {
              await api("create-inquiry", { id, question: text, confirmed });
            } catch (error) {
              // 한 번 결과를 놓치면 접수됐을 수 있다. 뒤이은 거부로 잠금을 풀면 두 번 접수할 수 있다.
              if (!unknown.current && error instanceof ApiFailure && error.status < 500) {
                setAttempted(false);
                setPending(false);
              } else {
                if (unknown.current && error instanceof ApiFailure) setBlocked(true);
                unknown.current = true;
              }
              throw error;
            }
            setSent(true);
            setPending(false);
          });
        }}
      >
        <fieldset disabled={task.busy || sent || attempted}>
          <label htmlFor="helpdesk-inquiry-question">HR에 전달할 문의</label>
          <textarea
            id="helpdesk-inquiry-question"
            autoComplete="off"
            required
            maxLength={2000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <label className="check">
            <input
              type="checkbox"
              required
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            전달 내용·수신 범위를 확인했고 합성 데이터만 입력했습니다.
          </label>
        </fieldset>
        <button
          type="submit"
          className="btn"
          disabled={!confirmed || !enabled || task.busy || sent}
        >
          {attempted ? "같은 문의 ID로 접수 결과 확인" : "확인하고 HR에 문의"}
        </button>
      </form>
      {task.notice}
      {attempted && !sent && (
        <p className="muted">
          접수 결과가 확인될 때까지 문의 ID와 전달 내용을 유지합니다. 화면을 떠나지 말고 같은 ID로
          결과를 확인하세요.
        </p>
      )}
      {blocked && !sent && (
        <div className="alert warning">
          <p>
            이미 접수됐을 수 있습니다. 다시 작성하기 전에 &lsquo;내 문의&rsquo;에서 먼저 확인하세요.
          </p>
          <button
            type="button"
            className="btn secondary"
            disabled={task.busy}
            onClick={() => {
              setPending(false);
              cancel();
            }}
          >
            창 닫고 내 문의 확인하기
          </button>
        </div>
      )}
      {sent ? (
        <>
          <p role="status">문의가 접수되었습니다. 내 문의에서 확인하세요.</p>
          <button type="button" className="btn secondary" onClick={cancel}>
            문의 창 닫기
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn secondary"
          disabled={task.busy || attempted}
          onClick={cancel}
        >
          전달 취소
        </button>
      )}
    </section>
  );
}
