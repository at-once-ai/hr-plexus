"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type {
  CreditBalance,
  HelpdeskAnswerResult,
  InquiryDetail,
  InquiryList,
  RegulationDetail,
  RegulationList,
} from "@/modules/helpdesk/client";
import { BusyButton, PendingStatus } from "../../ui-feedback";
import { WorkspaceDialog } from "../../workspace-ui";

class ApiFailure extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
async function api<T>(operation: string, input: object = {}): Promise<T> {
  let response: Response;
  let data: { error?: unknown; result?: unknown };
  try {
    response = await fetch(`/api/helpdesk/${operation}`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    data = await response.json();
  } catch {
    throw new Error(
      "요청 결과를 확인하지 못했습니다. 자동 재요청하지 않습니다. 같은 요청의 처리 상태를 확인하세요.",
    );
  }
  if (!response.ok)
    throw new ApiFailure(
      typeof data.error === "string" ? data.error : "처리 상태를 확인하지 못했습니다.",
      response.status,
    );
  return data.result as T;
}
function useTask() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      return await fn();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "처리하지 못했습니다. 자동으로 다시 요청하지 않습니다.",
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return {
    busy,
    run,
    notice: (
      <>
        <PendingStatus busy={busy}>
          요청을 처리하고 있습니다. 자동으로 다시 요청하지 않습니다.
        </PendingStatus>
        {error && (
          <p className="alert error" role="alert">
            {error}
          </p>
        )}
      </>
    ),
  };
}
function useInitialTask(run: ReturnType<typeof useTask>["run"], load: () => Promise<void>) {
  useEffect(() => {
    let active = true;
    // Strict Mode의 첫 Effect 정리 후에만 조회한다. 변경 요청 취소/재시도는 하지 않는다.
    void Promise.resolve().then(() => {
      if (active) void run(load);
    });
    return () => {
      active = false;
    };
  }, [run, load]);
}
const states: Record<string, string> = {
  open: "접수",
  resolved: "처리완료",
  expired: "원문 만료",
  reserved: "예약됨",
  calling: "처리 중",
  unknown: "처리 불명",
  used: "사용 확정",
  released: "예약 해제",
  not_received: "접수 기록 없음",
  already_started: "이미 처리 시작",
};
const statusName = (value: string) => states[value] ?? "상태 확인 필요";

