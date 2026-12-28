import { isCalendarDate } from "@/lib/input";
import { ContractError } from "./terms";

// 서식 본문과 변동 칸의 규칙. 화면과 서버가 같은 판정을 쓴다. DB·키를 다루는 코드는 넣지 않는다.
export type FieldType = "text" | "long" | "date" | "money" | "choice";
export type Field = {
  name: string;
  type: FieldType;
  required: boolean;
  // 새 계약에 미리 채울 값
  value: string;
  options?: string[];
  // 이 날짜 칸보다 앞설 수 없다.
  after?: string;
  hint?: string;
};
export type Clause = { topic: Topic | null; title: string; text: string };
export type Content = { clauses: Clause[]; fields: Field[] };
export type Filled = { values: Record<string, string>; confirmed: boolean };

export const FIELD_TYPES: Record<FieldType, string> = {
  text: "한 줄 글",
  long: "여러 줄 글",
  date: "날짜",
  money: "금액(원)",
  choice: "선택",
};
// 서식마다 꼭 있어야 하는 조항. 지울 수 없게만 하며 문구가 법에 맞는지는 판단하지 않는다.
export const TOPICS = {
  period: "계약 기간",
  place: "근무 장소와 업무",
  hours: "근로시간과 휴게",
  holiday: "휴일",
  leave: "연차유급휴가",
  wage: "임금",
  applied: "적용 기간",
  salary: "연봉과 지급",
  office: "직위와 위임 업무",
  term: "임기",
  pay: "보수",
  severance: "퇴직금",
  conflict: "겸직과 경업",
  removal: "해임과 사임",
  work: "위탁 업무",
  delivery: "결과물과 납기",
  engagement: "계약 기간",
  fee: "대금과 지급",
  inspection: "검수와 수정",
  rights: "결과물의 권리",
  scope: "용역 범위",
  subcontract: "재위탁",
  secrecy: "비밀 유지",
  damages: "손해배상",
  termination: "해지",
  offering: "서비스 내용",
  support: "장애와 지원",
  data: "자료와 개인정보",
  confidential: "비밀정보의 범위와 목적",
  duty: "비밀 유지 의무",
  returning: "자료의 반환과 폐기",
  // 비밀유지서약서(C1)
  pledge_scope: "비밀정보의 범위",
  pledge_duty: "비밀 유지 의무",
  pledge_return: "자료 반환과 책임",
  // 개인정보·성과 DB 동의서 필수 4요소(C3, 개인정보 보호법 제15조 제2항)
  consent_purpose: "수집·이용 목적",
  consent_items: "수집·이용 항목",
  consent_retention: "보유·이용 기간",
  consent_refusal: "거부할 권리와 불이익",
} as const;
export type Topic = keyof typeof TOPICS;
export type ConsentChoice = "agreed" | "declined";
export const CONSENT_CHOICE_NAMES: Record<ConsentChoice, string> = {
  agreed: "동의함",
  declined: "동의하지 않음",
};
export const CONSENT_HR_NOTICE =
  "급여, 인사발령, 평가처럼 근로계약을 지키는 데 필요한 정보는 동의 없이 처리할 수 있습니다. 동의서는 꼭 필요한 선택 항목에만 쓰세요. 주민등록번호와 민감정보(건강·노조·지문 등) 동의는 받지 않습니다.";
export const PERFORMANCE_DB_NOTICE =
  "성과 DB 기능은 아직 개발 중이며, 지금 동의하셔도 실제 수집을 시작하지 않습니다.";
