"use client";

import { type ReactNode, useState } from "react";
import { useTask } from "../client-task";

export type PersonOption = { id: string; label: string; disabled?: string };
export function PersonPicker<T extends PersonOption>({
  title,
  hint,
  inputLabel,
  minLength,
  load,
  onSelect,
  children,
}: {
  title: string;
  hint: string;
  inputLabel: string;
  minLength: number;
  load: (query: string) => Promise<{ rows: T[]; more: boolean }>;
  onSelect: (person: T) => void;
  children?: ReactNode;
}) {
  const { busy, run, notice } = useTask();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ rows: T[]; more: boolean } | null>(null);
  const [selected, setSelected] = useState<T | null>(null);
  const others = result?.rows.filter((row) => row.id !== selected?.id) ?? [];
  // 다시 검색해도 고른 사람은 목록 맨 위에 남긴다.
  const rows = selected ? [selected, ...others] : others;
  return (
    <form
      className="panel"
      aria-label={title}
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => setResult(await load(query)));
      }}
    >
      <h3>{title}</h3>
      <p className="muted">{hint}</p>
      <div className="contract-search">
        <label className="field">
          {inputLabel}
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            minLength={minLength}
            maxLength={254}
            required={minLength > 0}
            autoComplete="off"
          />
        </label>
        <button type="submit" className="secondary" disabled={busy}>
          검색
        </button>
      </div>
      {notice}
      {rows.length > 0 && (
        <fieldset>
          <legend>{title} 선택</legend>
          {rows.map((row) => (
            <label key={row.id} className="contract-person">
              <input
                type="radio"
                name="person"
                checked={selected?.id === row.id}
                disabled={Boolean(row.disabled)}
                onChange={() => {
                  setSelected(row);
                  onSelect(row);
                }}
              />
              {row.label}
              {row.disabled && ` · ${row.disabled}`}
            </label>
          ))}
        </fieldset>
      )}
      <p role="status" className="hint">
        {result &&
          (result.rows.length === 0
            ? "검색 결과가 없습니다."
            : result.more
              ? `${result.rows.length}명만 표시했습니다. 이름이나 사번으로 좁혀 검색하세요.`
              : `${result.rows.length}명을 찾았습니다.`)}
      </p>
      {children}
    </form>
  );
}
