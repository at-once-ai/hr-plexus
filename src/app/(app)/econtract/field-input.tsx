"use client";

import { displayValue, type Field, LENGTH } from "@/modules/econtract/client";

// 변동 칸 하나의 입력. 계약 작성과 서식의 기본값 입력이 함께 쓴다.
export function FieldInput({
  id,
  label,
  field,
  value,
  onChange,
}: {
  id: string;
  label: string;
  field: Field;
  value: string;
  onChange: (value: string) => void;
}) {
  const hint =
    field.type === "money"
      ? value
        ? displayValue("money", value)
        : "숫자만 입력하세요."
      : (field.hint ?? "");
  const props = {
    id,
    value,
    autoComplete: "off",
    "aria-describedby": hint ? `${id}-hint` : undefined,
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {field.type === "long" ? (
        <textarea
          {...props}
          rows={3}
          maxLength={LENGTH.long}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : field.type === "choice" ? (
        <select {...props} onChange={(event) => onChange(event.target.value)}>
          <option value="">고르세요</option>
          {field.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : field.type === "money" ? (
        <input
          {...props}
          inputMode="numeric"
          maxLength={17}
          onChange={(event) =>
            onChange(event.target.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 13))
          }
        />
      ) : (
        <input
          {...props}
          type={field.type === "date" ? "date" : "text"}
          maxLength={field.type === "date" ? undefined : LENGTH.text}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {hint && (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
    </div>
  );
}