export const KINDS = {
  employment: "근로계약서(정규직)",
  "fixed-term": "근로계약서(계약직)",
  salary: "연봉계약서",
  executive: "임원임용계약서",
  freelance: "프리랜서(업무위탁) 계약서",
  service: "용역계약서",
  "nda-pledge": "비밀유지서약서",
  "privacy-consent": "개인정보 수집·이용 동의서",
  "performance-db-consent": "성과 DB 수집 동의서",
  // 업무 계약. 이름 앞의 business-로 DB도 구역을 나눈다.
  "business-service": "서비스 이용(제공)계약서",
  "business-outsourcing": "업무 용역계약서",
  "business-nda": "비밀유지계약서",
  "business-upload": "올린 계약서(PDF)",
} as const;
export type Kind = keyof typeof KINDS;
// money와 period 조항에는 금액 칸과 날짜 칸이 꼭 있어야 한다. end는 끝나는 날이 필요한 서식이다.
// 금액이 없거나 기간이 없는 문서(서약서·동의서)는 null이다.
type Rule = { topics: Topic[]; money: Topic | null; period: Topic | null; end: boolean };
const CONSENT_TOPICS: Topic[] = [
  "consent_purpose",
  "consent_items",
  "consent_retention",
  "consent_refusal",
];
const OUTSOURCING: Rule = {
  topics: [
    "scope",
    "engagement",
    "fee",
    "inspection",
    "subcontract",
    "secrecy",
    "damages",
    "termination",
  ],
  money: "fee",
  period: "engagement",
  end: true,
};
const WORK: Topic[] = ["period", "place", "hours", "holiday", "leave", "wage"];
const RULES: Record<Kind, Rule> = {
  employment: { topics: WORK, money: "wage", period: "period", end: false },
  "fixed-term": { topics: WORK, money: "wage", period: "period", end: true },
  salary: { topics: ["applied", "salary"], money: "salary", period: "applied", end: true },
  executive: {
    topics: ["office", "term", "pay", "severance", "conflict", "removal"],
    money: "pay",
    period: "term",
    end: true,
  },
  freelance: {
    topics: ["work", "delivery", "engagement", "fee", "inspection", "rights", "termination"],
    money: "fee",
    period: "engagement",
    end: true,
  },
  service: OUTSOURCING,
  "nda-pledge": {
    topics: ["pledge_scope", "pledge_duty", "pledge_return"],
    money: null,
    period: null,
    end: false,
  },
  "privacy-consent": { topics: CONSENT_TOPICS, money: null, period: null, end: false },
  "performance-db-consent": { topics: CONSENT_TOPICS, money: null, period: null, end: false },
  "business-outsourcing": OUTSOURCING,
  "business-service": {
    topics: ["offering", "engagement", "fee", "support", "data", "termination"],
    money: "fee",
    period: "engagement",
    end: true,
  },
  "business-nda": {
    topics: ["confidential", "duty", "engagement", "returning"],
    money: null,
    period: "engagement",
    end: true,
  },
  // 올린 PDF에는 앱이 아는 조항이 없다. 서식으로 저장하거나 고를 수 없다.
  "business-upload": { topics: [], money: null, period: "engagement", end: true },
};
export const isKind = (value: unknown): value is Kind =>
  typeof value === "string" && Object.hasOwn(KINDS, value);

// 서버가 채우고 화면에서 고치지 못하는 칸
export const SYSTEM_FIELDS = [
  "회사명",
  "직원 이름",
  "사번",
  "소속",
  "입사일",
  "회사 서명자",
] as const;
const EXTERNAL_FIELDS = [
  "회사명",
  "상대방",
  "상대방 구분",
  "상대방 서명자",
  "회사 서명자",
] as const;
const SOLO_FIELDS = ["회사명", "직원 이름", "사번", "소속", "입사일"] as const;
export type SystemValues = Record<string, string>;
// 올린 PDF로 맺는 계약. 서식 목록에는 나오지 않는다.
export const UPLOAD_KIND = "business-upload" satisfies Kind;
export const TEMPLATE_KINDS = (Object.keys(KINDS) as Kind[]).filter((kind) => kind !== UPLOAD_KIND);
// 계약의 구역(X7). HR 계약과 업무 계약은 권한과 화면이 나뉜다.
export type Area = "hr" | "business";
// 업무 계약 권한(X8). 작성자는 자기가 쓴 계약만, 관리자는 전체를 본다.
export const ACCESS_LEVELS = { author: "작성자", manager: "관리자" } as const;
export type AccessLevel = keyof typeof ACCESS_LEVELS;
export const areaOf = (kind: Kind): Area => (kind.startsWith("business-") ? "business" : "hr");
export const BASE: Record<Area, string> = { hr: "/econtract", business: "/business-contracts" };
// 직원 혼자 서명하는 문서(C1·C2): 비밀유지서약서, 개인정보 수집·이용 동의서, 성과 DB 수집 동의서.
export const isSoloKind = (kind: Kind) =>
  kind === "nda-pledge" || kind === "privacy-consent" || kind === "performance-db-consent";
