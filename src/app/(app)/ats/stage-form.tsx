"use client";

import { useState } from "react";
import { FIXED_STAGES, STAGE_KINDS, STAGE_LIMITS, type StageKind } from "@/modules/ats/client";
import { stagesAction } from "./actions";
import { Result, useAtsForm } from "./forms";

type Saved = { id: string; name: string; kind: StageKind; count: number; used: boolean };
type Row = Saved & { key: string };

export function StageForm({
  postingId,
  version,
  stages,
}: {
  postingId: string;
  version: number;
  stages: Saved[];
}) {
  const { state, pending, form } = useAtsForm(stagesAction);
  return (
    <form {...form} className="stage-form">
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="version" value={version} />
      {/* 저장하면 저장된 값으로 다시 그리고, 결과 안내는 남긴다. */}
      <StageRows key={version} stages={stages} />
      <Result state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "저장 중…" : "전형 단계 저장"}
      </button>
    </form>
  );
}

function StageRows({ stages }: { stages: Saved[] }) {
  const [rows, setRows] = useState<Row[]>(() => stages.map((s) => ({ ...s, key: s.id })));
  const [added, setAdded] = useState(0);
  const [drag, setDrag] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const interviews = rows.filter((r) => r.kind === "interview").length;
  const change = (key: string, next: Partial<Row>) =>
    setRows(rows.map((r) => (r.key === key ? { ...r, ...next } : r)));
  const shift = (key: string, to: number) => {
    const row = rows.find((r) => r.key === key);
    if (!row || to < 0 || to >= rows.length || rows[to].key === key) return;
    const rest = rows.filter((r) => r.key !== key);
    setRows([...rest.slice(0, to), row, ...rest.slice(to)]);
    setSaid(`${row.name || "새 단계"}: ${to + 1}번째`);
  };
  const add = () => {
    const kind: StageKind = interviews < STAGE_LIMITS.interviews ? "interview" : "other";
    setRows([...rows, { key: `new-${added}`, id: "", name: "", kind, count: 0, used: false }]);
    setAdded(added + 1);
  };
  return (
    <>
      <ol className="stage-rows">
        <li className="fixed">
          <strong>{FIXED_STAGES.new}</strong> <span className="muted">늘 처음입니다</span>
        </li>
        {rows.map((row, i) => {
          const label = row.name.trim() || `${i + 1}번째 단계`;
          return (
            <li
              key={row.key}
              data-dragged={drag === row.key ? "" : undefined}
              onDragOver={(e) => {
                if (!drag) return;
                e.preventDefault();
                shift(drag, i);
              }}
              onDrop={(e) => e.preventDefault()}
            >
              <input type="hidden" name="stageId" value={row.id} />
              {/* 글자를 고를 수 있게 손잡이만 끈다. 키보드는 위·아래 단추를 쓴다. */}
              <span
                className="grip"
                aria-hidden="true"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", label);
                  setDrag(row.key);
                }}
                onDragEnd={() => setDrag(null)}
              >
                ⠿
              </span>
              <label>
                <span className="visually-hidden">{i + 1}번째 단계 이름</span>
                <input
                  type="text"
                  name="stageName"
                  required
                  maxLength={STAGE_LIMITS.name}
                  value={row.name}
                  onChange={(e) => change(row.key, { name: e.target.value })}
                  placeholder="예: 1차 실무면접"
                />
              </label>
              <label>
                <span className="visually-hidden">{label} 종류</span>
                <select
                  name={row.used ? undefined : "stageKind"}
                  disabled={row.used}
                  value={row.kind}
                  onChange={(e) => change(row.key, { kind: e.target.value as StageKind })}
                >
                  {Object.entries(STAGE_KINDS).map(([value, text]) => (
                    <option
                      key={value}
                      value={value}
                      disabled={
                        value === "interview" &&
                        row.kind !== "interview" &&
                        interviews >= STAGE_LIMITS.interviews
                      }
                    >
                      {text}
                    </option>
                  ))}
                </select>
                {row.used ? <input type="hidden" name="stageKind" value={row.kind} /> : null}
              </label>
              <span className="muted">{row.count > 0 ? `지원자 ${row.count}명` : ""}</span>
              <span className="row-tools">
                <button
                  type="button"
                  className="secondary small"
                  aria-label={`${label} 위로`}
                  disabled={i === 0}
                  onClick={() => shift(row.key, i - 1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="secondary small"
                  aria-label={`${label} 아래로`}
                  disabled={i === rows.length - 1}
                  onClick={() => shift(row.key, i + 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="secondary small"
                  aria-label={`${label} 지우기`}
                  disabled={row.count > 0 || rows.length === 1}
                  onClick={() => setRows(rows.filter((r) => r.key !== row.key))}
                >
                  지우기
                </button>
              </span>
            </li>
          );
        })}
        <li className="fixed">
          <strong>{FIXED_STAGES.passed}</strong> <span className="muted">늘 마지막입니다</span>
        </li>
      </ol>
      <p className="visually-hidden" role="status">
        {said}
      </p>
      {rows.length < STAGE_LIMITS.count ? (
        <button type="button" className="secondary" onClick={add}>
          단계 더하기
        </button>
      ) : (
        <p className="field-help">접수와 합격 사이에 {STAGE_LIMITS.count}개까지 둘 수 있습니다.</p>
      )}
      <p className="field-help">
        손잡이(⠿)를 끌거나 화살표로 순서를 바꿉니다. 지원자가 있는 단계는 지울 수 없습니다. 지원자가
        거쳐 갔거나 면접관을 배정한 단계는 이름과 순서만 고칠 수 있고, 지워도 지난 기록은 남습니다.
        합격은 마지막 단계에서만 정합니다.
      </p>
    </>
  );
}
