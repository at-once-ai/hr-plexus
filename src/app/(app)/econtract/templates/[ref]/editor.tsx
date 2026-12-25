"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  type Clause,
  type Content,
  FIELD_TYPES,
  type Field,
  type FieldType,
  fillable,
  KINDS,
  type Kind,
  LIMITS,
  lockedFields,
  parseContent,
  SYSTEM_FIELDS,
  TOPICS,
  tokensOf,
} from "@/modules/econtract/client";
import { useLeaveWarning, useTask } from "../../../client-task";
import { contractApi } from "../../api";
import { FieldInput } from "../../field-input";
import { ContractPaper } from "../../paper";

type Row = Clause & { key: number };
const NEW_FIELD = { name: "", type: "text" as FieldType, required: true, options: "", after: "" };

// 키보드로 고르는 도중에 들어가지 않도록 고르기와 넣기를 나눈다.
function InsertField({
  label,
  fields,
  onInsert,
}: {
  label: string;
  fields: string[];
  onInsert: (field: string) => void;
}) {
  const [field, setField] = useState(fields[0]);
  const known = fields.includes(field) || (SYSTEM_FIELDS as readonly string[]).includes(field);
  const value = known ? field : fields[0];
  return (
    <>
      <select aria-label={label} value={value} onChange={(event) => setField(event.target.value)}>
        <optgroup label="계약마다 채우는 칸">
          {fields.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </optgroup>
        <optgroup label="자동으로 채워지는 칸">
          {SYSTEM_FIELDS.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </optgroup>
      </select>
      <button type="button" className="secondary" onClick={() => onInsert(value)}>
        칸 넣기
      </button>
    </>
  );
}

export function TemplateEditor({
  template,
  saved,
}: {
  saved: boolean;
  template: { id: string | null; kind: Kind; revision: number; name: string; content: Content };
}) {
  const router = useRouter();
  const { busy: running, run, notice } = useTask();
  const [done, setDone] = useState(false);
  const busy = running || done;
  const [name, setName] = useState(
    template.id ? template.name : `우리 회사 ${KINDS[template.kind]}`,
  );
  const [clauses, setClauses] = useState<Row[]>(() =>
    template.content.clauses.map((clause, key) => ({ ...clause, key })),
  );
  const nextKey = useRef(template.content.clauses.length);
  const [fields, setFields] = useState(template.content.fields);
  const [adding, setAdding] = useState(NEW_FIELD);
  const [fieldError, setFieldError] = useState("");
  // 화면에서만 알 수 있는 변화를 낭독기에도 알린다.
  const [news, setNews] = useState("");
  const [dirty, setDirty] = useState(false);
  useLeaveWarning(dirty);
  const areas = useRef(new Map<number, HTMLTextAreaElement>());
  const heading = useRef<HTMLHeadingElement>(null);
  // 저장하면 새 판으로 화면을 다시 그리므로 제목에서 시작해 결과를 알린다.
  useEffect(() => {
    if (saved) heading.current?.focus();
  }, [saved]);
  // 누른 단추가 사라지거나 꺼질 때 다음에 쓸 곳으로 초점을 옮긴다.
  const focusLater = (...ids: string[]) =>
    requestAnimationFrame(() => {
      for (const id of ids) {
        const target = document.getElementById(id);
        if (target instanceof HTMLButtonElement && target.disabled) continue;
        if (target) return target.focus();
      }
    });

  const content: Content = {
    clauses: clauses.map(({ topic, title, text }) => ({ topic, title, text })),
    fields,
  };
  let problem = name.trim() ? "" : "서식 이름을 적으세요.";
  try {
    parseContent(template.kind, content);
  } catch (error) {
    problem ||= error instanceof Error ? error.message : "서식 내용을 확인하세요.";
  }
  const edit = (key: number, patch: Partial<Clause>) => {
    setDirty(true);
    setClauses((now) => now.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };
  const move = (index: number, by: 1 | -1) => {
    setDirty(true);
    setNews(`${clauses[index].title}: 제${index + by + 1}조로 옮겼습니다.`);
    const { key } = clauses[index];
    focusLater(...(by === 1 ? [`down-${key}`, `up-${key}`] : [`up-${key}`, `down-${key}`]));
    setClauses((now) => {
      const next = [...now];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });
  };
  // 글자 커서가 있던 자리에 칸을 넣는다.
  const insert = (row: Row, field: string) => {
    const area = areas.current.get(row.key);
    const start = area?.selectionStart ?? row.text.length;
    const end = area?.selectionEnd ?? start;
    const token = `{${field}}`;
    edit(row.key, { text: row.text.slice(0, start) + token + row.text.slice(end) });
    requestAnimationFrame(() => {
      area?.focus();
      area?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const patchField = (target: string, patch: Partial<Field>) => {
    setDirty(true);
    setFields((now) => now.map((f) => (f.name === target ? { ...f, ...patch } : f)));
  };
  const addField = () => {
    const fieldName = adding.name.trim();
    const options = adding.options
      .split(",")
      .map((option) => option.trim())
      .filter(Boolean);
    const taken = [...SYSTEM_FIELDS, ...fillable(content).map((f) => f.name)] as string[];
    const error =
      !fieldName || /[{}]/.test(fieldName)
        ? "칸 이름을 중괄호 없이 적으세요."
        : taken.includes(fieldName)
          ? "같은 이름의 칸이 이미 있습니다."
          : adding.type === "choice" && (options.length < 2 || options.length > LIMITS.options)
            ? `선택 항목을 쉼표로 나눠 2~${LIMITS.options}개 적으세요.`
            : "";
    setFieldError(error);
    if (error) return;
    setDirty(true);
    setFields((now) => [
      ...now,
      {
        name: fieldName,
        type: adding.type,
        required: adding.required,
        value: "",
        ...(adding.type === "choice" && { options }),
        ...(adding.type === "date" && adding.after && { after: adding.after }),
      },
    ]);
    setAdding(NEW_FIELD);
    setNews(`${fieldName} 칸을 만들었습니다. 조항의 칸 넣기로 본문에 넣으세요.`);
    focusLater("new-name");
  };
  const removeField = (target: string) => {
    setDirty(true);
    setNews(`${target} 칸을 지웠습니다.`);
    focusLater("new-name");
    setFields((now) =>
      now
        .filter((f) => f.name !== target)
        .map(({ after, ...f }) => (after && after !== target ? { ...f, after } : f)),
    );
  };
  const save = () =>
    run(async () => {
      const { id, revision } = await contractApi<{ id: string; revision: number }>(
        "save-template",
        {
          id: template.id,
          kind: template.kind,
          expectedRevision: template.revision,
          name,
          content,
        },
      );
      setDirty(false);
      setDone(true);
      router.push(`/econtract/templates/${id}?saved=${revision}`);
    });
  const locked = lockedFields(clauses);
  const used = new Set(clauses.flatMap((clause) => tokensOf(clause.text)));
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2 ref={heading} tabIndex={-1} aria-describedby={saved ? "saved-note" : undefined}>
            {template.name}
          </h2>
          {saved && (
            <p id="saved-note" className="alert success">
              저장했습니다. 지금은 {template.revision}판입니다.
            </p>
          )}
          <p className="muted">
            {template.id
              ? `우리 회사 서식 · ${template.revision}판. 저장하면 새 판이 되고, 이미 만든 계약은 바뀌지 않습니다.`
              : "앱이 제공하는 기본 서식입니다. 고쳐서 저장하면 우리 회사 서식이 따로 생깁니다."}
          </p>
        </div>
        <a
          className="btn secondary"
          href={`/econtract/new?template=${template.id ?? template.kind}`}
        >
          이 서식으로 계약 쓰기
        </a>
      </div>
      <p className="alert">
        본문의 <code>{"{칸 이름}"}</code>이 계약마다 바뀌는 칸입니다. 앱은 고친 문구가 법에 맞는지
        검토하지 않으므로, 실제로 쓰기 전에 노무사나 변호사의 확인을 받으세요.
      </p>
      <div className="contract-split">
        <div className="contract-form">
          <section className="panel">
            <div className="field">
              <label htmlFor="template-name">서식 이름</label>
              <input
                id="template-name"
                value={name}
                maxLength={60}
                autoComplete="off"
                onChange={(event) => {
                  setDirty(true);
                  setName(event.target.value);
                }}
              />
            </div>
          </section>
          {clauses.map((row, index) => (
            <fieldset key={row.key} className="panel">
              <legend>제{index + 1}조</legend>
              <div className="field">
                <label htmlFor={`title-${row.key}`}>제목</label>
                <input
                  id={`title-${row.key}`}
                  value={row.title}
                  maxLength={LIMITS.title}
                  autoComplete="off"
                  onChange={(event) => edit(row.key, { title: event.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor={`text-${row.key}`}>내용</label>
                <textarea
                  id={`text-${row.key}`}
                  ref={(area) => {
                    if (area) areas.current.set(row.key, area);
                    else areas.current.delete(row.key);
                  }}
                  value={row.text}
                  rows={4}
                  maxLength={LIMITS.text}
                  onChange={(event) => edit(row.key, { text: event.target.value })}
                />
              </div>
              <div className="actions">
                <InsertField
                  label={`제${index + 1}조에 넣을 칸`}
                  fields={fillable(content).map((f) => f.name)}
                  onInsert={(field) => insert(row, field)}
                />
                <button
                  type="button"
                  className="secondary"
                  id={`up-${row.key}`}
                  aria-label={`제${index + 1}조 위로`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  위로
                </button>
                <button
                  type="button"
                  className="secondary"
                  id={`down-${row.key}`}
                  aria-label={`제${index + 1}조 아래로`}
                  disabled={index === clauses.length - 1}
                  onClick={() => move(index, 1)}
                >
                  아래로
                </button>
                {row.topic === null && (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`제${index + 1}조 지우기`}
                    onClick={() => {
                      setDirty(true);
                      setNews(`${row.title || "조항"}: 지웠습니다.`);
                      const near = clauses[index + 1] ?? clauses[index - 1];
                      focusLater(`title-${near.key}`);
                      setClauses((now) => now.filter((clause) => clause.key !== row.key));
                    }}
                  >
                    지우기
                  </button>
                )}
              </div>
              {row.topic && (
                <p className="hint">
                  꼭 있어야 하는 조항({TOPICS[row.topic]})이라 문구만 고칠 수 있습니다.
                </p>
              )}
            </fieldset>
          ))}
          <p>
            <button
              type="button"
              className="secondary"
              disabled={clauses.length >= LIMITS.clauses}
              onClick={() => {
                const key = nextKey.current++;
                setDirty(true);
                setNews(`제${clauses.length + 1}조를 더했습니다. 제목과 내용을 적으세요.`);
                setClauses((now) => [...now, { topic: null, title: "", text: "", key }]);
                focusLater(`title-${key}`);
              }}
            >
              조항 더하기
            </button>
          </p>
          <p className="visually-hidden" role="status">
            {news}
          </p>

          <fieldset className="panel">
            <legend>계약마다 채우는 칸</legend>
            <p className="hint">
              기본값을 적어 두면 새 계약에 미리 채워집니다. 회사 서명자 직함은 항상 있습니다.
            </p>
            {fields.map((field, index) => (
              <div key={field.name} className="contract-field">
                <FieldInput
                  id={`default-${index}`}
                  label={`${field.name} · ${FIELD_TYPES[field.type]} · 기본값`}
                  field={field}
                  value={field.value}
                  onChange={(value) => patchField(field.name, { value })}
                />
                <div className="actions">
                  <label className="contract-person">
                    <input
                      type="checkbox"
                      checked={field.required}
                      disabled={field.required && locked.has(field.name)}
                      onChange={(event) =>
                        patchField(field.name, { required: event.target.checked })
                      }
                    />
                    꼭 채워야 함
                  </label>
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`${field.name} 칸 지우기`}
                    disabled={used.has(field.name)}
                    onClick={() => removeField(field.name)}
                  >
                    칸 지우기
                  </button>
                  {!used.has(field.name) && <span className="error">본문에 없음</span>}
                </div>
              </div>
            ))}
            <p className="hint">
              본문에서 쓰는 칸은 지울 수 없습니다. 본문에서 먼저 빼세요. 꼭 있어야 하는 조항에 넣은
              칸은 항상 채워야 합니다.
            </p>
          </fieldset>
          <fieldset className="panel">
            <legend>새 칸 만들기</legend>
            <div className="field">
              <label htmlFor="new-name">칸 이름</label>
              <input
                id="new-name"
                value={adding.name}
                maxLength={LIMITS.name}
                autoComplete="off"
                onChange={(event) => setAdding({ ...adding, name: event.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="new-type">종류</label>
              <select
                id="new-type"
                value={adding.type}
                onChange={(event) =>
                  setAdding({ ...adding, type: event.target.value as FieldType })
                }
              >
                {Object.entries(FIELD_TYPES).map(([type, label]) => (
                  <option key={type} value={type}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            {adding.type === "date" && (
              <div className="field">
                <label htmlFor="new-after">이 날짜보다 앞설 수 없음</label>
                <select
                  id="new-after"
                  value={adding.after}
                  onChange={(event) => setAdding({ ...adding, after: event.target.value })}
                >
                  <option value="">제한 없음</option>
                  {fields
                    .filter((f) => f.type === "date")
                    .map((f) => (
                      <option key={f.name}>{f.name}</option>
                    ))}
                </select>
                <p className="hint">계약 종료일처럼 끝나는 날이면 시작일을 고르세요.</p>
              </div>
            )}
            {adding.type === "choice" && (
              <div className="field">
                <label htmlFor="new-options">선택 항목 (쉼표로 구분)</label>
                <input
                  id="new-options"
                  value={adding.options}
                  autoComplete="off"
                  onChange={(event) => setAdding({ ...adding, options: event.target.value })}
                />
              </div>
            )}
            {fieldError && (
              <p className="error" role="alert">
                {fieldError}
              </p>
            )}
            <button
              type="button"
              className="secondary"
              disabled={fields.length >= LIMITS.fields}
              onClick={addField}
            >
              칸 만들기
            </button>
            <p className="hint">만든 뒤 조항의 &lsquo;칸 넣기&rsquo;로 본문에 넣으세요.</p>
          </fieldset>
          <section className="panel">
            {problem && <p id="save-note">저장하려면: {problem}</p>}
            <button
              type="button"
              disabled={busy || Boolean(problem) || !dirty}
              aria-describedby={problem ? "save-note" : undefined}
              onClick={() => void save()}
            >
              {template.id ? "새 판으로 저장" : "우리 회사 서식으로 저장"}
            </button>
            {notice}
          </section>
          {template.id && (
            <details className="workspace-help">
              <summary>이 서식 사용 중지</summary>
              <p>새 계약에 쓸 수 없게 되며 되돌릴 수 없습니다. 이미 만든 계약은 그대로입니다.</p>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(async () => {
                    await contractApi("stop-template", {
                      id: template.id,
                      expectedRevision: template.revision,
                    });
                    setDirty(false);
                    setDone(true);
                    router.push("/econtract/templates");
                  });
                }}
              >
                <label className="consent">
                  <input type="checkbox" required />이 서식을 더 이상 쓰지 않습니다.
                </label>
                <button type="submit" className="danger" disabled={busy}>
                  사용 중지
                </button>
              </form>
            </details>
          )}
        </div>
        <section
          className="contract-preview"
          aria-label="서식 미리보기"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 긴 본문을 키보드로 스크롤할 수 있어야 한다.
          tabIndex={0}
        >
          <ContractPaper
            title={name || template.name}
            content={content}
            values={Object.fromEntries(fields.map((f) => [f.name, f.value]))}
          />
        </section>
      </div>
    </>
  );
}
