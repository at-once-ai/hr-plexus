import { isCalendarDate } from "@/lib/input";

export const SECTIONS = {
  basic: {
    label: "기본 인적사항",
    single: true,
    identity: null,
    fields: {
      birthDate: "생년월일",
      sex: "성별",
      phone: "휴대폰 번호",
      address: "주소",
      personalEmail: "개인 이메일",
      emergencyContact: "비상연락처",
    },
  },
  education: {
    label: "학력",
    single: false,
    identity: "name",
    fields: {
      name: "학교명",
      course: "학위/과정",
      major: "전공",
      fromMonth: "시작월",
      toMonth: "종료월",
      state: "재학 상태",
    },
  },
  career: {
    label: "경력",
    single: false,
    identity: "name",
    fields: { name: "회사명", duty: "부서/직무", fromMonth: "시작월", toMonth: "종료월" },
  },
  certificate: {
    label: "자격",
    single: false,
    identity: "name",
    fields: { name: "자격명", issuer: "발급기관", acquiredOn: "취득일", expiresOn: "만료일" },
  },
  family: {
    label: "가족",
    single: false,
    identity: "name",
    fields: { relation: "관계", name: "이름" },
  },
  bank: {
    label: "계좌",
    single: true,
    identity: "bankName",
    fields: { bankName: "은행명", number: "계좌번호", holder: "예금주" },
  },
} as const;
export type Section = keyof typeof SECTIONS;
export type CardRow = { id: string; [key: string]: string };
export type Settings = Record<string, boolean>;
export const FIELD_KEYS = Object.entries(SECTIONS).flatMap(([section, value]) =>
  Object.keys(value.fields).map((field) => `${section}.${field}`),
);
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 기본 인적사항 중 연락처·주소 등 민감 항목은 계좌·가족과 같이 기본 마스킹한다(PRD 5.1 v1.30.85).
export const BASIC_SENSITIVE_FIELDS = [
  "phone",
  "address",
  "personalEmail",
  "emergencyContact",
] as const;
export function sectionNeedsReveal(section: Section, settings: Settings) {
  if (section === "family" || section === "bank") return true;
  if (section === "basic")
    return BASIC_SENSITIVE_FIELDS.some((field) => settings[`basic.${field}`]);
  return false;
}
export function normalizePhoneDigits(value: string) {
  return value.replace(/[\s().-]/g, "").replace(/^\+820?/, "0");
}
const formatPhone = (digits: string) => digits.replace(/^(\d{3})(\d{3,4})(\d{4})$/, "$1-$2-$3");
const EMAIL = /^[\w%+'-]+(\.[\w%+'-]+)*@([a-z\d]([a-z\d-]*[a-z\d])?\.)+[a-z\d-]{2,}$/i;
export const OPTIONS: Record<string, readonly string[]> = {
  "basic.sex": ["남성", "여성", "응답하지 않음"],
  "education.state": ["재학", "휴학", "졸업", "중퇴", "수료"],
  "family.relation": ["배우자", "자녀", "부모", "기타"],
};
export class CardError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CardError";
  }
}
export function sectionOf(value: unknown): Section {
  if (typeof value !== "string" || !Object.hasOwn(SECTIONS, value))
    throw new CardError("INPUT", "정보 구역을 확인하세요.");
  return value as Section;
}
export function editable(settings: Settings, section: Section) {
  const def = SECTIONS[section];
  return (
    Object.keys(def.fields).some((f) => settings[`${section}.${f}`]) &&
    (!def.identity || !!settings[`${section}.${def.identity}`])
  );
}
export function reasonOf(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 2000)
    throw new CardError("INPUT", "사유는 1~2,000자로 입력하세요.");
  return value.trim();
}
export function versionOf(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 1000000000)
    throw new CardError("INPUT", "버전을 확인하세요.");
  return value as number;
}

