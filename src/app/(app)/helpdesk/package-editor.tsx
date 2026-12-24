"use client";

import { useEffect, useRef, useState } from "react";
import type { PackagePreview } from "@/modules/helpdesk/client";
import { BusyButton } from "../../ui-feedback";
import {
  type EditorCase,
  type EditorDocument,
  type EditorState,
  line,
  newCase,
  newClause,
  newDocument,
  numbered,
  packageOf,
  samplePackage,
} from "./package-model";
import { ApiFailure, api, useHeadingFocus, useLeaveWarning, useTask } from "./task";

const FILE_LIMIT = 1024 * 1024;
export const kinds = {
  company: "회사 규정",
  law_reference: "법령 참고자료",
  template: "미채택 서식",
} as const;
export const routes = {
  answer: "규정으로 안내",
  clarify: "조건을 되묻기",
  handoff: "HR 문의 제안",
} as const;
export const purposes = { holdout: "최종 평가용", adjustment: "조정용" } as const;
const changes = { added: "추가", changed: "변경", same: "그대로", removed: "제외" } as const;

type Submission = {
  displayName: string;
  packageJson: string;
  draftId: string | null;
  expectedRevision: number;
};
type Saved = { id: string; revision: number };

// 미리보기 응답을 저장 권한으로 쓰지 않는다. 저장할 때 같은 내용을 다시 보내 서버가 다시 검사한다.
function PreviewStep({
  submission,
  preview,
  back,
  saved,
  leave,
}: {
  submission: Submission;
  preview: PackagePreview;
  back: () => void;
  saved: (value: Saved) => void;
  leave: (unknown: boolean) => void;
}) {
  const task = useTask();
  const heading = useHeadingFocus();
  const [requestId] = useState(() => crypto.randomUUID());
  const [unknown, setUnknown] = useState(false);
  return (
    <section className="panel" aria-labelledby="package-preview-heading">
      <h3 id="package-preview-heading" ref={heading} tabIndex={-1}>
        저장 전 확인
      </h3>
      <p>
        <strong>{preview.displayName}</strong> · {preview.revision}판 · {purposes[preview.purpose]}{" "}
        정답셋
      </p>
      <p className="muted">
        아직 저장하지 않았습니다. 저장해도 초안이며, 검사와 문항 확인을 거쳐 게시하기 전에는 직원
        안내에 쓰이지 않습니다.
      </p>
      <h4>규정 문서 {preview.documents.filter((d) => d.change !== "removed").length}개</h4>
      <ul className="package-changes">
        {numbered(preview.documents).map(({ item: d, number }) => (
          <li key={number}>
            <span className={d.change === "removed" ? "badge warning" : "badge"}>
              {changes[d.change]}
            </span>
            {d.title} · {kinds[d.kind]} · 조항 {d.clauses}개
          </li>
        ))}
      </ul>
      <h4>정답셋 문항 {preview.cases.filter((c) => c.change !== "removed").length}개</h4>
      <ul className="package-changes">
        {numbered(preview.cases).map(({ item: c, number }) => (
          <li key={number}>
            <span className={c.change === "removed" ? "badge warning" : "badge"}>
              {changes[c.change]}
            </span>
            {c.question}
          </li>
        ))}
      </ul>
      {preview.revision > 1 && (
        <p className="alert">
          새 판은 검사와 모든 문항 확인을 처음부터 다시 해야 합니다. 현재 게시 중인 판은 그대로
          유지됩니다.
        </p>
      )}
      {task.notice}
      {unknown && (
        <p className="alert warning" role="status">
          저장 여부를 확인하지 못했습니다. 아래 버튼은 같은 요청 ID로 결과를 확인하며 두 번 저장하지
          않습니다.
        </p>
      )}
      <div className="actions">
        <BusyButton
          type="button"
          className="btn"
          busy={task.busy}
          busyLabel="저장 중…"
          onClick={() =>
            task.run(async () => {
              try {
                saved(await api<Saved>("save-package", { ...submission, requestId }));
              } catch (error) {
                // 한 번 결과를 놓치면 뒤이은 거부는 로그인 만료 때문일 수도 있다. 실패로 단정하지 않는다.
                setUnknown((was) => was || !(error instanceof ApiFailure && error.status < 500));
                throw error;
              }
            })
          }
        >
          {unknown ? "같은 요청으로 저장 결과 확인" : `${preview.revision}판 초안 저장`}
        </BusyButton>
        {unknown ? (
          <button
            type="button"
            className="btn secondary"
            disabled={task.busy}
            onClick={() => leave(true)}
          >
            목록에서 저장 여부 확인
          </button>
        ) : (
          <button type="button" className="btn secondary" disabled={task.busy} onClick={back}>
            돌아가서 수정
          </button>
        )}
      </div>
    </section>
  );
}

