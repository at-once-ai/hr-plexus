"use client";

import { EXTERNAL_TYPES, type External } from "@/modules/econtract/client";

export type ExternalDraft = {
  type: External["type"];
  company: string;
  bizNo: string;
  representative: string;
  name: string;
  email: string;
  phone: string;
};
export const BLANK_EXTERNAL: ExternalDraft = {
  type: "person",
  company: "",
  bizNo: "",
  representative: "",
  name: "",
  email: "",
  phone: "",
};
type Key = Exclude<keyof ExternalDraft, "type">;

// 회사 계정이 없는 계약 상대방의 정보(W3)
export function ExternalForm({
  value,
  personOnly,
  onChange,
}: {
  // 임원임용은 개인과만 맺는다.
  personOnly: boolean;
  value: ExternalDraft;
  onChange: (next: ExternalDraft) => void;
}) {
  const field = (key: Key, label: string, max: number, props: object = {}, hint = "") => (
    <div className="field">
      <label htmlFor={`external-${key}`}>{label}</label>
      <input
        id={`external-${key}`}
        value={value[key]}
        maxLength={max}
        autoComplete="off"
        aria-describedby={hint ? `external-${key}-hint` : undefined}
        onChange={(event) => onChange({ ...value, [key]: event.target.value })}
        {...props}
      />
      {hint && (
        <p className="hint" id={`external-${key}-hint`}>
          {hint}
        </p>
      )}
    </div>
  );
  return (
    <fieldset className="panel external-form">
      <legend>계약 상대방 (외부인)</legend>
      <p className="muted">
        회사 계정이 없는 사람입니다. 사원으로 등록되지 않습니다. 주민등록번호는 어디에도 적지
        마세요.
      </p>
      {!personOnly && (
        <div>
          {Object.entries(EXTERNAL_TYPES).map(([type, label]) => (
            <label key={type} className="contract-person">
              <input
                type="radio"
                name="external-type"
                checked={value.type === type}
                onChange={() => onChange({ ...value, type: type as External["type"] })}
              />
              {label}
            </label>
          ))}
        </div>
      )}
      {value.type === "company" && (
        <>
          {field("company", "상호", 100)}
          {field("bizNo", "사업자등록번호", 12, { inputMode: "numeric" }, "숫자 10자리")}
          {field("representative", "대표자", 80)}
        </>
      )}
      {field("name", value.type === "company" ? "서명할 사람 이름" : "이름", 80)}
      {field("email", "이메일", 254, { type: "email" }, "서명 링크를 받을 주소입니다.")}
      {field(
        "phone",
        "휴대폰",
        20,
        { inputMode: "tel" },
        "본인 확인에 씁니다. 틀리면 상대방이 계약서를 열 수 없습니다.",
      )}
    </fieldset>
  );
}