export function HelpdeskWorkspace({
  manage,
  admin,
  enabled,
}: {
  manage: boolean;
  admin: boolean;
  enabled: boolean;
}) {
  const [view, setView] = useState("ask");
  const [handoffPending, setHandoffPending] = useState(false);
  return (
    <>
      {!enabled && (
        <p className="alert">현재 질문 호출과 문의 접수·답변은 비활성화되어 있습니다.</p>
      )}
      <nav className="workspace-tabs" aria-label="헬프데스크 메뉴">
        {[
          ["ask", "규정에 질문"],
          ["regulations", "규정 보기·관리"],
          ["inquiries", "내 문의·문의함"],
          ...(admin ? [["credits", "크레딧 관리"]] : []),
        ].map(([key, label]) => (
          <button
            type="button"
            className="workspace-tab"
            aria-current={view === key ? "page" : undefined}
            key={key}
            onClick={() => setView(key)}
            disabled={handoffPending}
          >
            {label}
          </button>
        ))}
      </nav>
      {view === "ask" && (
        <QuestionView enabled={enabled} pending={handoffPending} setPending={setHandoffPending} />
      )}
      {view === "regulations" && <RegulationView manage={manage} />}
      {view === "inquiries" && <InquiryView manage={manage} enabled={enabled} />}
      {view === "credits" && admin && <CreditView />}
    </>
  );
}
function QuestionView({
  enabled,
  pending,
  setPending,
}: {
  enabled: boolean;
  pending: boolean;
  setPending: (value: boolean) => void;
}) {
  const task = useTask();
  const [question, setQuestion] = useState("");
  const [request, setRequest] = useState<{ requestId: string; question: string } | null>(null);
  const [result, setResult] = useState<HelpdeskAnswerResult | null>(null);
  const [state, setState] = useState<{ state: string; credits: number | null } | null>(null);
  const [handoff, setHandoff] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (task.busy || request) return;
    const input = { requestId: crypto.randomUUID(), question };
    setRequest(input);
    const value = await task.run(() => api<HelpdeskAnswerResult>("ask", input));
    if (value) setResult(value);
  }
  return (
    <section className="hd-question-layout">
      <div className="panel hd-question">
        <p className="workspace-kicker">규정 기반 안내</p>
        <h2>규정에 질문</h2>
        <p className="muted">
          일반 질문·답변은 이 화면의 메모리에만 표시합니다. 화면을 떠나면 사라집니다. 정상 근거
          답변만 시험용 1크레딧, 관련 원문 안내·보류는 0입니다. 처리 불명은 예약이 남을 수 있습니다.
        </p>
        <form method="post" onSubmit={submit} className="hd-composer">
          <label>
            질문
            <textarea
              name="question"
              required
              maxLength={2000}
              value={question}
              disabled={task.busy || request !== null}
              onChange={(e) => setQuestion(e.target.value)}
              aria-describedby="question-note question-count"
            />
          </label>
          <p id="question-note" className="muted">
            2000자 이내. 개인정보·급여·개별 휴가 정보·법적 판단을 요청하지 마세요.
          </p>
          <p id="question-count" className="input-count">
            {question.length} / 2000자
          </p>
          <BusyButton
            type="submit"
            className="btn"
            busy={task.busy}
            busyLabel="처리 중…"
            disabled={!enabled || request !== null}
          >
            시험 질문 보내기
          </BusyButton>
        </form>
        {task.notice}
        {request && (
          <div className="actions">
            <button
              type="button"
              className="btn secondary"
              disabled={task.busy || pending}
              onClick={() => {
                setRequest(null);
                setResult(null);
                setState(null);
                setQuestion("");
                setHandoff(false);
              }}
            >
              새 질문 작성
            </button>
            <button
              type="button"
              className="btn secondary"
              disabled={task.busy}
              onClick={() => task.run(async () => setState(await api("request-status", request)))}
            >
              같은 요청의 처리 상태 확인
            </button>
          </div>
        )}
        {state && (
          <p role="status">
            {statusName(state.state)} · 확정 사용{" "}
            {state.credits === null ? "확인 필요" : `${state.credits} 테스트 크레딧`}. 원문 답변은
            복원되지 않습니다.
          </p>
        )}
        {result?.kind === "status" && (
          <p role="status">
            {statusName(result.state)} · 차감 {result.credits === null ? "미확정" : result.credits}.
            자동 재호출하지 않습니다. 같은 요청의 처리 상태를 확인하세요.
          </p>
        )}
        {result?.kind === "answer" && (
          <article className="answer-guide" aria-labelledby="answer-heading">
            <div className="page-head">
              <h3 id="answer-heading">시험용 mock 답변</h3>
              <span className="badge">1 테스트 크레딧</span>
            </div>
            <p className="muted">
              실제 AI가 생성한 답변이 아닙니다. 아래 원문 근거를 함께 확인하세요.
            </p>
            <p className="helpdesk-text">{result.answer}</p>
            <p>확정 사용: 1 테스트 크레딧</p>
            <h3>원문 근거</h3>
            {result.sources.map((s, index) => (
              <details className="source-detail" key={s.clauseId} open={index === 0}>
                <summary>{s.name}</summary>
                <p className="muted">
                  {s.title} · 버전 {s.number} · 시행 {s.effectiveFrom}
                </p>
                <p className="helpdesk-text">{s.quote}</p>
              </details>
            ))}
          </article>
        )}
        {result?.kind === "evidence" && (
          <article className="evidence-guide" aria-labelledby="evidence-heading">
            <div className="page-head">
              <h3 id="evidence-heading">관련 조항 안내</h3>
              <span className="badge">0 테스트 크레딧</span>
            </div>
            <p>AI 답변이나 법률 판단이 아닙니다. 관련도순 최대 5개 원문을 직접 확인하세요.</p>
            <ol className="evidence-list">
              {result.sources.map((s, index) => (
                <li key={s.clauseId}>
                  <details open={index === 0}>
                    <summary>{s.name}</summary>
                    <p className="muted">
                      {s.title} · 버전 {s.number} · 시행 {s.effectiveFrom}
                    </p>
                    <p className="helpdesk-text">{s.body}</p>
                  </details>
                </li>
              ))}
            </ol>
          </article>
        )}
        {(result?.kind === "withheld" || result?.kind === "evidence") && (
          <div>
            {result.kind === "withheld" && <h3>답변 보류 · 원문 답변 없음</h3>}
            <p className="alert" role="status">
              {result.message} · 사용 0 테스트 크레딧
            </p>
            <p className="muted">
              내용 확인 후 직접 접수하기 전에는 HR에 문의가 전달되지 않습니다.
            </p>
            {!handoff ? (
              <button type="button" className="btn secondary" onClick={() => setHandoff(true)}>
                HR 문의 내용 확인
              </button>
            ) : (
              <CreateInquiry
                question={question}
                enabled={enabled}
                cancel={() => setHandoff(false)}
                setPending={setPending}
              />
            )}
          </div>
        )}
      </div>
      <aside className="panel hd-question-guide" aria-label="질문 이용 안내">
        <h3>이렇게 이용하세요</h3>
        <ol>
          <li>
            <strong>원문과 출처를 함께 확인</strong>
            <p>시험용 응답을 최종 인사·법률 판단으로 사용하지 마세요.</p>
          </li>
          <li>
            <strong>개인정보는 입력하지 않기</strong>
            <p>급여·개별 휴가·가족 정보는 제외하세요.</p>
          </li>
          <li>
            <strong>전달 전 문의 내용 확인</strong>
            <p>직접 확인하고 접수하기 전에는 HR에게 전달되지 않습니다.</p>
          </li>
        </ol>
      </aside>
    </section>
  );
}
function CreateInquiry({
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
  const [id] = useState(() => crypto.randomUUID());
  return (
    <section className="panel">
      <h3>전달 내용 확인</h3>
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
              if (error instanceof ApiFailure && error.status >= 400 && error.status < 500) {
                setAttempted(false);
                setPending(false);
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
      {sent ? (
        <p role="status">문의가 접수되었습니다. 내 문의에서 확인하세요.</p>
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
function InquiryView({ manage, enabled }: { manage: boolean; enabled: boolean }) {
  const task = useTask();
  const [inbox, setInbox] = useState(false);
  const [list, setList] = useState<InquiryList | null>(null);
  const [detail, setDetail] = useState<InquiryDetail | null>(null);
  const [answer, setAnswer] = useState("");
  const load = useCallback(
    async (page = 1, all = false) => setList(await api("inquiries", { page, inbox: all })),
    [],
  );
  useInitialTask(task.run, load);
  return (
    <section className="hd-workspace" aria-label={inbox ? "전사 HR 문의함" : "내 문의"}>
      <header className="workspace-section-head">
        <div>
          <h2>{inbox ? "전사 HR 문의함" : "내 문의"}</h2>
          <p className="muted">
            자동으로 접수하거나 이메일을 보내지 않습니다. 만료된 원문은 열람할 수 없습니다.
          </p>
        </div>
        {manage && (
          <label className="check">
            <input
              type="checkbox"
              checked={inbox}
              disabled={task.busy}
              onChange={(e) => {
                const all = e.target.checked;
                setInbox(all);
                setDetail(null);
                void task.run(() => load(1, all));
              }}
            />
            전사 HR 문의함 보기
          </label>
        )}
      </header>
      {task.notice}
      <button
        type="button"
        className="btn secondary"
        disabled={task.busy}
        onClick={() => task.run(() => load(list?.page ?? 1, inbox))}
      >
        목록 새로고침
      </button>
      <div className="workspace-master-detail">
        <aside className="workspace-master" aria-label="문의 목록">
          <header className="workspace-master-head">
            <strong>문의 목록</strong>
            <span>접수일 · 상태</span>
          </header>
          {list?.items.length === 0 && (
            <p className="workspace-empty">조회 가능한 문의가 없습니다.</p>
          )}
          <ul className="workspace-items">
            {list?.items.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  className="workspace-list-item"
                  aria-pressed={detail?.id === i.id}
                  disabled={task.busy}
                  onClick={() =>
                    task.run(async () => {
                      setDetail(await api("read-inquiry", { id: i.id }));
                      setAnswer("");
                    })
                  }
                >
                  <strong>문의 {i.id.slice(0, 8)}</strong>
                  <span>
                    {i.createdAt.slice(0, 10)} · {statusName(i.status)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {list && (
            <div className="workspace-list-pager">
              <button
                type="button"
                className="btn secondary"
                disabled={task.busy || list.page <= 1}
                onClick={() => task.run(() => load(list.page - 1, inbox))}
              >
                이전
              </button>
              <span>{list.page}페이지</span>
              <button
                type="button"
                className="btn secondary"
                disabled={task.busy || !list.hasMore}
                onClick={() => task.run(() => load(list.page + 1, inbox))}
              >
                다음
              </button>
            </div>
          )}
        </aside>
        <div className="workspace-detail">
          {!detail && (
            <div className="workspace-empty">
              <h3>확인할 문의를 선택하세요.</h3>
              <p>작성자 본인과 권한 있는 전사 HR만 문의 원문을 볼 수 있습니다.</p>
            </div>
          )}
          {detail && (
            <article className="workspace-document">
              <h3>문의 내용</h3>
              <p>
                {statusName(detail.status)} · 원문 만료 {detail.expiresAt.slice(0, 10)}
              </p>
              <p className="helpdesk-text">{detail.question}</p>
              {detail.answer && (
                <>
                  <h3>HR 답변</h3>
                  <p className="helpdesk-text">{detail.answer}</p>
                </>
              )}
              {manage && detail.status === "open" && (
                <form
                  method="post"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void task.run(async () => {
                      await api("resolve-inquiry", {
                        id: detail.id,
                        expectedRevision: detail.revision,
                        answer,
                      });
                      setDetail(await api("read-inquiry", { id: detail.id }));
                      await load(list?.page ?? 1, inbox);
                    });
                  }}
                >
                  <label>
                    HR 답변
                    <textarea
                      required
                      maxLength={2000}
                      value={answer}
                      onChange={(e) => setAnswer(e.target.value)}
                    />
                  </label>
                  <button type="submit" className="btn" disabled={!enabled || task.busy}>
                    답변하고 처리완료
                  </button>
                </form>
              )}
            </article>
          )}
        </div>
      </div>
    </section>
  );
}
function RegulationView({ manage }: { manage: boolean }) {
  const task = useTask();
  const [savedDraft, setSavedDraft] = useState(false);
  const [management, setManagement] = useState(manage);
  const [list, setList] = useState<RegulationList | null>(null);
  const [detail, setDetail] = useState<RegulationDetail | null>(null);
  const [draft, setDraft] = useState<{
    documentId?: string;
    expectedRevision: number;
    title: string;
    effectiveFrom: string;
    effectiveTo: string;
    clauses: { key: string; name: string; body: string }[];
  } | null>(null);
  const load = useCallback(
    async (page = 1, all = manage) => setList(await api("regulations", { page, management: all })),
    [manage],
  );
  useInitialTask(task.run, load);
  useEffect(() => {
    // 열기 버튼이 다시 활성화된 렌더 뒤에 닫아 초점을 확실히 돌려준다.
    if (savedDraft && !task.busy) {
      setDraft(null);
      setSavedDraft(false);
    }
  }, [savedDraft, task.busy]);
  const label = (status: string) =>
    ({ draft: "초안", published: "게시", stopped: "중단" })[status] ?? status;
  return (
    <section className="hd-workspace" aria-label="규정 보기·관리">
      <header className="workspace-section-head">
        <div>
          <h2>규정 라이브러리</h2>
          <p className="muted">목록을 유지한 채 원문과 시행 정보를 확인하세요.</p>
        </div>
        {manage && (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={management}
                disabled={task.busy}
                onChange={(e) => {
                  setManagement(e.target.checked);
                  setDetail(null);
                  void task.run(() => load(1, e.target.checked));
                }}
              />
              초안·미래·중단 버전 포함
            </label>
            <button
              type="button"
              className="btn"
              disabled={task.busy}
              onClick={() =>
                setDraft({
                  expectedRevision: 0,
                  title: "",
                  effectiveFrom: "",
                  effectiveTo: "",
                  clauses: [{ key: crypto.randomUUID(), name: "", body: "" }],
                })
              }
            >
              새 규정 초안
            </button>
          </>
        )}
      </header>
      {!draft && task.notice}
      <div className="workspace-master-detail">
        <aside className="workspace-master" aria-label="규정 목록">
          <header className="workspace-master-head">
            <strong>규정 목록</strong>
            <span>제목 · 버전 · 상태</span>
          </header>
          {list?.items.length === 0 && (
            <p className="workspace-empty">조회 가능한 규정이 없습니다.</p>
          )}
          <ul className="workspace-items">
            {list?.items.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className="workspace-list-item"
                  aria-pressed={detail?.id === r.id}
                  title={r.title}
                  disabled={task.busy}
                  onClick={() =>
                    task.run(async () => setDetail(await api("read-regulation", { id: r.id })))
                  }
                >
                  <strong>{r.title}</strong>
                  <span>
                    버전 {r.number} · {label(r.status)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {list && (
            <div className="workspace-list-pager">
              <button
                type="button"
                className="btn secondary"
                disabled={task.busy || list.page <= 1}
                onClick={() => task.run(() => load(list.page - 1, management))}
              >
                이전 규정
              </button>
              <span>{list.page}페이지</span>
              <button
                type="button"
                className="btn secondary"
                disabled={task.busy || !list.hasMore}
                onClick={() => task.run(() => load(list.page + 1, management))}
              >
                다음 규정
              </button>
            </div>
          )}
        </aside>
        <div className="workspace-detail">
          {!detail && (
            <div className="workspace-empty">
              <h3>확인할 규정을 선택하세요.</h3>
              <p>제목·버전·시행일과 조항 원문을 이곳에서 확인할 수 있습니다.</p>
            </div>
          )}
          {detail && (
            <article className="workspace-document">
              <div className="workspace-document-meta">
                <span className="badge">{label(detail.status)}</span>
                <span>버전 {detail.number}</span>
              </div>
              <h3>{detail.title}</h3>
              <p className="workspace-document-date">
                버전 {detail.number} · {label(detail.status)} · 시행 {detail.effectiveFrom} ~{" "}
                {detail.effectiveTo ?? "종료일 없음"}
              </p>
              {detail.clauses.map((c) => (
                <section key={c.id} className="workspace-clause">
                  <h4>{c.name}</h4>
                  <p className="helpdesk-text">{c.body}</p>
                </section>
              ))}
              {manage && (
                <div className="actions">
                  {detail.status !== "stopped" && (
                    <button
                      type="button"
                      className="btn"
                      disabled={task.busy}
                      onClick={() =>
                        task.run(async () => {
                          await api(detail.status === "draft" ? "publish" : "stop", {
                            id: detail.id,
                            expectedRevision: detail.revision,
                          });
                          setDetail(await api("read-regulation", { id: detail.id }));
                          await load(list?.page ?? 1, management);
                        })
                      }
                    >
                      {detail.status === "draft" ? "확인한 초안 게시" : "규정 게시 중단"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={task.busy}
                    onClick={() =>
                      setDraft({
                        documentId: detail.documentId,
                        expectedRevision: detail.revision,
                        title: detail.title,
                        effectiveFrom: "",
                        effectiveTo: "",
                        clauses: detail.clauses.map(({ name, body }) => ({
                          key: crypto.randomUUID(),
                          name,
                          body,
                        })),
                      })
                    }
                  >
                    새 버전 초안 작성
                  </button>
                </div>
              )}
            </article>
          )}
        </div>
      </div>
      {draft && (
        <WorkspaceDialog title="규정 초안 작성" busy={task.busy} close={() => setDraft(null)}>
          <form
            method="post"
            className="workspace-editor"
            onSubmit={(e) => {
              e.preventDefault();
              void task.run(async () => {
                await api("draft", {
                  ...draft,
                  clauses: draft.clauses.map(({ name, body }) => ({ name, body })),
                  effectiveTo: draft.effectiveTo || null,
                });
                setSavedDraft(true);
                setDetail(null);
                await load(1, management);
              });
            }}
          >
            <p>
              게시 버전은 덮어쓰지 않습니다. 수정은 새 버전으로 저장하세요. 같은 규정의 게시 기간은
              겹칠 수 없습니다.
            </p>
            <fieldset disabled={task.busy}>
              <label>
                규정 제목
                <input
                  required
                  maxLength={100}
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </label>
              <label>
                시행일
                <input
                  type="date"
                  required
                  value={draft.effectiveFrom}
                  onChange={(e) => setDraft({ ...draft, effectiveFrom: e.target.value })}
                />
              </label>
              <label>
                종료일 (선택)
                <input
                  type="date"
                  value={draft.effectiveTo}
                  onChange={(e) => setDraft({ ...draft, effectiveTo: e.target.value })}
                />
              </label>
              {draft.clauses.map((c, i) => (
                <fieldset key={c.key}>
                  <legend>조항 {i + 1}</legend>
                  <label>
                    조항 이름
                    <input
                      required
                      maxLength={100}
                      value={c.name}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          clauses: draft.clauses.map((v, n) =>
                            n === i ? { ...v, name: e.target.value } : v,
                          ),
                        })
                      }
                    />
                  </label>
                  <label>
                    조항 본문
                    <textarea
                      required
                      maxLength={2000}
                      value={c.body}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          clauses: draft.clauses.map((v, n) =>
                            n === i ? { ...v, body: e.target.value } : v,
                          ),
                        })
                      }
                    />
                  </label>
                  {draft.clauses.length > 1 && (
                    <button
                      type="button"
                      className="btn secondary"
                      onClick={() =>
                        setDraft({ ...draft, clauses: draft.clauses.filter((_, n) => i !== n) })
                      }
                    >
                      이 조항 제거
                    </button>
                  )}
                </fieldset>
              ))}
              <div className="actions">
                <button
                  type="button"
                  className="btn secondary"
                  disabled={draft.clauses.length >= 100}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      clauses: [...draft.clauses, { key: crypto.randomUUID(), name: "", body: "" }],
                    })
                  }
                >
                  조항 추가
                </button>
                <button type="submit" className="btn">
                  초안 저장
                </button>
                <button type="button" className="btn secondary" onClick={() => setDraft(null)}>
                  초안 작성 취소
                </button>
              </div>
            </fieldset>
          </form>
          {task.notice}
        </WorkspaceDialog>
      )}
    </section>
  );
}
function CreditView() {
  const task = useTask();
  const [balance, setBalance] = useState<CreditBalance | null>(null);
  const [limit, setLimit] = useState(1000);
  const load = useCallback(async () => {
    const b = await api<CreditBalance>("credits");
    setBalance(b);
    setLimit(b.limit);
  }, []);
  useInitialTask(task.run, load);
  return (
    <section className="hd-workspace">
      <header className="workspace-section-head">
        <div>
          <h2>크레딧 관리</h2>
          <p className="muted">
            시험용 크레딧이며 금전 결제·공급자 예산이 아닙니다. 증액은 계약 근거에 따른 운영사 수기
            승인만 가능합니다.
          </p>
        </div>
        {balance && <span className="badge">{balance.month.slice(0, 7)} 기준</span>}
      </header>
      {task.notice}
      {balance && (
        <>
          {balance.notifications.map((n) => (
            <p className="alert" role="status" key={n}>
              이달 크레딧 {n}% 사용 알림
            </p>
          ))}
          <div className="hd-credit-layout">
            <section className="panel hd-credit-overview" aria-label="이달 크레딧 현황">
              <h3>이달 테스트 크레딧</h3>
              <dl className="hd-credit-summary">
                <div>
                  <dt>잔량 (예약 반영)</dt>
                  <dd>
                    {balance.available.toLocaleString("ko-KR")}
                    <small>크레딧</small>
                  </dd>
                </div>
                <div>
                  <dt>확정 사용</dt>
                  <dd>
                    {balance.used.toLocaleString("ko-KR")}
                    <small>크레딧</small>
                  </dd>
                </div>
                <div>
                  <dt>처리 중 예약</dt>
                  <dd>
                    {balance.reserved.toLocaleString("ko-KR")}
                    <small>크레딧</small>
                  </dd>
                </div>
              </dl>
              <dl className="hd-credit-allocation">
                <div>
                  <dt>월 기본 상한</dt>
                  <dd>{balance.limit.toLocaleString("ko-KR")}</dd>
                </div>
                <div>
                  <dt>승인 추가량</dt>
                  <dd>{balance.extra.toLocaleString("ko-KR")}</dd>
                </div>
              </dl>
            </section>
            <aside className="panel hd-credit-settings">
              <h3>월 기본 상한 설정</h3>
              <p className="muted">현재 기본량 이내에서 사용 상한을 낮출 수 있습니다.</p>
              <form
                method="post"
                onSubmit={(e) => {
                  e.preventDefault();
                  void task.run(async () => {
                    await api("limit", { limit, expectedRevision: balance.revision });
                    await load();
                  });
                }}
              >
                <label>
                  월 기본 상한 (0~1000)
                  <input
                    type="number"
                    min={0}
                    max={1000}
                    step={1}
                    required
                    value={limit}
                    onChange={(e) => setLimit(Number(e.target.value))}
                  />
                </label>
                <BusyButton type="submit" className="btn" busy={task.busy} busyLabel="저장 중…">
                  상한 저장
                </BusyButton>
              </form>
            </aside>
          </div>
          <details className="workspace-help">
            <summary>크레딧 계산·사용 기준</summary>
            <p>
              사용 가능 잔량에는 처리 중인 요청의 예약량이 반영됩니다. 원문 안내·답변 보류는 0
              테스트 크레딧이며, 정상 근거 답변은 1 테스트 크레딧입니다. 실제 공급자 비용이나 금전
              결제와는 별개입니다.
            </p>
          </details>
        </>
      )}
      <button
        type="button"
        className="btn secondary"
        disabled={task.busy}
        onClick={() => task.run(load)}
      >
        사용량 새로고침
      </button>
    </section>
  );
}
