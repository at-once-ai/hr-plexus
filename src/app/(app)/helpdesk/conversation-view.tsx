"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import type { ConversationResult } from "@/modules/helpdesk/client";
import { BusyButton } from "../../ui-feedback";
import {
  asked,
  choose,
  creditsOf,
  type Entry,
  type Item,
  nextQuestion,
  openChoice,
  QUESTION_LIMIT,
  reasksBefore,
  type Sent,
  unanswered,
  unsettled,
} from "./conversation-model";
import { CreateInquiry } from "./inquiry-form";
import { SourceReference } from "./reference";
import { ApiFailure, api, statusName, useTask } from "./task";

type Source = Extract<Item, { kind: "clarify" | "evidence" | "list" }>["sources"][number];

export function ConversationView({
  enabled,
  pending,
  setPending,
}: {
  enabled: boolean;
  pending: boolean;
  setPending: (value: boolean) => void;
}) {
  const task = useTask();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [question, setQuestion] = useState("");
  // 결과를 받지 못한 요청. 상태를 확인하기 전에는 새 질문을 보내지 않는다.
  const [lost, setLost] = useState<Sent | null>(null);

  const [inquiry, setInquiry] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const latest = useRef<HTMLLIElement>(null);
  const count = asked(entries);
  const left = QUESTION_LIMIT - count;
  // 되묻기에 답하는 중이면 질문 횟수를 다 썼어도 답할 수 있다.
  const replying = reasksBefore(entries) > 0;
  const writable = left > 0 || replying;
  const locked = task.busy || pending || lost !== null;

  const answered = entries.at(-1)?.result ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 문의 창을 닫을 때 다시 옮기지 않는다.
  useEffect(() => {
    // 보낸 단추는 처리 중에 꺼져 초점을 잃는다. 답을 받으면 그 답으로 옮긴다.
    if (answered && inquiry === null) latest.current?.focus();
  }, [answered]);
  // 위의 이동보다 나중에 실행해, 거부된 질문은 지난 답이 아니라 입력칸으로 돌아가게 한다.
  // 입력칸이 없거나 꺼져 있을 때 옮기면 초점을 잃는다. 다시 쓸 수 있게 된 뒤 옮긴다.
  const toInput = useRef(false);
  useEffect(() => {
    if (!toInput.current || locked || !input.current) return;
    toInput.current = false;
    input.current.focus();
  });

  const settle = (sent: Sent, result: ConversationResult) => {
    setEntries((list) => list.map((e) => (e.sent === sent ? { ...e, result } : e)));
    setLost(unsettled(result) ? sent : null);
    setAnnounce(summary(result));
  };
  function send(sent: Sent, chosen: Entry["chosen"]) {
    if (locked) return;
    setAnnounce("");
    setEntries((list) => [...list, { sent, chosen, result: null }]);
    void task.run(async () => {
      try {
        const result = await api<ConversationResult>("converse", sent);
        settle(sent, result);
        if (!chosen && result.kind !== "status") setQuestion("");
      } catch (error) {
        // 거부된 요청은 처리되지 않았으므로 목록에서 빼고 쓰던 질문을 남긴다.
        if (error instanceof ApiFailure && error.status < 500) {
          setEntries((list) => list.filter((e) => e.sent !== sent));
          toInput.current = true;
        } else setLost(sent);
        throw error;
      }
    });
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (writable && question.trim()) send(nextQuestion(entries, question), null);
  };
  const restart = () => {
    setEntries([]);
    setQuestion("");
    setLost(null);
    setInquiry(null);
    setAnnounce("");
    toInput.current = true;
  };

  return (
    <section className="hd-question-layout">
      <div className="panel hd-question">
        <p className="workspace-kicker">규정 기반 안내</p>
        <div className="page-head">
          <h2>규정에 질문</h2>
          {entries.length > 0 && (
            <button
              type="button"
              className="btn secondary small"
              disabled={task.busy || pending}
              onClick={restart}
            >
              새 대화
            </button>
          )}
        </div>
        <p className="muted">
          앞 질문과 이어서 물을 수 있습니다. 대화는 이 화면에만 있으며 새로고침하거나 다른 메뉴로
          가면 사라집니다. 답변을 받은 질문만 시험용 1크레딧을 씁니다.
        </p>
        <ol className="chat-log" aria-label="대화 내용">
          {entries.map((entry, i) => (
            <li
              key={entry.sent.requestId}
              ref={i === entries.length - 1 ? latest : undefined}
              tabIndex={-1}
            >
              <div className="chat-question">
                <strong>{entry.chosen ? "고른 내용" : "내 질문"}</strong>
                <p className="helpdesk-text">{entry.chosen?.label ?? entry.sent.question}</p>
              </div>
              {entry.result ? (
                <EntryResult
                  entry={entry}
                  open={unanswered(entries, entry) !== ""}
                  choice={(items, index, source) => {
                    const sent = choose(entry, items, index, source.clauseId);
                    if (!sent) return null;
                    const label = `${source.title} › ${source.name}`;
                    const { requestId } = entry.sent;
                    return () => send(sent, { label, requestId, index });
                  }}
                  selectable={(index) => !locked && enabled && openChoice(entries, entry, index)}
                  ask={
                    pending || task.busy || inquiry !== null
                      ? null
                      : () => setInquiry(unanswered(entries, entry))
                  }
                />
              ) : (
                <p className="muted">
                  {lost?.requestId === entry.sent.requestId
                    ? "답변을 받지 못했습니다."
                    : "답변을 확인하고 있습니다."}
                </p>
              )}
            </li>
          ))}
        </ol>
        <p className="visually-hidden" role="status">
          {announce}
        </p>
        {task.notice}
        {lost && (
          <div className="alert warning">
            <p>
              처리 결과가 확인되지 않았습니다. 자동으로 다시 보내지 않습니다. 같은 요청의 상태를
              확인하세요. 계속 정해지지 않으면 새 대화를 시작하거나 잠시 뒤 다시 확인하세요.
            </p>
            <div className="actions">
              <button
                type="button"
                className="btn secondary"
                disabled={task.busy}
                onClick={() =>
                  task.run(async () => {
                    const { state, credits } = await api<{ state: string; credits: number | null }>(
                      "converse-status",
                      lost,
                    );
                    settle(lost, {
                      kind: "status",
                      mock: true,
                      state,
                      credits,
                      responseRecoverable: false,
                    });
                  })
                }
              >
                같은 요청의 처리 상태 확인
              </button>
            </div>
          </div>
        )}
        {inquiry !== null && (
          <CreateInquiry
            question={inquiry}
            enabled={enabled}
            cancel={() => {
              setInquiry(null);
              if (input.current) toInput.current = true;
              else latest.current?.focus();
            }}
            setPending={setPending}
          />
        )}
        {writable ? (
          <form method="post" onSubmit={submit} className="hd-composer">
            <label>
              {replying ? "되묻기에 답하기" : entries.length ? "이어서 질문" : "질문"}
              <textarea
                ref={input}
                name="question"
                autoComplete="off"
                required
                maxLength={2000}
                value={question}
                disabled={locked}
                onChange={(e) => setQuestion(e.target.value)}
                aria-describedby="question-note question-count"
              />
            </label>
            <p id="question-note" className="muted">
              2000자 이내, 한 번에 3가지까지. 개인정보·급여·개별 휴가 정보·법적 판단을 요청하지
              마세요.
            </p>
            <p id="question-count" className="input-count">
              {question.length} / 2000자 · {left}번 더 질문할 수 있음
              {entries.length > 0 && ` · 사용 ${creditsOf(entries)} 테스트 크레딧`}
              {replying && " · 되묻기에 대한 답은 횟수에 넣지 않습니다"}
            </p>
            <BusyButton
              type="submit"
              className="btn"
              busy={task.busy}
              busyLabel="처리 중…"
              disabled={!enabled || locked || !question.trim()}
            >
              시험 질문 보내기
            </BusyButton>
          </form>
        ) : (
          <div className="alert">
            <p>
              한 대화에는 {QUESTION_LIMIT}번까지 질문할 수 있습니다. 사용 {creditsOf(entries)}{" "}
              테스트 크레딧. 계속하려면 새 대화를 시작하세요.
            </p>
            <button
              type="button"
              className="btn"
              disabled={task.busy || pending || lost !== null}
              onClick={restart}
            >
              새 대화 시작
            </button>
          </div>
        )}
      </div>
      <aside className="panel hd-question-guide" aria-label="질문 이용 안내">
        <h3>이렇게 이용하세요</h3>
        <ol>
          <li>
            <strong>주제를 함께 적기</strong>
            <p>
              &lsquo;신청은요?&rsquo;보다 &lsquo;교육비 신청은 언제까지인가요?&rsquo;가 정확합니다.
              맞는 조항을 못 찾으면 두 번까지 되묻고, 그래도 없으면 조항 이름을 보여 드립니다.
            </p>
          </li>
          <li>
            <strong>원문과 적용 조건 확인</strong>
            <p>시험용 응답을 최종 인사·법률 판단으로 사용하지 마세요.</p>
          </li>
          <li>
            <strong>개인정보는 입력하지 않기</strong>
            <p>급여·개별 휴가·가족 정보는 제외하세요.</p>
          </li>
          <li>
            <strong>HR 문의는 직접 확인한 뒤에만 전달</strong>
            <p>대화 전체가 아니라 확인한 문의 내용만 접수됩니다.</p>
          </li>
        </ol>
      </aside>
    </section>
  );
}

