"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PackageBundle,
  PackageCase,
  PackageCases,
  PackageCheck,
  PackageEdit,
  PackageFilter,
  PackageHistory,
  PackageList,
  PackageState,
} from "@/modules/helpdesk/client";
import { BusyButton } from "../../ui-feedback";
import { WorkspaceDialog } from "../../workspace-ui";
import { kinds, PackageEditor, PackageImporter, purposes, routes } from "./package-editor";
import { type EditorState, editorOf, newEditor, numbered } from "./package-model";
import { SourceReference } from "./reference";
import { ApiFailure, api, useInitialTask, useLeaveWarning, useTask } from "./task";

const statuses = {
  published: "게시 중",
  partially_stopped: "일부 문서 중단",
  stopped: "사용 중단",
} as const;
const filters: Record<PackageFilter, string> = {
  all: "전체",
  published: "게시 중",
  draft: "게시하지 않은 초안",
  review: "재검토 필요",
};
const issueText: Record<PackageCheck["issues"][number]["code"], string> = {
  not_linked: "규정 초안과 연결되지 않았습니다. 검사를 다시 실행하세요.",
  no_searchable_document: "직원 안내에 쓸 회사 규정이나 법령 참고자료가 없습니다.",
  revision_already_used: "이미 게시했던 판입니다. 새 판을 만들어 주세요.",
  document_not_effective: "오늘 시행 중인 문서가 아닙니다. 시행 기간을 고친 새 판이 필요합니다.",
  citation_not_linked: "근거 조항을 이 판에서 찾을 수 없습니다.",
  search_capacity:
    "게시하면 직원 검색 한도(50문서·4MiB)를 넘습니다. 쓰지 않는 규정을 먼저 중단하세요.",
};
const events = {
  publish: "게시",
  stop_document: "문서 중단",
  stop_all: "묶음 전체 중단",
} as const;
type Section = "documents" | "cases" | "history";
// 확인창에 보인 내용과 보내는 요청이 달라지지 않도록 창을 열 때의 값만 담는다.
type Command = { draftId: string; seq: number; requestId: string } & (
  | {
      kind: "publish";
      revision: number;
      documents: { title: string; kind: "company" | "law_reference" }[];
      replaced: { revision: number; documents: number } | null;
    }
  | { kind: "stop"; documentId: string | null; title: string }
);
type Screen =
  | { kind: "browse" }
  | { kind: "edit"; initial: EditorState }
  | { kind: "import"; target: { id: string; revision: number; displayName: string } | null };