function LeaveButton({ disabled, leave }: { disabled: boolean; leave: () => void }) {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  const toggle = (value: boolean) => {
    toggled.current = true;
    setAsking(value);
  };
  // 누른 단추가 다른 단추로 바뀌므로 초점을 새 단추로 옮긴다. 버리기 쪽에는 두지 않는다.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 단추가 바뀐 뒤에만 실행한다.
  useEffect(() => {
    if (toggled.current) button.current?.focus();
  }, [asking]);
  return asking ? (
    <span className="package-leave" role="alert">
      저장하지 않은 내용이 사라집니다.
      <button type="button" className="btn danger" disabled={disabled} onClick={leave}>
        내용 버리고 나가기
      </button>
      <button type="button" className="btn secondary" ref={button} onClick={() => toggle(false)}>
        계속 작성
      </button>
    </span>
  ) : (
    <button
      type="button"
      className="btn secondary"
      ref={button}
      disabled={disabled}
      onClick={() => toggle(true)}
    >
      작성 취소
    </button>
  );
}
// 서버가 알려 준 위치의 항목을 펼치고 초점을 옮긴다.
function ErrorPlace({ error }: { error: string }) {
  const place = /^(문서|문항) (\d+)/.exec(error);
  if (!place) return null;
  return (
    <button
      type="button"
      className="btn secondary small"
      onClick={() => {
        const item = document.getElementById(
          `package-${place[1] === "문서" ? "document" : "case"}-${place[2]}`,
        );
        if (!(item instanceof HTMLDetailsElement)) return;
        item.open = true;
        item.querySelector("summary")?.focus();
      }}
    >
      {place[0]}로 이동
    </button>
  );
}