// 동의함 / 동의하지 않음 선택이 있는 동의서(C4). 비밀유지서약서에는 없다.
export const isConsentKind = (kind: Kind) =>
  kind === "privacy-consent" || kind === "performance-db-consent";
export const isPerformanceDbKind = (kind: Kind) => kind === "performance-db-consent";
// 계약 상대(X1). 프리랜서·용역은 외부인만, 임원임용은 둘 다, 나머지는 직원만이다.
// 업무 계약은 외부인하고만 맺는다(Z5). 서약서·동의서는 직원 전용이다.
export const isExternalKind = (kind: Kind) =>
  kind === "freelance" || kind === "service" || areaOf(kind) === "business";
export const allowsExternal = (kind: Kind) => isExternalKind(kind) || kind === "executive";
export const systemFields = (kind: Kind): readonly string[] =>
  isSoloKind(kind) ? SOLO_FIELDS : isExternalKind(kind) ? EXTERNAL_FIELDS : SYSTEM_FIELDS;
export const SIGNER_TITLE = "회사 서명자 직함";
const TITLE: Field = {
  name: SIGNER_TITLE,
  type: "text",
  required: true,
  value: "",
  hint: "예: 대표이사",
};
export const CONFIRM = "금액 확인";
export const LIMITS = { clauses: 40, fields: 40, title: 60, text: 3000, name: 30, options: 10 };
export const LENGTH = { text: 200, long: 2000 };
const TOKEN = /\{([^{}]*)\}/g;

const fail = (message: string): never => {
  throw new ContractError("INPUT", message);
};
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const object = (value: unknown, allowed: string[], label: string) => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail(`${label} 확인하세요.`);
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    return fail(`${label} 확인하세요. 지원하지 않는 내용이 있습니다.`);
  return value as Record<string, unknown>;
};
const hasControl = (text: string, lines: boolean) =>
  Array.from(text).some((char) => {
    const code = char.charCodeAt(0);
    return code === 127 || (code < 32 && !(lines && [9, 10, 13].includes(code)));
  });
const plain = (value: unknown, label: string, max: number, lines = false) => {
  if (typeof value !== "string" || value.trim().length > max || hasControl(value, lines))
    return fail(`${label}: ${max}자 이내로 입력하세요.`);
  return value.trim();
};

// 계약마다 채우는 칸. 회사 서명자가 있는 계약은 직함이 꼭 필요하고, 직원 단독 문서(C2)에는 없다.
export const fillable = (content: Content, kind?: Kind): Field[] =>
  kind && isSoloKind(kind) ? content.fields : [TITLE, ...content.fields];
export const hasMoney = (content: Content) => content.fields.some((f) => f.type === "money");
export const tokensOf = (text: string) => [...text.matchAll(TOKEN)].map((match) => match[1]);

