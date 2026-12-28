"use client";

import { useEffect, useRef, useState } from "react";
import {
  type Clause,
  type Content,
  FIELD_TYPES,
  type Field,
  type FieldType,
  fillable,
  isSoloKind,
  type Kind,
  LIMITS,
  lockedFields,
  systemFields,
  TOPICS,
  tokensOf,
} from "@/modules/econtract/client";
import { FieldInput } from "./field-input";

type Row = Clause & { key: number };
export type Body = { rows: Row[]; fields: Field[] };
export const toBody = (content: Content): Body => ({
  rows: content.clauses.map((clause, key) => ({ ...clause, key })),
  fields: content.fields,
});
export const toContent = ({ rows, fields }: Body): Content => ({
  clauses: rows.map(({ topic, title, text }) => ({ topic, title, text })),
  fields,
});
// 칸을 고치거나(field) 지운(null) 결과. 적어 둔 값을 이어 쓸지는 받는 쪽이 정한다.
export type FieldEdit = { from: string; field: Field | null; sameType: boolean };

const NEW_FIELD = { name: "", type: "text" as FieldType, required: true, options: "", after: "" };

// 키보드로 고르는 도중에 들어가지 않도록 고르기와 넣기를 나눈다.
function InsertField({
  label,
  fields,
  system,
  onInsert,
}: {
  label: string;
  system: readonly string[];
  fields: string[];
  onInsert: (field: string) => void;
}) {
  const first = fields[0] ?? system[0] ?? "";
  const [field, setField] = useState(first);
  const known = fields.includes(field) || system.includes(field);
  const value = known ? field : first;
  return (
    <>
      <select aria-label={label} value={value} onChange={(event) => setField(event.target.value)}>
        <optgroup label="계약마다 채우는 칸">
          {fields.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </optgroup>
        <optgroup label="자동으로 채워지는 칸">
          {system.map((name) => (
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

// 조항과 칸을 고치는 화면. 서식 편집과 계약별 본문 고치기가 함께 쓴다.
export function BodyEditor({
  kind,
  body,
  onChange,
  onFieldEdit,
  onPending,
  defaults,
}: {
  kind: Kind;
  body: Body;
  onChange: (next: (now: Body) => Body) => void;
  onFieldEdit?: (edit: FieldEdit) => void;
  // 칸 양식에 아직 적용하지 않은 내용이 있는지. 그대로 저장하면 사라지므로 막는 데 쓴다.
  onPending: (pending: boolean) => void;
  // 칸의 기본값도 여기서 적는지. 계약에서는 값을 따로 채우므로 숨긴다.
  defaults: boolean;
}) {
  const system = systemFields(kind);
  const { rows, fields } = body;
  const content = toContent(body);
  const [form, setForm] = useState(NEW_FIELD);
  // 고치는 중인 칸의 원래 이름. 비어 있으면 새 칸을 만든다.
  const [editing, setEditing] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState("");
  const pending = editing !== null || form.name.trim() !== "";
  useEffect(() => {
    onPending(pending);
    return () => onPending(false);
  }, [pending, onPending]);
  // 화면에서만 알 수 있는 변화를 낭독기에도 알린다.
  const [news, setNews] = useState("");
  const areas = useRef(new Map<number, HTMLTextAreaElement>());
  const setRows = (next: (now: Row[]) => Row[]) =>
    onChange((now) => ({ ...now, rows: next(now.rows) }));
  const setFields = (next: (now: Field[]) => Field[]) =>
    onChange((now) => ({ ...now, fields: next(now.fields) }));
  // 누른 단추가 사라지거나 꺼질 때 다음에 쓸 곳으로 초점을 옮긴다.
  const focusLater = (...ids: string[]) =>
    requestAnimationFrame(() => {
      for (const id of ids) {
        const target = document.getElementById(id);
        if (target instanceof HTMLButtonElement && target.disabled) continue;
        if (target) return target.focus();
      }
    });
  const edit = (key: number, patch: Partial<Clause>) =>
    setRows((now) => now.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const move = (index: number, by: 1 | -1) => {
    setNews(`${rows[index].title}: 제${index + by + 1}조로 옮겼습니다.`);
    const { key } = rows[index];
    focusLater(...(by === 1 ? [`down-${key}`, `up-${key}`] : [`up-${key}`, `down-${key}`]));
    setRows((now) => {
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
  const patchField = (target: string, patch: Partial<Field>) =>
    setFields((now) => now.map((f) => (f.name === target ? { ...f, ...patch } : f)));
  const closeForm = () => {
    setForm(NEW_FIELD);
    setEditing(null);
    setFieldError("");
  };
  const openForm = (field: Field) => {
    setEditing(field.name);
    setFieldError("");
    setForm({
      name: field.name,
      type: field.type,
      required: field.required,
      options: field.options?.join(", ") ?? "",
      after: field.after ?? "",
    });
    focusLater("new-name");
  };
  const saveField = () => {
    const name = form.name.trim();
    const options = form.options
      .split(",")
      .map((option) => option.trim())
      .filter(Boolean);
    const taken = [...system, ...fillable(content, kind).map((f) => f.name)] as string[];
    const error =
      !name || /[{}]/.test(name)
        ? "칸 이름을 중괄호 없이 적으세요."
        : name !== editing && taken.includes(name)
          ? "같은 이름의 칸이 이미 있습니다."
          : form.type === "choice" &&
              (options.length < 2 ||
                options.length > LIMITS.options ||
                new Set(options).size !== options.length)
            ? `서로 다른 선택 항목을 쉼표로 나눠 2~${LIMITS.options}개 적으세요.`
            : "";
    setFieldError(error);
    if (error) return;
    const before = fields.find((f) => f.name === editing);
    const keepValue =
      before?.type === form.type &&
      (form.type !== "choice" || !before.value || options.includes(before.value));
    const field: Field = {
      name,
      type: form.type,
      required: before?.required ?? form.required,
      value: before && keepValue ? before.value : "",
      ...(before?.hint && { hint: before.hint }),
      ...(form.type === "choice" && { options }),
      ...(form.type === "date" && form.after && { after: form.after }),
    };
    if (before) {
      onChange((now) => ({
        // 본문과 날짜 조건에 쓰인 이름도 함께 바꾼다.
        rows: now.rows.map((row) => ({
          ...row,
          text: row.text.replaceAll(`{${before.name}}`, () => `{${name}}`),
        })),
        fields: now.fields.map((f) => {
          if (f.name === before.name) return field;
          if (f.after !== before.name) return f;
          const { after: _, ...rest } = f;
          return form.type === "date" ? { ...rest, after: name } : rest;
        }),
      }));
      onFieldEdit?.({ from: before.name, field, sameType: before.type === form.type });
      setNews(`${name} 칸을 고쳤습니다.`);
    } else {
      setFields((now) => [...now, field]);
      setNews(`${name} 칸을 만들었습니다. 조항의 칸 넣기로 본문에 넣으세요.`);
    }
    closeForm();
    focusLater("new-name");
  };
  const removeField = (target: string) => {
    setNews(`${target} 칸을 지웠습니다.`);
    onFieldEdit?.({ from: target, field: null, sameType: false });
    if (editing === target) closeForm();
    focusLater("new-name");
    setFields((now) =>
      now
        .filter((f) => f.name !== target)
        .map(({ after, ...f }) => (after && after !== target ? { ...f, after } : f)),
    );
  };
  const locked = lockedFields(rows);
  const used = new Set(rows.flatMap((row) => tokensOf(row.text)));
  return (
    <>
      {rows.map((row, index) => (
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
              system={system}
              label={`제${index + 1}조에 넣을 칸`}
              fields={fillable(content, kind).map((f) => f.name)}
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
              disabled={index === rows.length - 1}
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
                  setNews(`${row.title || "조항"}: 지웠습니다.`);
                  const near = rows[index + 1] ?? rows[index - 1];
                  if (near) focusLater(`title-${near.key}`);
                  setRows((now) => now.filter((clause) => clause.key !== row.key));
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
          disabled={rows.length >= LIMITS.clauses}
          onClick={() => {
            const key = Math.max(-1, ...rows.map((row) => row.key)) + 1;
            setNews(`제${rows.length + 1}조를 더했습니다. 제목과 내용을 적으세요.`);
            setRows((now) => [...now, { topic: null, title: "", text: "", key }]);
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
          {defaults
            ? "기본값을 적어 두면 새 계약에 미리 채워집니다."
            : "값은 ‘칸 채우기’에서 적습니다."}
          {!isSoloKind(kind) && " 회사 서명자 직함은 항상 있습니다."}
        </p>
        {fields.map((field, index) => (
          <div key={field.name} className="contract-field">
            {defaults ? (
              <FieldInput
                id={`default-${index}`}
                label={`${field.name} · ${FIELD_TYPES[field.type]} · 기본값`}
                field={field}
                value={field.value}
                onChange={(value) => patchField(field.name, { value })}
              />
            ) : (
              <strong>
                {field.name} · {FIELD_TYPES[field.type]}
              </strong>
            )}
            <div className="actions">
              <label className="contract-person">
                <input
                  type="checkbox"
                  checked={field.required}
                  disabled={field.required && locked.has(field.name)}
                  onChange={(event) => patchField(field.name, { required: event.target.checked })}
                />
                꼭 채워야 함
              </label>
              <button
                type="button"
                className="secondary"
                aria-label={`${field.name} 칸 고치기`}
                onClick={() => openForm(field)}
              >
                칸 고치기
              </button>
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
          본문에서 쓰는 칸은 지울 수 없습니다. 본문에서 먼저 빼세요. 꼭 있어야 하는 조항에 넣은 칸은
          항상 채워야 합니다.
        </p>
      </fieldset>
      <fieldset className="panel">
        <legend>{editing ? `칸 고치기: ${editing}` : "새 칸 만들기"}</legend>
        <div className="field">
          <label htmlFor="new-name">칸 이름</label>
          <input
            id="new-name"
            value={form.name}
            maxLength={LIMITS.name}
            autoComplete="off"
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="new-type">종류</label>
          <select
            id="new-type"
            value={form.type}
            onChange={(event) => setForm({ ...form, type: event.target.value as FieldType })}
          >
            {Object.entries(FIELD_TYPES).map(([type, label]) => (
              <option key={type} value={type}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {form.type === "date" && (
          <div className="field">
            <label htmlFor="new-after">이 날짜보다 앞설 수 없음</label>
            <select
              id="new-after"
              value={form.after}
              onChange={(event) => setForm({ ...form, after: event.target.value })}
            >
              <option value="">제한 없음</option>
              {fields
                .filter((f) => f.type === "date" && f.name !== editing)
                .map((f) => (
                  <option key={f.name}>{f.name}</option>
                ))}
            </select>
            <p className="hint">계약 종료일처럼 끝나는 날이면 시작일을 고르세요.</p>
          </div>
        )}
        {form.type === "choice" && (
          <div className="field">
            <label htmlFor="new-options">선택 항목 (쉼표로 구분)</label>
            <input
              id="new-options"
              value={form.options}
              autoComplete="off"
              onChange={(event) => setForm({ ...form, options: event.target.value })}
            />
          </div>
        )}
        {fieldError && (
          <p className="error" role="alert">
            {fieldError}
          </p>
        )}
        <div className="actions">
          <button
            type="button"
            className="secondary"
            disabled={!editing && fields.length >= LIMITS.fields}
            onClick={saveField}
          >
            {editing ? "고친 내용 적용" : "칸 만들기"}
          </button>
          {editing && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                closeForm();
                focusLater("new-name");
              }}
            >
              취소
            </button>
          )}
        </div>
        <p className="hint">
          {editing
            ? "이름을 바꾸면 본문에 넣은 칸도 함께 바뀝니다. 종류를 바꾸면 적어 둔 값은 지워집니다."
            : "만든 뒤 조항의 ‘칸 넣기’로 본문에 넣으세요."}
        </p>
      </fieldset>
    </>
  );
}