export function PackageImporter({
  tenantId,
  target,
  leave,
  saved,
}: {
  tenantId: string;
  target: { id: string; revision: number; displayName: string } | null;
  leave: (unknown?: boolean) => void;
  saved: (value: Saved) => void;
}) {
  const task = useTask();
  const [displayName, setDisplayName] = useState(target?.displayName ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<{ submission: Submission; preview: PackagePreview } | null>(
    null,
  );
  useLeaveWarning();
  const heading = useHeadingFocus(step === null);
  if (step) return <PreviewStep {...step} back={() => setStep(null)} saved={saved} leave={leave} />;
  return (
    <form
      method="post"
      className="workspace-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void task.run(async () => {
          if (!file) throw new Error("JSON 파일을 선택하세요.");
          if (file.size > FILE_LIMIT) throw new Error("파일은 1MiB 이내여야 합니다.");
          let packageJson: string;
          try {
            packageJson = new TextDecoder("utf-8", { fatal: true }).decode(
              await file.arrayBuffer(),
            );
          } catch {
            throw new Error("UTF-8로 저장한 JSON 파일인지 확인하세요.");
          }
          const submission = {
            displayName,
            packageJson,
            draftId: target?.id ?? null,
            expectedRevision: target?.revision ?? 0,
          };
          setStep({
            submission,
            preview: await api<PackagePreview>("preview-package", submission),
          });
        });
      }}
    >
      <h3 ref={heading} tabIndex={-1}>
        {target ? "JSON으로 새 판 가져오기" : "JSON으로 새 묶음 가져오기"}
      </h3>
      {target && (
        <p>
          처음에 JSON으로 가져온 묶음에만 쓸 수 있습니다. 화면에서 만든 묶음은 &lsquo;새 판으로
          수정&rsquo;을 사용하세요.
        </p>
      )}
      <p>
        전용 형식의 JSON 파일 1개만 받습니다. 합성 자료만 사용하고 실제 고객 규정이나 개인정보를
        넣지 마세요. 파일과 파일 이름은 저장하지 않습니다.
      </p>
      <fieldset disabled={task.busy}>
        <label>
          묶음 이름
          <input
            required
            maxLength={100}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </label>
        <label>
          JSON 파일 (1MiB 이내)
          <input
            type="file"
            required
            accept=".json,application/json"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </label>
        <details>
          <summary>파일 형식 예시</summary>
          <p className="muted">
            tenantId는 현재 회사 식별자입니다. 새 판을 가져올 때는 key를 유지하고 revision을 이전
            파일보다 올리세요.
          </p>
          <pre className="package-sample">{JSON.stringify(samplePackage(tenantId), null, 2)}</pre>
        </details>
      </fieldset>
      {task.notice}
      <div className="actions">
        <BusyButton type="submit" className="btn" busy={task.busy} busyLabel="확인 중…">
          내용 미리보기
        </BusyButton>
        <LeaveButton disabled={task.busy} leave={() => leave()} />
      </div>
    </form>
  );
}