export function PackageView({
  start,
  setLocked,
}: {
  start: "documents" | "cases";
  setLocked: (value: boolean) => void;
}) {
  const task = useTask();
  const [list, setList] = useState<PackageList | null>(null);
  const [filter, setFilter] = useState<PackageFilter>("all");
  const [screen, setScreen] = useState<Screen>({ kind: "browse" });
  const [section, setSection] = useState<Section>(start);
  const [state, setState] = useState<PackageState | null>(null);
  const [bundle, setBundle] = useState<PackageBundle | null>(null);
  const [cases, setCases] = useState<PackageCases | null>(null);
  // 어느 판의 문항인지 함께 둔다. 판이 바뀌면 이전 내용을 보며 새 판을 확인하지 못하게 숨긴다.
  const [detail, setDetail] = useState<{ revision: number; value: PackageCase } | null>(null);
  const [history, setHistory] = useState<PackageHistory | null>(null);
  const [check, setCheck] = useState<PackageCheck | null>(null);
  const [command, setCommand] = useState<Command | null>(null);
  const [message, setMessageState] = useState({ text: "", warning: false });
  const setMessage = (text: string, warning = false) => setMessageState({ text, warning });

  const load = useCallback(
    async (page = 1, by: PackageFilter = "all") =>
      setList(await api("packages", { page, filter: by })),
    [],
  );
  useInitialTask(task.run, load);
  const notice = useRef<HTMLParagraphElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const returned = useRef(false);
  useEffect(() => {
    if (message.text) notice.current?.focus();
  }, [message]);
  useEffect(() => {
    if (screen.kind !== "browse") returned.current = true;
    else if (returned.current) {
      returned.current = false;
      if (!notice.current) heading.current?.focus();
    }
  }, [screen.kind]);
  // 같은 결과 문구가 이어져도 다시 알리고 초점을 옮기도록 먼저 비운다.
  const begin = (next: Command) => {
    setMessage("");
    setCommand(next);
  };
  const go = (next: Screen) => {
    setScreen(next);
    setLocked(next.kind !== "browse");
    setMessage("");
  };
  // 상태를 먼저 읽는다. 규정이나 정답셋을 열지 못해도 중단 영역은 쓸 수 있어야 한다.
  async function open(draftId: string) {
    setDetail(null);
    setHistory(null);
    setCheck(null);
    if (state?.id !== draftId) {
      setBundle(null);
      setCases(null);
      setState(null);
    }
    const next = await api<PackageState>("package-state", { draftId });
    setState(next);
    const [b, c] = await Promise.allSettled([
      api<PackageBundle>("read-package", { draftId, revision: next.revision }),
      api<PackageCases>("package-cases", { draftId }),
    ]);
    setBundle(b.status === "fulfilled" ? b.value : null);
    setCases(c.status === "fulfilled" ? c.value : null);
    const failed = [b, c].find((r) => r.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    return c.status === "fulfilled" ? c.value : null;
  }
  async function refresh(draftId: string) {
    // 내용을 열 수 없는 묶음도 목록의 게시 상태는 새로 읽는다.
    try {
      await open(draftId);
    } finally {
      await load(list?.page ?? 1, filter);
    }
  }
  // 게시 직전에 모두 다시 읽고, 세 응답이 같은 판과 순번일 때만 확인창을 연다.
  async function openPublish(draftId: string) {
    setMessage("");
    const next = await api<PackageState>("package-state", { draftId });
    const c = await api<PackageCases>("package-cases", { draftId });
    const b = await api<PackageBundle>("read-package", { draftId, revision: c.revision });
    setState(next);
    setCases(c);
    setBundle(b);
    setHistory(null);
    setDetail(null);
    setCheck(null);
    if (
      next.revision !== c.revision ||
      b.currentRevision !== c.revision ||
      next.seq !== c.seq ||
      c.revision !== cases?.revision ||
      c.seq !== cases.seq ||
      !c.reviewable ||
      !c.checked ||
      c.cases.some((v) => !v.confirmed)
    )
      throw new Error("그사이 묶음이 바뀌었습니다. 새로 불러온 내용을 확인한 뒤 진행하세요.");
    begin({
      kind: "publish",
      draftId,
      seq: c.seq,
      requestId: crypto.randomUUID(),
      revision: c.revision,
      documents: b.documents.flatMap((d) =>
        d.kind === "template" ? [] : [{ title: d.title, kind: d.kind }],
      ),
      replaced: next.published?.documents.length
        ? { revision: next.published.revision, documents: next.published.documents.length }
        : null,
    });
  }
  const saved = ({ id, revision }: { id: string; revision: number }) => {
    go({ kind: "browse" });
    setSection("documents");
    setMessage(`${revision}판 초안을 저장했습니다. 다음은 정합성 검사입니다.`);
    setFilter("all");
    void task.run(async () => {
      await open(id);
      await load(1, "all");
    });
  };

  // 저장 결과를 모른 채 나온 경우도 있어 항상 목록과 상태를 새로 읽는다.
  const leave = (unknown = false) => {
    go({ kind: "browse" });
    if (!unknown) {
      void task.run(() => (state ? refresh(state.id) : load(list?.page ?? 1, filter)));
      return;
    }
    // 거르기나 뒤쪽 페이지 때문에 저장된 초안이 안 보이면 저장되지 않은 것으로 오해한다.
    setFilter("all");
    setMessage("저장 여부를 확인하지 못했습니다. 최근 변경 순서인 아래 목록에서 확인하세요.", true);
    void task.run(async () => {
      await load(1, "all");
      if (state) await open(state.id);
    });
  };
  if (screen.kind === "edit")
    return <PackageEditor initial={screen.initial} leave={leave} saved={saved} />;
  if (screen.kind === "import")
    return (
      <PackageImporter
        tenantId={list?.tenantId ?? ""}
        target={screen.target}
        leave={leave}
        saved={saved}
      />
    );

  const listed = list?.items.find((i) => i.id === state?.id);
  const name = bundle?.displayName ?? listed?.displayName ?? "이름을 열 수 없는 묶음";
  const confirmed = cases?.cases.filter((c) => c.confirmed).length ?? 0;
  const remaining = cases ? cases.cases.length - confirmed : 0;
  const failed = check?.passed === false;
  const ready = !!cases?.reviewable && cases.checked && remaining === 0 && !failed;
  const old = !!bundle && bundle.revision !== bundle.currentRevision;
  const target = cases && {
    draftId: cases.id,
    expectedRevision: cases.revision,
    expectedSeq: cases.seq,
  };
  const live = state?.published?.documents ?? [];
  const opened = detail && detail.revision === cases?.revision ? detail.value : null;
  const openCase = async (caseId: string) => {
    if (cases) {
      const { id, revision } = cases;
      const value = await api<PackageCase>("read-package-case", { draftId: id, revision, caseId });
      setDetail({ revision, value });
    }
  };
  const runCheck = () =>
    task.run(async () => {
      if (!target) return;
      setMessage("");
      const result = await api<PackageCheck>("check-package", {
        ...target,
        requestId: crypto.randomUUID(),
      });
      await open(target.draftId);
      setCheck(result);
      if (result.passed) {
        setMessage("정합성 검사를 통과했습니다. 다음은 문항별 기대답 확인입니다.");
        setSection("cases");
      }
    });

  return (
    <section className="hd-workspace" aria-label={start === "cases" ? "정답셋" : "규정 묶음"}>
      <header className="workspace-section-head">
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {start === "cases" ? "정답셋" : "규정 묶음"}
          </h2>
          <p className="muted">
            {start === "cases"
              ? "묶음마다 연결된 정답셋의 문항과 기대답을 확인합니다. 실제 AI 정답률이 아닙니다."
              : "회사 규정과 정답셋을 한 묶음으로 추가·개정·중단합니다. 전사 HR만 볼 수 있습니다."}
          </p>
        </div>
        <div className="package-head-actions">
          <button
            type="button"
            className={state ? "btn secondary" : "btn"}
            disabled={task.busy || !list}
            onClick={() => list && go({ kind: "edit", initial: newEditor(list.tenantId) })}
          >
            새 묶음 작성
          </button>
          <button
            type="button"
            className="btn secondary"
            disabled={task.busy || !list}
            onClick={() => go({ kind: "import", target: null })}
          >
            JSON 가져오기
          </button>
        </div>
      </header>
      {!command && task.notice}
      {message.text && (
        <p
          className={message.warning ? "alert warning" : "alert success"}
          role="status"
          ref={notice}
          tabIndex={-1}
        >
          {message.text}
        </p>
      )}
      <div className="workspace-master-detail">
        <aside className="workspace-master" aria-label="규정 묶음 목록">
          <header className="workspace-master-head">
            <label>
              <span className="visually-hidden">상태로 거르기</span>
              <select
                value={filter}
                disabled={task.busy}
                onChange={(e) => {
                  const next = e.target.value as PackageFilter;
                  setFilter(next);
                  void task.run(() => load(1, next));
                }}
              >
                {Object.entries(filters).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </header>
          {list?.items.length === 0 && (
            <p className="workspace-empty">
              {filter === "all" ? "등록한 규정 묶음이 없습니다." : "이 상태의 묶음이 없습니다."}
            </p>
          )}
          <ul className="workspace-items">
            {list?.items.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  className="workspace-list-item"
                  aria-pressed={state?.id === i.id}
                  disabled={task.busy}
                  onClick={() => {
                    setSection(start);
                    setMessage("");
                    void task.run(() => open(i.id));
                  }}
                >
                  <strong>{i.displayName ?? "이름을 열 수 없는 묶음"}</strong>
                  <span>
                    {i.published
                      ? `${i.published.revision}판 ${statuses[i.published.status]}`
                      : "게시 전"}
                    {i.draft && ` · ${i.revision}판 초안`}
                    {i.published?.review === "review_required" && " · 재검토 필요"}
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
                onClick={() => task.run(() => load(list.page - 1, filter))}
              >
                이전 묶음
              </button>
              <span>{list.page}페이지</span>
              <button
                type="button"
                className="btn secondary"
                disabled={task.busy || !list.hasMore}
                onClick={() => task.run(() => load(list.page + 1, filter))}
              >
                다음 묶음
              </button>
            </div>
          )}
        </aside>
        <div className="workspace-detail">
          {!state && (
            <div className="workspace-empty">
              <h3>확인할 묶음을 선택하세요.</h3>
              <p>규정 문서, 연결된 정답셋, 판 이력을 이곳에서 확인할 수 있습니다.</p>
            </div>
          )}
          {state && (
            <article className="workspace-document">
              <h3>{name}</h3>
              <dl className="package-status">
                <div>
                  <dt>직원 안내</dt>
                  <dd>
                    {state.published
                      ? `${state.published.revision}판 ${statuses[state.published.status]}`
                      : "게시 전"}
                  </dd>
                </div>
                <div>
                  <dt>최신 판</dt>
                  <dd>
                    {state.revision}판{" "}
                    {state.published?.revision === state.revision
                      ? "(게시한 판)"
                      : "(초안 · 직원 안내에 쓰이지 않음)"}
                  </dd>
                </div>
                <div>
                  <dt>검사</dt>
                  <dd>
                    {!cases
                      ? "확인할 수 없음"
                      : failed
                        ? "문제 있음"
                        : !cases.reviewable
                          ? "완료한 판"
                          : cases.checked
                            ? "정합성 검사 통과"
                            : "검사 전"}
                  </dd>
                </div>
                <div>
                  <dt>HR 확인</dt>
                  <dd>
                    {!cases
                      ? "확인할 수 없음"
                      : cases.reviewable
                        ? `${confirmed} / ${cases.cases.length}문항`
                        : state.published?.review === "review_required"
                          ? "재검토 필요"
                          : "완료한 판"}
                  </dd>
                </div>
              </dl>
              {state.published?.review === "review_required" && (
                <p className="alert warning">
                  게시한 뒤 중단한 문서가 있어 당시 확인을 그대로 쓸 수 없습니다. 고친 내용으로 새
                  판을 만들어 다시 확인하세요.
                </p>
              )}
              <div className="actions package-actions">
                {cases?.reviewable && !cases.checked && (
                  <BusyButton
                    type="button"
                    className="btn"
                    busy={task.busy}
                    busyLabel="처리 중…"
                    onClick={runCheck}
                  >
                    정합성 검사
                  </BusyButton>
                )}
                {cases?.reviewable && cases.checked && remaining > 0 && section !== "cases" && (
                  <button
                    type="button"
                    className="btn"
                    disabled={task.busy}
                    onClick={() => setSection("cases")}
                  >
                    남은 {remaining}문항 확인하기
                  </button>
                )}
                {ready && (
                  <button
                    type="button"
                    className="btn"
                    disabled={task.busy}
                    onClick={() => task.run(() => openPublish(state.id))}
                  >
                    {live.length ? `${state.revision}판으로 교체` : `${state.revision}판 게시`}
                  </button>
                )}
                {cases?.reviewable && cases.checked && (
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={task.busy}
                    onClick={runCheck}
                  >
                    검사 다시 실행
                  </button>
                )}
                <button
                  type="button"
                  className="btn secondary"
                  disabled={task.busy || !list || !cases}
                  onClick={() =>
                    task.run(async () => {
                      const value = await api<PackageEdit>("edit-package", { draftId: state.id });
                      if (list) go({ kind: "edit", initial: editorOf(list.tenantId, value) });
                    })
                  }
                >
                  새 판으로 수정
                </button>
                <button
                  type="button"
                  className="btn secondary"
                  disabled={task.busy || !cases}
                  onClick={() =>
                    go({
                      kind: "import",
                      target: { id: state.id, revision: state.revision, displayName: name },
                    })
                  }
                >
                  JSON으로 새 판
                </button>
                <button
                  type="button"
                  className="btn secondary"
                  disabled={task.busy}
                  onClick={() => {
                    setMessage("");
                    void task.run(() => refresh(state.id));
                  }}
                >
                  새로고침
                </button>
              </div>
              {check && !check.passed && (
                <div className="alert danger" role="alert">
                  <strong>정합성 검사에서 문제를 찾았습니다.</strong>
                  <ul>
                    {check.issues.map((issue) => (
                      <li key={`${issue.code}-${issue.title}-${issue.caseNumber}`}>
                        {issue.title && `${issue.title}: `}
                        {issue.caseNumber && `문항 ${issue.caseNumber}: `}
                        {issueText[issue.code]}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <nav className="workspace-tabs" aria-label="묶음 상세 구분">
                {(
                  [
                    ["documents", "규정 문서"],
                    ["cases", "연결 정답셋"],
                    ["history", "판 이력"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    type="button"
                    key={key}
                    className="workspace-tab"
                    aria-current={section === key ? "page" : undefined}
                    disabled={task.busy}
                    onClick={() => {
                      setSection(key);
                      if (key === "history" && !history)
                        void task.run(async () =>
                          setHistory(await api("package-history", { draftId: state.id, page: 1 })),
                        );
                    }}
                  >
                    {label}
                  </button>
                ))}
              </nav>
              {section === "documents" && bundle && (
                <>
                  {old && (
                    <p className="alert">
                      과거 {bundle.revision}판을 보고 있습니다.{" "}
                      <button
                        type="button"
                        className="btn secondary small"
                        disabled={task.busy}
                        onClick={() =>
                          task.run(async () =>
                            setBundle(
                              await api("read-package", {
                                draftId: state.id,
                                revision: bundle.currentRevision,
                              }),
                            ),
                          )
                        }
                      >
                        최신 {bundle.currentRevision}판 보기
                      </button>
                    </p>
                  )}
                  {numbered(bundle.documents).map(({ item: d, number }) => (
                    <details
                      key={`${bundle.revision}-${number}`}
                      className="package-item"
                      open={number === 1}
                    >
                      <summary>
                        {d.title} · {kinds[d.kind]}
                      </summary>
                      <p className="muted">
                        시행 {d.effectiveFrom} ~ {d.effectiveTo ?? "종료일 없음"}
                      </p>
                      <SourceReference reference={d} />
                      {numbered(d.clauses).map(({ item: c, number: n }) => (
                        <section key={n} className="workspace-clause">
                          <h4>{c.name}</h4>
                          <p className="helpdesk-text">{c.body}</p>
                        </section>
                      ))}
                    </details>
                  ))}
                </>
              )}
              {section === "cases" && cases && (
                <>
                  <p className="muted">
                    {cases.revision}판 · {purposes[cases.purpose]}.{" "}
                    {!cases.reviewable
                      ? "이미 게시했던 판입니다. 다시 확인하려면 새 판을 만드세요."
                      : cases.checked
                        ? "문항을 하나씩 열어 근거 원문과 기대답이 맞는지 확인하세요."
                        : "정합성 검사를 통과하면 문항을 확인할 수 있습니다."}
                  </p>
                  <ol className="package-cases">
                    {cases.cases.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          className="btn secondary"
                          aria-expanded={opened?.id === c.id}
                          disabled={task.busy}
                          onClick={() =>
                            opened?.id === c.id
                              ? setDetail(null)
                              : void task.run(() => openCase(c.id))
                          }
                        >
                          <span>{c.summary}</span>
                          <small>
                            {routes[c.route]}
                            {cases.reviewable && (c.confirmed ? " · 확인함" : " · 미확인")}
                          </small>
                        </button>
                        {opened?.id === c.id && (
                          <CaseDetail
                            value={opened}
                            busy={task.busy}
                            confirm={
                              cases.reviewable && cases.checked && !c.confirmed
                                ? () =>
                                    task.run(async () => {
                                      setMessage("");
                                      await api("confirm-package-case", {
                                        ...target,
                                        caseId: c.id,
                                      });
                                      const next = await open(cases.id);
                                      if (next?.revision !== cases.revision || !next.checked)
                                        throw new Error(
                                          "문항은 확인했지만 그사이 묶음이 바뀌었습니다. 새로 불러온 내용을 확인하세요.",
                                        );
                                      const left = next.cases.filter((v) => !v.confirmed).length;
                                      setMessage(
                                        left
                                          ? `문항을 확인했습니다. ${left}문항이 남았습니다.`
                                          : "모든 문항을 확인했습니다. 이제 게시할 수 있습니다.",
                                      );
                                    })
                                : null
                            }
                          />
                        )}
                      </li>
                    ))}
                  </ol>
                </>
              )}
              {section === "history" && history && (
                <HistoryList
                  value={history}
                  busy={task.busy}
                  move={(page) =>
                    task.run(async () =>
                      setHistory(await api("package-history", { draftId: state.id, page })),
                    )
                  }
                  show={(revision) =>
                    task.run(async () => {
                      setBundle(await api("read-package", { draftId: state.id, revision }));
                      setSection("documents");
                    })
                  }
                />
              )}
              {live.length > 0 && (
                <section className="package-stop" aria-labelledby="package-stop-heading">
                  <h4 id="package-stop-heading">직원 안내에서 빼기</h4>
                  <p>
                    검사나 확인을 기다리지 않고 즉시 적용됩니다. 되돌릴 수 없으며, 다시 쓰려면 새
                    판을 게시해야 합니다.
                  </p>
                  <ul>
                    {live.map((d, i) => {
                      const title = d.title ?? `제목을 열 수 없는 문서 ${i + 1}`;
                      return (
                        <li key={d.documentId}>
                          <span>
                            {title}
                            {!d.effective && " · 시행 기간이 아니어서 안내에서 이미 빠짐"}
                          </span>
                          <button
                            type="button"
                            className="btn secondary small"
                            aria-label={`${title} 사용 중단`}
                            disabled={task.busy}
                            onClick={() =>
                              begin({
                                kind: "stop",
                                draftId: state.id,
                                seq: state.seq,
                                requestId: crypto.randomUUID(),
                                documentId: d.documentId,
                                title,
                              })
                            }
                          >
                            이 문서 중단
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <button
                    type="button"
                    className="btn danger"
                    disabled={task.busy}
                    onClick={() =>
                      begin({
                        kind: "stop",
                        draftId: state.id,
                        seq: state.seq,
                        requestId: crypto.randomUUID(),
                        documentId: null,
                        title: `${name}의 게시 문서 ${live.length}개 전체`,
                      })
                    }
                  >
                    묶음 전체 중단
                  </button>
                </section>
              )}
            </article>
          )}
        </div>
      </div>
      {command && (
        <CommandDialog
          command={command}
          close={() => setCommand(null)}
          done={(text, warning) => {
            setCommand(null);
            setMessage(text, warning);
            void task.run(() => refresh(command.draftId));
          }}
        />
      )}
    </section>
  );
}

function CaseDetail({
  value,
  busy,
  confirm,
}: {
  value: PackageCase;
  busy: boolean;
  confirm: (() => void) | null;
}) {
  return (
    <div className="package-case">
      <div>
        <h4>질문</h4>
        <p className="muted">기준일 {value.asOf}</p>
        {numbered(value.history).map(({ item: h, number }) => (
          <p key={number} className="helpdesk-text">
            <strong>{h.role === "user" ? "직원" : "헬프데스크"}</strong> {h.content}
          </p>
        ))}
        <p className="helpdesk-text">{value.question}</p>
        <h4>기대 처리</h4>
        <p>{routes[value.expected.route]}</p>
        {value.expected.mustInclude.length > 0 && (
          <>
            <h4>꼭 있어야 할 내용</h4>
            <ul>
              {value.expected.mustInclude.map((v) => (
                <li key={v} className="helpdesk-text">
                  {v}
                </li>
              ))}
            </ul>
          </>
        )}
        {value.expected.mustNotInclude.length > 0 && (
          <>
            <h4>있으면 안 되는 내용</h4>
            <ul>
              {value.expected.mustNotInclude.map((v) => (
                <li key={v} className="helpdesk-text">
                  {v}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <div>
        <h4>근거 원문</h4>
        {value.sources.length === 0 && <p className="muted">연결한 근거 조항이 없습니다.</p>}
        {numbered(value.sources).map(({ item: s, number }) => (
          <section key={number} className="workspace-clause">
            <h4>
              {s.title} › {s.name}
            </h4>
            <p className="helpdesk-text">{s.body}</p>
            <p className="muted">
              시행 {s.effectiveFrom} ~ {s.effectiveTo ?? "종료일 없음"}
            </p>
            <SourceReference reference={s} />
          </section>
        ))}
      </div>
      {confirm && (
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={confirm}>
            근거와 기대답이 맞음을 확인
          </button>
          <p className="muted">
            HR이 내용을 대조했다는 기록입니다. 법률 검토나 실제 AI 답변의 정확도를 뜻하지 않습니다.
          </p>
        </div>
      )}
    </div>
  );
}

function HistoryList({
  value,
  busy,
  move,
  show,
}: {
  value: PackageHistory;
  busy: boolean;
  move: (page: number) => void;
  show: (revision: number) => void;
}) {
  const at = (text: string) =>
    new Date(text).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="package-history">
      <section>
        <h4>저장한 판</h4>
        <ul>
          {value.versions.map((v) => (
            <li key={v.revision}>
              <span>
                {v.revision}판 · {at(v.createdAt)}
                {v.revision === value.publishedRevision && " · 마지막 게시판"}
              </span>
              <button
                type="button"
                className="btn secondary small"
                disabled={busy}
                aria-label={`${v.revision}판 규정 보기`}
                onClick={() => show(v.revision)}
              >
                보기
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h4>게시·중단 기록</h4>
        {value.events.length === 0 && <p className="muted">게시하거나 중단한 기록이 없습니다.</p>}
        <ul>
          {value.events.map((e) => (
            <li key={e.seq}>
              {e.revision}판 {events[e.kind]} · {at(e.createdAt)}
            </li>
          ))}
        </ul>
      </section>
      {(value.page > 1 || value.hasMore) && (
        <div className="workspace-list-pager">
          <button
            type="button"
            className="btn secondary"
            disabled={busy || value.page <= 1}
            onClick={() => move(value.page - 1)}
          >
            이전 기록
          </button>
          <span>{value.page}페이지</span>
          <button
            type="button"
            className="btn secondary"
            disabled={busy || !value.hasMore}
            onClick={() => move(value.page + 1)}
          >
            다음 기록
          </button>
        </div>
      )}
    </div>
  );
}

// 요청 ID는 창을 열 때 정한다. 결과를 모르면 창을 닫지 않고 같은 ID로만 다시 확인한다.
function CommandDialog({
  command,
  close,
  done,
}: {
  command: Command;
  close: () => void;
  done: (message: string, warning?: boolean) => void;
}) {
  const task = useTask();
  const [outcome, setOutcome] = useState<"ready" | "unknown" | "rejected">("ready");
  const publish = command.kind === "publish";
  useLeaveWarning(task.busy || outcome === "unknown");
  const submit = () =>
    task.run(async () => {
      try {
        await api(
          publish ? "publish-package" : "stop-package",
          publish
            ? {
                draftId: command.draftId,
                expectedRevision: command.revision,
                expectedSeq: command.seq,
                requestId: command.requestId,
              }
            : {
                draftId: command.draftId,
                documentId: command.documentId,
                expectedSeq: command.seq,
                requestId: command.requestId,
              },
        );
      } catch (error) {
        // 한 번 결과를 놓치면 뒤이은 거부는 로그인 만료 때문일 수도 있다. 실패로 단정하지 않는다.
        const known = error instanceof ApiFailure && error.status < 500;
        setOutcome((was) => (was === "unknown" || !known ? "unknown" : "rejected"));
        throw error;
      }
      done(
        publish
          ? `${command.revision}판을 게시했습니다. 직원 안내에 바로 쓰입니다.`
          : "사용을 중단했습니다. 직원 안내에서 바로 빠졌습니다.",
      );
    });
  return (
    <WorkspaceDialog
      title={publish ? `${command.revision}판 게시` : "사용 중단"}
      busy={task.busy || outcome === "unknown"}
      close={close}
    >
      {publish ? (
        <>
          <p>아래 문서가 지금부터 직원 규정 화면과 헬프데스크 안내에 쓰입니다.</p>
          <ul>
            {numbered(command.documents).map(({ item: d, number }) => (
              <li key={number}>
                {d.title} · {kinds[d.kind]}
              </li>
            ))}
          </ul>
          {command.replaced && (
            <p className="alert warning">
              게시 중인 {command.replaced.revision}판의 문서 {command.replaced.documents}개는 동시에
              내려갑니다. 새 판에 없는 문서도 더 이상 안내되지 않습니다.
            </p>
          )}
          <p className="muted">
            문서에 적은 시행일은 바뀌지 않습니다. 한 번 게시한 판은 중단한 뒤 다시 게시할 수
            없습니다.
          </p>
        </>
      ) : (
        <>
          <p>
            <strong>{command.title}</strong>
          </p>
          <p className="alert danger">
            직원 규정 화면과 헬프데스크 안내에서 즉시 빠집니다. 중단은 취소할 수 없으며 다시 쓰려면
            새 판을 게시해야 합니다.
          </p>
          <p>
            이 묶음의 정답셋은 재검토 대상이 됩니다. 준비 중인 새 초안이 있으면 검사와 문항 확인을
            다시 해야 합니다.
          </p>
        </>
      )}
      {task.notice}
      {outcome === "unknown" && (
        <p className="alert warning" role="status">
          처리 결과를 확인하지 못했습니다. 아래 버튼은 같은 요청 ID로 결과를 확인하며 두 번 처리하지
          않습니다.
        </p>
      )}
      <div className="actions">
        <BusyButton
          type="button"
          className={publish ? "btn" : "btn danger"}
          busy={task.busy}
          busyLabel="처리 중…"
          disabled={outcome === "rejected"}
          onClick={submit}
        >
          {outcome === "unknown"
            ? "같은 요청으로 결과 확인"
            : publish
              ? "확인하고 게시"
              : "확인하고 중단"}
        </BusyButton>
        {outcome !== "ready" ? (
          <button
            type="button"
            className="btn secondary"
            disabled={task.busy}
            onClick={() =>
              done(
                outcome === "unknown"
                  ? "처리 여부를 확인하지 못했습니다. 아래 최신 상태와 판 이력에서 확인하세요."
                  : "처리하지 못했습니다. 최신 상태를 확인하세요.",
                true,
              )
            }
          >
            최신 상태 불러오기
          </button>
        ) : (
          <button type="button" className="btn secondary" disabled={task.busy} onClick={close}>
            취소
          </button>
        )}
      </div>
    </WorkspaceDialog>
  );
}
