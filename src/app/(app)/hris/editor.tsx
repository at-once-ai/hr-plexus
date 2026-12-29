"use client";

import { useState } from "react";
import {
  type CardRow,
  OPTIONS,
  SECTIONS,
  type Section,
  type Settings,
} from "@/modules/hris/client";
import { ActionForm } from "../settings/forms";
import { cardAction } from "./actions";

export function CardEditor({
  employee,
  section,
  version,
  initial,
  settings,
  hr,
}: {
  employee: string;
  section: Section;
  version: number;
  initial: CardRow[];
  settings: Settings;
  hr: boolean;
}) {
  const [rows, setRows] = useState<CardRow[]>(initial);
  const def = SECTIONS[section];
  const fields = Object.entries(def.fields).filter(([field]) => settings[`${section}.${field}`]);
  return (
    <ActionForm
      action={cardAction}
      submit={hr ? "수정 저장" : "변경 요청 제출"}
      // 양식이 비워져도 선택 칸 표시가 실제 보낼 값과 어긋나지 않게 다시 그린다.
      onReset={() => setRows((now) => [...now])}
      confirm={hr ? "변경 내용과 사유를 확인했습니다." : "현재 값은 담당 HR이 승인한 뒤 바뀝니다."}
    >
      <input type="hidden" name="action" value={hr ? "save" : "request"} />
      <input type="hidden" name="employee" value={employee} />
      <input type="hidden" name="section" value={section} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="rows" value={JSON.stringify(rows)} />
      {rows.map((row, index) => (
        <fieldset key={row.id}>
          <legend>
            {def.label} {index + 1}
          </legend>
          {fields.map(([field, label]) => {
            const change = (value: string) =>
              setRows(rows.map((r) => (r.id === row.id ? { ...r, [field]: value } : r)));
            const options = OPTIONS[`${section}.${field}`];
            return (
              <label key={field} htmlFor={`${section}-${row.id}-${field}`}>
                {label}
                {options ? (
                  <select
                    id={`${section}-${row.id}-${field}`}
                    value={row[field] ?? ""}
                    onChange={(e) => change(e.target.value)}
                  >
                    <option value="">선택 안 함</option>
                    {options.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={`${section}-${row.id}-${field}`}
                    type={
                      ["birthDate", "acquiredOn", "expiresOn"].includes(field)
                        ? "date"
                        : ["fromMonth", "toMonth"].includes(field)
                          ? "month"
                          : field === "phone"
                            ? "tel"
                            : field === "personalEmail"
                              ? "email"
                              : "text"
                    }
                    placeholder={
                      field === "phone"
                        ? "010-1234-5678"
                        : field === "emergencyContact"
                          ? "이름(관계) 010-0000-0000"
                          : undefined
                    }
                    value={row[field] ?? ""}
                    maxLength={
                      field === "personalEmail"
                        ? 254
                        : field === "duty" || field === "address"
                          ? 200
                          : 100
                    }
                    autoComplete="off"
                    onChange={(e) => change(e.target.value)}
                  />
                )}
              </label>
            );
          })}
          <button
            type="button"
            className="danger"
            onClick={() => setRows(rows.filter((r) => r.id !== row.id))}
          >
            행 제거
          </button>
        </fieldset>
      ))}
      {rows.length < (def.single ? 1 : 50) && (
        <button
          type="button"
          className="secondary"
          onClick={() => setRows([...rows, { id: crypto.randomUUID() }])}
        >
          행 추가
        </button>
      )}
      <label>
        변경 사유
        <textarea name="reason" required maxLength={2000} autoComplete="off" />
      </label>
      <p className="hint">
        주민등록번호·건강 정보 등 수집 대상이 아닌 정보는 이름이나 사유에 입력하지 마세요. 행 제거는
        현재 표시에서만 제외하며 이전 이력은 보존됩니다. 비워 둔 입력은 해당 값을 지웁니다.
      </p>
    </ActionForm>
  );
}