function fieldValue(field: Field, value: unknown): string {
  const { name, type } = field;
  const text = plain(value, name, type === "long" ? LENGTH.long : LENGTH.text, type === "long");
  if (!text) return "";
  if (type === "date" && !isCalendarDate(text)) return fail(`${name}: 실제 날짜로 입력하세요.`);
  if (type === "money" && (!/^[1-9]\d{0,12}$/.test(text) || Number(text) > 1_000_000_000_000))
    return fail(`${name}: 1원 이상 1조원 이하의 숫자로 입력하세요.`);
  if (type === "choice" && !field.options?.includes(text))
    return fail(`${name}: 정해진 항목에서 고르세요.`);
  return text;
}
function parseField(input: unknown): Field {
  const v = object(
    input,
    ["name", "type", "required", "value", "options", "after", "hint"],
    "변동 칸을",
  );
  const name = plain(v.name, "칸 이름", LIMITS.name);
  // __proto__처럼 객체에 이미 있는 이름은 값이 사라질 수 있어 받지 않는다.
  if (!name || /[{}]/.test(name) || name in {})
    return fail("칸 이름은 중괄호 없이 1~30자의 다른 이름으로 입력하세요.");
  if (![...Object.keys(FIELD_TYPES)].includes(v.type as string) || typeof v.required !== "boolean")
    return fail(`${name}: 칸의 종류를 확인하세요.`);
  const field: Field = { name, type: v.type as FieldType, required: v.required, value: "" };
  if (field.type === "choice") {
    const options = Array.isArray(v.options)
      ? v.options.map((option) => plain(option, `${name} 선택 항목`, LIMITS.title))
      : [];
    if (
      options.length < 2 ||
      options.length > LIMITS.options ||
      options.some((option) => !option) ||
      new Set(options).size !== options.length
    )
      return fail(`${name}: 서로 다른 선택 항목을 2~${LIMITS.options}개 적으세요.`);
    field.options = options;
  }
  if (v.after !== undefined) field.after = plain(v.after, `${name} 날짜 조건`, LIMITS.name);
  if (v.hint !== undefined) field.hint = plain(v.hint, `${name} 도움말`, 100);
  field.value = fieldValue(field, v.value);
  return field;
}
// 법정 조항에 넣은 칸. 비워 둘 수 있으면 빠진 항목 점검을 통과하므로 항상 필수다.
export const lockedFields = (clauses: Pick<Clause, "topic" | "text">[]) =>
  new Set(clauses.filter((c) => c.topic).flatMap((c) => tokensOf(c.text)));