function summary(result: ConversationResult) {
  if (result.kind === "status") return `처리 상태: ${statusName(result.state)}`;
  if (result.kind === "withheld") return `안내를 중단했습니다. ${result.message}`;
  const count = (kind: Item["kind"]) => result.items.filter((item) => item.kind === kind).length;
  return [
    ["answer", "답변"],
    ["clarify", "확인이 필요한 질문"],
    ["evidence", "원문 안내"],
    ["rephrase", "다시 적을 질문"],
    ["list", "조항 이름 목록"],
    ["withheld", "보류"],
  ]
    .map(([kind, label]) => [label, count(kind as Item["kind"])] as const)
    .filter(([, n]) => n > 0)
    .map(([label, n]) => `${label} ${n}개`)
    .join(", ");
}

function EntryResult({
  entry,
  open,
  selectable,
  choice,
  ask,
}: {
  entry: Entry;
  // 답을 얻지 못한 용건이 남아 있는지
  open: boolean;
  selectable: (index: number) => boolean;
  // 다시 고를 수 없을 만큼 앞 질문이 길면 null이다.
  choice: (items: Item[], index: number, source: Source) => (() => void) | null;
  ask: (() => void) | null;
}) {
  const { result } = entry;
  if (!result) return null;
  if (result.kind === "status")
    return (
      <p className="alert">
        {statusName(result.state)} · 사용{" "}
        {result.credits === null ? "확인 필요" : `${result.credits} 테스트 크레딧`}. 답변 내용은
        복원되지 않습니다. 필요하면 다시 질문하세요.
      </p>
    );
  const items = result.kind === "conversation" ? result.items : [];
  // 고르는 되묻기만 남았으면 풀릴 수 있으므로 HR 문의를 권하지 않는다.
  const offer =
    result.kind === "withheld"
      ? result.reason !== "personal_data" && result.reason !== "unsafe_instruction"
      : open;
  return (
    <div className="chat-answers">
      {result.kind === "withheld" && (
        <p className="alert warning">{result.message} · 사용 0 테스트 크레딧</p>
      )}
      {items.map((item, index) => (
        <article
          key={item.question}
          className={item.kind === "answer" ? "answer-guide" : "evidence-guide"}
        >
          {items.length > 1 && <h3>{item.question}</h3>}
          {item.kind === "answer" && (
            <>
              <p className="helpdesk-text chat-text">{item.answer}</p>
              <p className="muted">시험용 mock 답변입니다. 아래 근거를 함께 확인하세요.</p>
              {item.sources.map((s) => (
                <details className="source-detail" key={s.clauseId} open>
                  <summary>{s.name}</summary>
                  <SourceText source={s} text={s.quote} />
                </details>
              ))}
            </>
          )}
          {(item.kind === "withheld" || item.kind === "rephrase") && <p>{item.message}</p>}
          {(item.kind === "clarify" || item.kind === "evidence" || item.kind === "list") && (
            <>
              <p>{item.message}</p>
              <ul className="chat-options">
                {item.sources.map((s) => (
                  <li key={s.clauseId}>
                    <details>
                      <summary>
                        {s.title} › {s.name}
                      </summary>
                      <SourceText source={s} text={s.body} />
                    </details>
                    {(item.kind !== "evidence" || item.sources.length > 1) && (
                      <ChoiceButton
                        label={`${s.title} ${s.name}`}
                        pick={choice(items, index, s)}
                        disabled={!selectable(index)}
                      />
                    )}
                  </li>
                ))}
              </ul>
              <p className="muted">원문 보기는 크레딧을 쓰지 않습니다.</p>
            </>
          )}
        </article>
      ))}
      {offer && (
        <div className="actions">
          <button
            type="button"
            className="btn secondary"
            disabled={!ask}
            onClick={ask ?? undefined}
          >
            답을 얻지 못한 내용 HR에 문의
          </button>
          <p className="muted">내용을 확인하고 접수하기 전에는 HR에 전달되지 않습니다.</p>
        </div>
      )}
    </div>
  );
}

function SourceText({ source, text }: { source: Source; text: string }) {
  return (
    <>
      <p className="muted">
        {source.title} · 버전 {source.number} · 시행 {source.effectiveFrom}
      </p>
      <p className="helpdesk-text">{text}</p>
      {source.reference && <SourceReference reference={source.reference} />}
    </>
  );
}

function ChoiceButton({
  label,
  pick,
  disabled,
}: {
  label: string;
  pick: (() => void) | null;
  disabled: boolean;
}) {
  if (!pick)
    return <p className="muted">앞 질문이 길어 고를 수 없습니다. 주제를 적어 다시 질문하세요.</p>;
  return (
    <button
      type="button"
      className="btn secondary small"
      aria-label={`${label} 내용으로 답변 받기, 1 테스트 크레딧`}
      disabled={disabled}
      onClick={pick}
    >
      이 내용으로 답변 받기 · 1크레딧
    </button>
  );
}