// 화면에서 빠진 필드는 유지하고, 명시적인 빈칸만 지운다. 삭제된 행은 이전 버전에 보존한다.
export function mergeRows(
  section: Section,
  input: unknown,
  previous: CardRow[],
  settings: Settings,
  today: string,
): CardRow[] {
  if (!editable(settings, section))
    throw new CardError("DISABLED", "식별 필드를 포함해 수집 항목을 먼저 켜세요.");
  if (!Array.isArray(input) || input.length > (SECTIONS[section].single ? 1 : 50))
    throw new CardError("INPUT", "입력 행 수를 확인하세요.");
  const ids = new Set<string>();
  return input.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new CardError("INPUT", "입력 내용을 확인하세요.");
    const fields = SECTIONS[section].fields;
    for (const key of Object.keys(raw))
      if (key !== "id" && !Object.hasOwn(fields, key))
        throw new CardError("INPUT", "허용되지 않은 항목입니다.");
    const id = raw.id ?? crypto.randomUUID();
    if (typeof id !== "string" || !UUID.test(id) || ids.has(id))
      throw new CardError("INPUT", "행 식별자를 확인하세요.");
    ids.add(id);
    const old = previous.find((r) => r.id === id);
    const row: CardRow = { ...old, id };
    for (const [field, label] of Object.entries(fields)) {
      if (!Object.hasOwn(raw, field)) continue;
      if (!settings[`${section}.${field}`])
        throw new CardError("DISABLED", "수집하지 않는 항목은 수정할 수 없습니다.");
      const value = raw[field];
      const maxLen =
        field === "personalEmail" ? 254 : field === "duty" || field === "address" ? 200 : 100;
      if (typeof value !== "string" || value.length > maxLen)
        throw new CardError("INPUT", `${label}의 글자 수를 확인하세요.`);
      let text = value.trim();
      if (text && /\p{Cc}/u.test(text))
        throw new CardError("INPUT", `${label}에 사용할 수 없는 문자가 있습니다.`);
      if (text && field === "number") {
        if (!/^[0-9-]+$/.test(text))
          throw new CardError("INPUT", "계좌번호는 숫자와 하이픈만 입력하세요.");
        text = text.replaceAll("-", "");
        if (!text || text.length > 30)
          throw new CardError("INPUT", "계좌번호는 30자리 이내로 입력하세요.");
      }
      if (text && field === "phone") {
        const digits = normalizePhoneDigits(text);
        if (!/^01[016789]\d{7,8}$/.test(digits))
          throw new CardError("INPUT", "휴대폰 번호는 010으로 시작하는 번호로 입력하세요.");
        text = formatPhone(digits);
      }
      if (text && field === "personalEmail" && !EMAIL.test(text))
        throw new CardError("INPUT", "개인 이메일은 name@example.com 형식으로 입력하세요.");
      if (text && OPTIONS[`${section}.${field}`] && !OPTIONS[`${section}.${field}`].includes(text))
        throw new CardError("INPUT", `${label}을 목록에서 고르세요.`);
      if (text && ["birthDate", "acquiredOn", "expiresOn"].includes(field) && !isCalendarDate(text))
        throw new CardError("INPUT", `${label}은 실제 달력 날짜여야 합니다.`);
      if (
        text &&
        ["fromMonth", "toMonth"].includes(field) &&
        !/^(?!0000)[0-9]{4}-(0[1-9]|1[0-2])$/.test(text)
      )
        throw new CardError("INPUT", `${label}은 연도-월로 입력하세요.`);
      if (field === "birthDate" && text > today)
        throw new CardError("INPUT", "생년월일은 미래일 수 없습니다.");
      if (text) row[field] = text;
      else delete row[field];
    }
    const identity = SECTIONS[section].identity;
    if (identity && !row[identity])
      throw new CardError("INPUT", "행의 이름을 입력하거나 행을 제거하세요.");
    if (row.fromMonth && row.toMonth && row.fromMonth > row.toMonth)
      throw new CardError("INPUT", "종료월은 시작월 이후여야 합니다.");
    if (row.acquiredOn && row.expiresOn && row.acquiredOn > row.expiresOn)
      throw new CardError("INPUT", "만료일은 취득일 이후여야 합니다.");
    return row;
  });
}

export function visibleRows(section: Section, rows: CardRow[], settings: Settings, reveal = false) {
  return rows.map((row) => {
    const result: CardRow = { id: row.id };
    for (const field of Object.keys(SECTIONS[section].fields)) {
      if (!settings[`${section}.${field}`] || !row[field]) continue;
      const masked =
        (section === "family" && field === "name") ||
        (section === "bank" && field === "number") ||
        (section === "basic" && (BASIC_SENSITIVE_FIELDS as readonly string[]).includes(field));
      result[field] = !reveal && masked ? "••••" : row[field];
    }
    return result;
  });
}