// 문구만 남고 금액이나 날짜 칸이 사라지면 빠진 항목을 알 수 없다.
function requireTopicFields(kind: Kind, { clauses, fields }: Content) {
  const locked = lockedFields(clauses);
  const optional = fields.find((f) => locked.has(f.name) && !f.required);
  if (optional) return fail(`${optional.name}: 꼭 있어야 하는 조항의 칸은 비워 둘 수 없습니다.`);
  const inside = (topic: Topic) => {
    const names = tokensOf(clauses.find((c) => c.topic === topic)?.text ?? "");
    return fields.filter((f) => names.includes(f.name));
  };
  const { money, period, end } = RULES[kind];
  if (money && !inside(money).some((f) => f.type === "money"))
    return fail(`${TOPICS[money]} 조항에는 금액 칸이 있어야 합니다.`);
  if (period) {
    if (!inside(period).some((f) => f.type === "date" && !f.after))
      return fail(`${TOPICS[period]} 조항에는 시작일 칸이 있어야 합니다.`);
    // 끝나는 날은 같은 조항의 시작일과 비교해야 한다.
    const starts = inside(period)
      .filter((f) => f.type === "date" && !f.after)
      .map((f) => f.name);
    if (end && !inside(period).some((f) => f.after && starts.includes(f.after)))
      return fail(`${TOPICS[period]} 조항에는 시작일보다 앞설 수 없는 종료일 칸이 있어야 합니다.`);
  }
  // 동의서(C3)는 법정 4요소(목적·항목·보유 기간·거부권과 불이익) 조항마다 서로 다른 고유 필수 입력 칸이 있어야 한다.
  if (isConsentKind(kind)) {
    const topicFields = CONSENT_TOPICS.map((topic) => {
      const req = inside(topic).filter((f) => f.required);
      if (!req.length) fail(`${TOPICS[topic]} 조항에는 필수 입력 칸이 있어야 합니다.`);
      return req.map((f) => f.name);
    });
    // 홀의 결혼 정리(4개 조항 전체 부분집합): 같은 필수 칸을 여러 조항에 반복 배치해 4요소를 우회하는 것을 막는다.
    for (let mask = 1; mask < 1 << topicFields.length; mask++) {
      let count = 0;
      const union = new Set<string>();
      for (let i = 0; i < topicFields.length; i++) {
        if (mask & (1 << i)) {
          count++;
          for (const name of topicFields[i]) union.add(name);
        }
      }
      if (union.size < count)
        return fail(
          "동의서의 4가지 필수 조항(목적·항목·보유 기간·거부권과 불이익)에는 서로 다른 필수 입력 칸이 각각 있어야 합니다.",
        );
    }
  }
}
export function parseContent(kind: Kind, input: unknown): Content {
  const v = object(input, ["clauses", "fields"], "서식 본문을");
  if (!Array.isArray(v.clauses) || !v.clauses.length || v.clauses.length > LIMITS.clauses)
    return fail(`조항은 1~${LIMITS.clauses}개로 만드세요.`);
  if (!Array.isArray(v.fields) || v.fields.length > LIMITS.fields)
    return fail(`변동 칸은 ${LIMITS.fields}개까지 만들 수 있습니다.`);
  const fields = v.fields.map(parseField);
  const names = [
    ...systemFields(kind),
    ...(isSoloKind(kind) ? [] : [TITLE.name]),
    CONFIRM,
    ...fields.map((f) => f.name),
  ];
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  if (repeated) return fail(`같은 이름의 칸이 이미 있습니다: ${repeated}`);
  for (const f of fields)
    if (
      f.after !== undefined &&
      (f.type !== "date" ||
        f.after === f.name ||
        fields.find((x) => x.name === f.after)?.type !== "date")
    )
      return fail(`${f.name}: 비교할 날짜 칸을 확인하세요.`);
  const used = new Set<string>();
  const clauses = v.clauses.map((item, i): Clause => {
    const c = object(item, ["topic", "title", "text"], `제${i + 1}조를`);
    const title = plain(c.title, `제${i + 1}조 제목`, LIMITS.title);
    const text = plain(c.text, `제${i + 1}조 내용`, LIMITS.text, true);
    if (!title || !text) return fail(`제${i + 1}조의 제목과 내용을 모두 적으세요.`);
    if (c.topic !== null && !RULES[kind].topics.includes(c.topic as Topic))
      return fail(`제${i + 1}조의 종류를 확인하세요.`);
    if (/[{}]/.test(title) || /[{}]/.test(text.replace(TOKEN, "")))
      return fail(`제${i + 1}조: 중괄호는 {칸 이름}처럼 내용의 변동 칸에만 쓰세요.`);
    for (const token of tokensOf(text)) {
      if (!names.includes(token) || token === CONFIRM)
        return fail(`제${i + 1}조에 없는 칸이 있습니다: {${token}}`);
      used.add(token);
    }
    return { topic: c.topic as Topic | null, title, text };
  });
  for (const topic of RULES[kind].topics)
    if (clauses.filter((c) => c.topic === topic).length !== 1)
      return fail(`꼭 있어야 하는 조항입니다: ${TOPICS[topic]}`);
  const unused = fields.find((f) => !used.has(f.name));
  if (unused) return fail(`본문에 넣지 않은 칸이 있습니다: ${unused.name}`);
  const content = { clauses, fields };
  requireTopicFields(kind, content);
  if (bytes(content) > 40_000) return fail("서식이 너무 깁니다. 조항이나 문구를 줄이세요.");
  return content;
}

