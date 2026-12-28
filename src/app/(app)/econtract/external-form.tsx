"use client";

import {
  EXTERNAL_CHANNELS,
  EXTERNAL_TYPES,
  type External,
  type ExternalChannel,
} from "@/modules/econtract/client";

export type ExternalDraft = {
  type: External["type"];
  company: string;
  bizNo: string;
  representative: string;
  name: string;
  email: string;
  phone: string;
  channel: ExternalChannel;
};
export const BLANK_EXTERNAL: ExternalDraft = {
  type: "person",
  company: "",
  bizNo: "",
  representative: "",
  name: "",
  email: "",
  phone: "",
  channel: "email",
};
type Key = Exclude<keyof ExternalDraft, "type" | "channel">;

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
      {field(
        "email",
        "이메일",
        254,
        { type: "email" },
        value.channel === "kakao"
          ? "완료된 서명본 PDF를 보낼 주소입니다. 서명 요청은 카카오톡으로 보냅니다."
          : "서명 링크와 완료된 서명본 PDF를 받을 주소입니다.",
      )}
      {field(
        "phone",
        "휴대폰",
        20,
        { inputMode: "tel" },
        value.channel === "email"
          ? "본인 확인에 씁니다. 틀리면 상대방이 계약서를 열 수 없습니다."
          : "본인 확인과 카카오톡 알림톡 발송에 씁니다. 틀리면 상대방이 계약서를 열 수 없습니다.",
      )}
      <fieldset>
        <legend>안내 방법</legend>
        <div>
          {(Object.entries(EXTERNAL_CHANNELS) as [ExternalChannel, string][]).map(
            ([channel, label]) => (
              <label key={channel} className="contract-person">
                <input
                  type="radio"
                  name="external-channel"
                  checked={value.channel === channel}
                  onChange={() => onChange({ ...value, channel })}
                />
                {label}
              </label>
            ),
          )}
        </div>
        <p className="hint">
          완료된 서명본 PDF는 메일로 항상 보냅니다. 카카오톡을 고르면 알림톡(보내지 못하면 문자)으로
          안내하며, 알림에는 회사명과 계약 이름만 넣고 금액은 넣지 않습니다. 지금은 시험용이라
          실제로 보내지 않습니다.
        </p>
      </fieldset>
    </fieldset>
  );
}