function DocumentFields({
  value,
  number,
  change,
  remove,
}: {
  value: EditorDocument;
  number: number;
  change: (value: EditorDocument) => void;
  remove: (() => void) | null;
}) {
  const law = value.kind === "law_reference";
  return (
    <details open className="package-item" id={`package-document-${number}`}>
      <summary>
        문서 {number}
        {value.title && ` · ${value.title}`}
      </summary>
      <fieldset>
        <legend className="visually-hidden">문서 {number}</legend>
        <label>
          문서 유형
          <select
            value={value.kind}
            onChange={(e) => change({ ...value, kind: e.target.value as EditorDocument["kind"] })}
          >
            {Object.entries(kinds).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {value.kind === "template" && (
          <p className="muted">미채택 서식은 게시해도 직원 조회와 안내에 쓰이지 않습니다.</p>
        )}
        <label>
          문서 제목
          <input
            maxLength={100}
            value={value.title}
            onChange={(e) => change({ ...value, title: e.target.value })}
          />
        </label>
        <div className="package-grid">
          <label>
            시행일
            <input
              type="date"
              value={value.effectiveFrom}
              onChange={(e) => change({ ...value, effectiveFrom: e.target.value })}
            />
          </label>
          <label>
            종료일 (선택)
            <input
              type="date"
              value={value.effectiveTo ?? ""}
              onChange={(e) => change({ ...value, effectiveTo: e.target.value || null })}
            />
          </label>
          <label>
            검토일 {law ? "" : "(선택)"}
            <input
              type="date"
              value={value.reviewedOn ?? ""}
              onChange={(e) => change({ ...value, reviewedOn: e.target.value || null })}
            />
          </label>
        </div>
        <label>
          출처 {law ? "" : "(선택)"} · 직원에게 표시됩니다
          <input
            maxLength={1000}
            value={value.source}
            onChange={(e) => change({ ...value, source: e.target.value })}
          />
        </label>
        <label>
          적용 조건 {law ? "" : "(선택)"} · 직원에게 표시됩니다
          <textarea
            maxLength={2000}
            value={value.applicability}
            onChange={(e) => change({ ...value, applicability: e.target.value })}
          />
        </label>
        {value.clauses.map((c, i) => {
          const patch = (next: Partial<typeof c>) =>
            change({
              ...value,
              clauses: value.clauses.map((v) => (v.key === c.key ? { ...v, ...next } : v)),
            });
          return (
            <fieldset key={c.key}>
              <legend>조항 {i + 1}</legend>
              <label>
                조항 이름
                <input
                  maxLength={100}
                  value={c.name}
                  onChange={(e) => patch({ name: e.target.value })}
                />
              </label>
              <label>
                조항 본문
                <textarea
                  maxLength={2000}
                  value={c.body}
                  onChange={(e) => patch({ body: e.target.value })}
                />
              </label>
              {value.clauses.length > 1 && (
                <button
                  type="button"
                  className="btn secondary small"
                  onClick={() =>
                    change({ ...value, clauses: value.clauses.filter((v) => v.key !== c.key) })
                  }
                >
                  조항 {i + 1} 제거
                </button>
              )}
            </fieldset>
          );
        })}
        <div className="actions">
          <button
            type="button"
            className="btn secondary small"
            disabled={value.clauses.length >= 100}
            onClick={() => change({ ...value, clauses: [...value.clauses, newClause()] })}
          >
            조항 추가
          </button>
          {remove && (
            <button type="button" className="btn secondary small" onClick={remove}>
              문서 {number} 제거
            </button>
          )}
        </div>
      </fieldset>
    </details>
  );
}

function Lines({
  label,
  add,
  values,
  change,
}: {
  label: string;
  add: string;
  values: { id: string; text: string }[];
  change: (values: { id: string; text: string }[]) => void;
}) {
  return (
    <fieldset>
      <legend>{label}</legend>
      {values.map((v, i) => (
        <div className="package-line" key={v.id}>
          <textarea
            aria-label={`${label} ${i + 1}`}
            rows={1}
            maxLength={2000}
            value={v.text}
            onChange={(e) =>
              change(values.map((o) => (o.id === v.id ? { ...o, text: e.target.value } : o)))
            }
          />
          <button
            type="button"
            className="btn secondary small"
            aria-label={`${label} ${i + 1} 제거`}
            onClick={() => change(values.filter((o) => o.id !== v.id))}
          >
            제거
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn secondary small"
        disabled={values.length >= 20}
        onClick={() => change([...values, line()])}
      >
        {add}
      </button>
    </fieldset>
  );
}

function CaseFields({
  value,
  number,
  documents,
  change,
  remove,
}: {
  value: EditorCase;
  number: number;
  documents: EditorDocument[];
  change: (value: EditorCase) => void;
  remove: (() => void) | null;
}) {
  const usable = documents.filter((d) => d.kind !== "template");
  const id = (r: { documentKey: string; clauseKey: string }) => `${r.documentKey}/${r.clauseKey}`;
  const nameOf = (r: { documentKey: string; clauseKey: string }) => {
    const d = usable.find((v) => v.key === r.documentKey);
    const c = d?.clauses.find((v) => v.key === r.clauseKey);
    return d && c ? `${d.title || "제목 없는 문서"} › ${c.name || "이름 없는 조항"}` : null;
  };
  return (
    <details open className="package-item" id={`package-case-${number}`}>
      <summary>
        문항 {number}
        {value.question && ` · ${value.question.slice(0, 40)}`}
      </summary>
      <fieldset>
        <legend className="visually-hidden">문항 {number}</legend>
        <label>
          질문
          <textarea
            maxLength={2000}
            value={value.question}
            onChange={(e) => change({ ...value, question: e.target.value })}
          />
        </label>
        <div className="package-grid">
          <label>
            기준일
            <input
              type="date"
              value={value.asOf}
              onChange={(e) => change({ ...value, asOf: e.target.value })}
            />
          </label>
          <label>
            기대 처리
            <select
              value={value.route}
              onChange={(e) => change({ ...value, route: e.target.value as EditorCase["route"] })}
            >
              {Object.entries(routes).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset>
          <legend>근거 조항 (최대 5개)</legend>
          <ul className="package-changes">
            {value.citations.map((r) => (
              <li key={id(r)}>
                {nameOf(r) ?? (
                  <strong className="error">
                    이 판에서 삭제했거나 근거로 쓸 수 없는 조항입니다. 제거하세요.
                  </strong>
                )}
                <button
                  type="button"
                  className="btn secondary small"
                  aria-label={`근거 ${nameOf(r) ?? "삭제된 조항"} 제거`}
                  onClick={() =>
                    change({
                      ...value,
                      citations: value.citations.filter((v) => id(v) !== id(r)),
                    })
                  }
                >
                  제거
                </button>
              </li>
            ))}
          </ul>
          <label>
            근거 조항 추가
            <select
              value=""
              disabled={value.citations.length >= 5}
              onChange={(e) => {
                const [documentKey, clauseKey] = e.target.value.split("/");
                change({ ...value, citations: [...value.citations, { documentKey, clauseKey }] });
              }}
            >
              <option value="" disabled>
                조항을 선택하세요
              </option>
              {usable.map((d) => (
                <optgroup key={d.key} label={d.title || "제목 없는 문서"}>
                  {d.clauses
                    .map((c) => ({ c, ref: { documentKey: d.key, clauseKey: c.key } }))
                    .filter(({ ref }) => !value.citations.some((v) => id(v) === id(ref)))
                    .map(({ c, ref }) => (
                      <option key={c.key} value={id(ref)}>
                        {c.name || "이름 없는 조항"}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
        </fieldset>
        <Lines
          label="답변에 꼭 있어야 할 내용"
          add="필수 내용 추가"
          values={value.mustInclude}
          change={(mustInclude) => change({ ...value, mustInclude })}
        />
        <Lines
          label="답변에 있으면 안 되는 내용"
          add="금지 내용 추가"
          values={value.mustNotInclude}
          change={(mustNotInclude) => change({ ...value, mustNotInclude })}
        />
        <fieldset>
          <legend>질문 앞에 필요한 대화 (선택, 최대 4개)</legend>
          {value.history.map((h, i) => {
            const patch = (next: Partial<typeof h>) =>
              change({
                ...value,
                history: value.history.map((v) => (v.id === h.id ? { ...v, ...next } : v)),
              });
            return (
              <div className="package-line" key={h.id}>
                <select
                  aria-label={`이전 대화 ${i + 1} 말한 쪽`}
                  value={h.role}
                  onChange={(e) => patch({ role: e.target.value as typeof h.role })}
                >
                  <option value="user">직원</option>
                  <option value="assistant">헬프데스크</option>
                </select>
                <textarea
                  aria-label={`이전 대화 ${i + 1} 내용`}
                  rows={1}
                  maxLength={2000}
                  value={h.text}
                  onChange={(e) => patch({ text: e.target.value })}
                />
                <button
                  type="button"
                  className="btn secondary small"
                  aria-label={`이전 대화 ${i + 1} 제거`}
                  onClick={() =>
                    change({ ...value, history: value.history.filter((v) => v.id !== h.id) })
                  }
                >
                  제거
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="btn secondary small"
            disabled={value.history.length >= 4}
            onClick={() =>
              change({ ...value, history: [...value.history, { ...line(), role: "user" }] })
            }
          >
            이전 대화 추가
          </button>
        </fieldset>
        {remove && (
          <div className="actions">
            <button type="button" className="btn secondary small" onClick={remove}>
              문항 {number} 제거
            </button>
          </div>
        )}
      </fieldset>
    </details>
  );
}

export function PackageEditor({
  initial,
  leave,
  saved,
}: {
  initial: EditorState;
  leave: (unknown?: boolean) => void;
  saved: (value: Saved) => void;
}) {
  const task = useTask();
  const [value, setValue] = useState(initial);
  const [step, setStep] = useState<{ submission: Submission; preview: PackagePreview } | null>(
    null,
  );
  useLeaveWarning();
  const heading = useHeadingFocus(step === null);
  if (step) return <PreviewStep {...step} back={() => setStep(null)} saved={saved} leave={leave} />;
  return (
    // 접힌 항목의 필수 입력은 브라우저가 가리킬 수 없다. 서버가 항목 위치와 함께 알려 준다.
    <form
      method="post"
      noValidate
      className="workspace-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void task.run(async () => {
          const submission = {
            displayName: value.displayName,
            packageJson: JSON.stringify(packageOf(value)),
            draftId: value.draftId,
            expectedRevision: value.revision,
          };
          setStep({
            submission,
            preview: await api<PackagePreview>("preview-package", submission),
          });
        });
      }}
    >
      <h3 ref={heading} tabIndex={-1}>
        {value.draftId ? `${value.revision + 1}판 작성` : "새 규정 묶음 작성"}
      </h3>
      <p>
        합성 자료만 입력하세요. 실제 고객 규정, 사원 개인의 사건이나 식별 정보를 넣지 마세요.
        저장하기 전에는 이 화면에만 있으며, 저장한 규정과 정답셋은 이력에 남습니다.
      </p>
      <fieldset disabled={task.busy}>
        <label>
          묶음 이름
          <input
            maxLength={100}
            value={value.displayName}
            onChange={(e) => setValue({ ...value, displayName: e.target.value })}
          />
        </label>
        <label>
          정답셋 용도
          <select
            value={value.purpose}
            disabled={value.draftId !== null}
            onChange={(e) =>
              setValue({ ...value, purpose: e.target.value as EditorState["purpose"] })
            }
          >
            {Object.entries(purposes).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <p className="muted">
          용도는 저장한 뒤 바꿀 수 없습니다. 어느 용도든 정답셋은 직원 안내 자료로 쓰지 않습니다.
        </p>
      </fieldset>
      <fieldset disabled={task.busy}>
        <legend>규정 문서 {value.documents.length} / 10</legend>
        {value.documents.map((d, i) => (
          <DocumentFields
            key={d.key}
            value={d}
            number={i + 1}
            change={(next) =>
              setValue({
                ...value,
                documents: value.documents.map((v) => (v.key === d.key ? next : v)),
              })
            }
            remove={
              value.documents.length > 1
                ? () =>
                    setValue({
                      ...value,
                      documents: value.documents.filter((v) => v.key !== d.key),
                    })
                : null
            }
          />
        ))}
        <button
          type="button"
          className="btn secondary"
          disabled={value.documents.length >= 10}
          onClick={() => setValue({ ...value, documents: [...value.documents, newDocument()] })}
        >
          문서 추가
        </button>
      </fieldset>
      <fieldset disabled={task.busy}>
        <legend>정답셋 문항 {value.cases.length} / 100</legend>
        {value.cases.map((c, i) => (
          <CaseFields
            key={c.id}
            value={c}
            number={i + 1}
            documents={value.documents}
            change={(next) =>
              setValue({ ...value, cases: value.cases.map((v) => (v.id === c.id ? next : v)) })
            }
            remove={
              value.cases.length > 1
                ? () => setValue({ ...value, cases: value.cases.filter((v) => v.id !== c.id) })
                : null
            }
          />
        ))}
        <button
          type="button"
          className="btn secondary"
          disabled={value.cases.length >= 100}
          onClick={() => setValue({ ...value, cases: [...value.cases, newCase()] })}
        >
          문항 추가
        </button>
      </fieldset>
      {task.notice}
      <ErrorPlace error={task.error} />
      <div className="actions">
        <BusyButton type="submit" className="btn" busy={task.busy} busyLabel="확인 중…">
          내용 미리보기
        </BusyButton>
        <LeaveButton disabled={task.busy} leave={() => leave()} />
      </div>
    </form>
  );
}