// 초안은 빈 칸이 있어도 저장한다. 형식이 틀린 값과 서식에 없는 칸은 거부한다.
export function parseFilled(content: Content, input: unknown, kind?: Kind): Filled {
  const v = object(input, ["values", "confirmed"], "계약 내용을");
  const fields = fillable(content, kind);
  const raw = object(
    v.values,
    fields.map((f) => f.name),
    "변동 칸을",
  );
  if (typeof v.confirmed !== "boolean") return fail("금액 확인 여부를 확인하세요.");
  const values = Object.fromEntries(fields.map((f) => [f.name, fieldValue(f, raw[f.name])]));
  for (const f of fields)
    if (f.after && values[f.name] && values[f.after] && values[f.name] < values[f.after])
      return fail(`${f.name}: ${f.after}보다 앞설 수 없습니다.`);
  if (bytes(values) > 20_000) return fail("입력한 내용이 너무 깁니다. 문구를 줄이세요.");
  return { values, confirmed: v.confirmed };
}
export function missingFields(content: Content, filled: Filled, kind?: Kind): string[] {
  return [
    ...fillable(content, kind)
      .filter((f) => f.required && !filled.values[f.name]?.trim())
      .map((f) => f.name),
    ...(hasMoney(content) && !filled.confirmed ? [CONFIRM] : []),
  ];
}
// 일괄 등록에서 고칠 곳을 한 번에 알려 주도록 모든 칸을 확인한다. 초안과 달리 빠진 칸도 문제로 본다.
export function checkFields(content: Content, raw: Record<string, string>, kind?: Kind) {
  const values: Record<string, string> = {};
  const problems: { name: string; message: string }[] = [];
  for (const field of fillable(content, kind)) {
    const { name, required, after } = field;
    try {
      values[name] = fieldValue(field, raw[name]);
      if (required && !values[name]) problems.push({ name, message: "꼭 있어야 하는 내용입니다." });
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      problems.push({ name, message: error.message.replace(`${name}: `, "") });
    }
    if (after && raw[name] && raw[after] && raw[name] < raw[after])
      problems.push({ name, message: `${after}보다 앞설 수 없습니다.` });
  }
  return { values, problems };
}
export const defaults = (content: Content, kind?: Kind): Filled => ({
  values: Object.fromEntries(fillable(content, kind).map((f) => [f.name, f.value])),
  confirmed: false,
});

export function displayValue(type: FieldType, value: string) {
  if (type === "money" && /^\d+$/.test(value)) return `${Number(value).toLocaleString("ko-KR")}원`;
  if (type === "date" && isCalendarDate(value)) {
    const [year, month, day] = value.split("-").map(Number);
    return `${year}년 ${month}월 ${day}일`;
  }
  return value;
}
export type Part = { text: string } | { field: string; value: string; empty: boolean };
// 본문을 글과 칸으로 나눈다. 꼭 채우지 않아도 되는 빈 칸은 "해당 없음"으로 보여 준다.
export function renderClauses(content: Content, all: Record<string, string>, kind?: Kind) {
  const fields = new Map(fillable(content, kind).map((f) => [f.name, f]));
  const part = (name: string): Part => {
    const field = fields.get(name);
    const type = field?.type ?? (name === "입사일" ? "date" : "text");
    const value = displayValue(type, all[name] ?? "");
    if (value) return { field: name, value, empty: false };
    return field && !field.required
      ? { field: name, value: "해당 없음", empty: false }
      : { field: name, value: name, empty: true };
  };
  return content.clauses.map(({ title, text }) => {
    const parts: Part[] = [];
    let at = 0;
    for (const match of text.matchAll(TOKEN)) {
      if (match.index > at) parts.push({ text: text.slice(at, match.index) });
      parts.push(part(match[1]));
      at = match.index + match[0].length;
    }
    if (at < text.length) parts.push({ text: text.slice(at) });
    return { title, parts };
  });
}
