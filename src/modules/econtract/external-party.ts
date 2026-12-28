import { isExternalKind, type Kind, type SystemValues } from "./content";
import { ContractError } from "./terms";

// 회사 계정이 없는 계약 상대방(W3). 화면과 서버가 같은 규칙을 쓴다. 주민등록번호는 받지 않는다.
// unverified: 저장된 인사기록의 키 누락·복호화 오류 등으로 대조할 수 없는 상태(fail-closed 보류).
export type KakaoPhoneCheck = "matched" | "mismatch" | "unregistered" | "unverified";
// 직원이 적은 카카오톡 번호와 인사기록카드(basic.phone) 대조 결과(PRD 5.8 v1.30.85).
export function compareKakaoPhone(
  kakaoPhone: string,
  hrisPhoneDigits: string | null,
): KakaoPhoneCheck {
  if (!hrisPhoneDigits) return "unregistered";
  return phoneDigits(kakaoPhone) === phoneDigits(hrisPhoneDigits) ? "matched" : "mismatch";
}
// 서명 당시 또는 현재 인사기록과 불일치하거나 대조 오류(unverified)이면 자동 발송을 보류한다(fail-closed).
// 서명 당시 불일치·오류였더라도 HR이 확인 후 인사기록과 일치하게 되면 보류가 풀린다.
export function isKakaoPhoneHeld(recorded: KakaoPhoneCheck | undefined, live: KakaoPhoneCheck) {
  if (live === "mismatch" || live === "unverified") return true;
  if (live === "matched") return false;
  return recorded === "mismatch" || recorded === "unverified";
}
export type ExternalChannel = "email" | "kakao" | "both";
export const EXTERNAL_CHANNELS: Record<ExternalChannel, string> = {
  email: "메일만",
  kakao: "카카오톡(알림톡)",
  both: "메일과 카카오톡 둘 다",
};
type Contact = { name: string; email: string; phone: string; channel?: ExternalChannel };
export type External =
  | ({ type: "person" } & Contact)
  | ({ type: "company"; company: string; bizNo: string; representative: string } & Contact);
export const externalChannel = (external: Pick<External, "channel">): ExternalChannel =>
  external.channel ?? "email";
export const EXTERNAL_TYPES = { person: "개인", company: "법인·사업자" } as const;
export const IDENTITY_TRIES = 5;
export const LINK_MINUTES = 30;
export const DOWNLOAD_DAYS = 30;

const fail = (message: string): never => {
  throw new ContractError("INPUT", message);
};
const line = (value: unknown, label: string, max: number) => {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > max || /\p{Cc}/u.test(text))
    return fail(`${label}: ${max}자 이내로 입력하세요.`);
  return text;
};
export const digits = (value: unknown) =>
  typeof value === "string" ? value.replace(/[\s().-]/g, "") : "";
// 자동 완성이 넣는 +82 형식도 010으로 맞춘다.
const phoneDigits = (value: unknown) => digits(value).replace(/^\+820?/, "0");
export function parsePhone(value: unknown) {
  if (typeof value !== "string" || value.length > 30 || /\p{Cc}/u.test(value))
    return fail("휴대폰: 010으로 시작하는 번호를 입력하세요.");
  const phone = phoneDigits(value);
  return /^01[016789]\d{7,8}$/.test(phone)
    ? phone
    : fail("휴대폰: 010으로 시작하는 번호를 입력하세요.");
}
const parseExternalChannel = (value: unknown): ExternalChannel => {
  if (value === undefined) return "email";
  if (value === "email" || value === "kakao" || value === "both") return value;
  return fail("안내 방법: 메일, 카카오톡, 둘 다 중 하나를 고르세요.");
};

export function parseEmail(value: unknown) {
  const email = line(value, "이메일", 254);
  // 눈에 보이지 않는 글자나 비슷한 글자로 다른 주소처럼 보이지 않게 영문 주소만 받는다.
  return /^[\w%+'-]+(\.[\w%+'-]+)*@([a-z\d]([a-z\d-]*[a-z\d])?\.)+[a-z\d-]{2,}$/i.test(email)
    ? email
    : fail("이메일: name@example.com처럼 입력하세요.");
}

export function parseExternal(input: unknown): External {
  const v = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<
    string,
    unknown
  >;
  if (v.type !== "person" && v.type !== "company")
    return fail("상대방이 개인인지 법인인지 고르세요.");
  const contact = () => {
    const channel = parseExternalChannel(v.channel);
    return {
      name: line(v.name, "서명할 사람 이름", 80),
      email: parseEmail(v.email),
      phone: parsePhone(v.phone),
      ...(channel !== "email" ? { channel } : {}),
    };
  };
  if (v.type === "person") return { type: "person", ...contact() };
  const company = line(v.company, "상호", 100);
  const bizNo = digits(v.bizNo);
  if (!/^\d{10}$/.test(bizNo)) return fail("사업자등록번호: 숫자 10자리를 입력하세요.");
  return {
    type: "company",
    company,
    bizNo,
    representative: line(v.representative, "대표자", 80),
    ...contact(),
  };
}

export const showPhone = (phone: string) => phone.replace(/^(\d{3})(\d{3,4})(\d{4})$/, "$1-$2-$3");
export const showBizNo = (no: string) => no.replace(/^(\d{3})(\d{2})(\d{5})$/, "$1-$2-$3");
// 목록과 계약서에 보일 상대방 이름
export const externalLabel = (e: External) => (e.type === "company" ? e.company : e.name);
export const externalListName = (e: External) =>
  e.type === "company" ? `${e.company} (${e.name})` : e.name;

// 자동으로 채우는 칸. 임원임용계약서처럼 직원용 칸을 쓰는 서식도 외부인과 맺을 수 있다.
export function externalSystem(
  kind: Kind,
  external: External,
  company: string,
  signer: string,
): SystemValues {
  const own = { 회사명: company, "회사 서명자": signer };
  const none = "해당 없음";
  return isExternalKind(kind)
    ? {
        ...own,
        상대방: externalLabel(external),
        "상대방 구분":
          external.type === "company"
            ? `사업자등록번호 ${showBizNo(external.bizNo)}, 대표자 ${external.representative}`
            : EXTERNAL_TYPES.person,
        "상대방 서명자": external.name,
      }
    : { ...own, "직원 이름": external.name, 사번: none, 소속: none, 입사일: none };
}

// 시험용 본인 확인(W4). HR이 적은 이름·휴대폰과 비교할 뿐 실제 본인인증이 아니다.
export const sameIdentity = (external: External, input: { name: unknown; phone: unknown }) =>
  typeof input.name === "string" &&
  input.name.replace(/\s/g, "") === external.name.replace(/\s/g, "") &&
  phoneDigits(input.phone) === external.phone;
