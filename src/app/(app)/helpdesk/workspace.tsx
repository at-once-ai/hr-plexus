"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  CreditBalance,
  InquiryDetail,
  InquiryList,
  RegulationDetail,
  RegulationList,
} from "@/modules/helpdesk/client";
import { BusyButton } from "../../ui-feedback";
import { WorkspaceDialog } from "../../workspace-ui";
import { ConversationView } from "./conversation-view";
import { PackageView } from "./packages";
import { SourceReference } from "./reference";
import { api, statusName, useInitialTask, useTask } from "./task";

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
  const [locked, setLocked] = useState(false);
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
            disabled={locked}
          >
            {label}
          </button>
        ))}
      </nav>
      {/* 다른 탭에 다녀와도 대화가 남도록 숨기기만 한다. */}
      <div hidden={view !== "ask"}>
        <ConversationView enabled={enabled} pending={locked} setPending={setLocked} />
      </div>
      {view === "regulations" &&
        (manage ? (
          <RegulationManagement setLocked={setLocked} />
        ) : (
          <RegulationView manage={false} />
        ))}
      {view === "inquiries" && <InquiryView manage={manage} enabled={enabled} />}
      {view === "credits" && admin && <CreditView />}
    </>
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
// 관리 구분은 전사 HR에게만 보인다. 일반 직원에게는 메뉴도 초안 건수도 내려 주지 않는다.
function RegulationManagement({ setLocked }: { setLocked: (value: boolean) => void }) {
  const [view, setView] = useState<"single" | "documents" | "cases">("single");
  const [editing, setEditing] = useState(false);
  const lock = (value: boolean) => {
    setEditing(value);
    setLocked(value);
  };
  return (
    <>
      <nav className="workspace-tabs" aria-label="규정 관리 구분">
        {(
          [
            ["single", "개별 규정"],
            ["documents", "규정 묶음"],
            ["cases", "정답셋"],
          ] as const
        ).map(([key, label]) => (
          <button
            type="button"
            className="workspace-tab"
            aria-current={view === key ? "page" : undefined}
            key={key}
            disabled={editing}
            onClick={() => setView(key)}
          >
            {label}
          </button>
        ))}
      </nav>
      {view === "single" ? (
        <RegulationView manage />
      ) : (
        <PackageView key={view} start={view} setLocked={lock} />
      )}
    </>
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
                    {r.kind === "law_reference" && " · 법령 참고자료"}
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
              {detail.reference && <SourceReference reference={detail.reference} />}
              {detail.clauses.map((c) => (
                <section key={c.id} className="workspace-clause">
                  <h4>{c.name}</h4>
                  <p className="helpdesk-text">{c.body}</p>
                </section>
              ))}
              {manage && detail.reference && (
                <p className="alert">
                  규정 묶음에 속한 문서입니다. 수정·게시·중단은 규정 묶음에서 하세요.
                </p>
              )}
              {manage && !detail.reference && (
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
