import { isCalendarDate } from "@/lib/input";

export class ContractError extends Error {
  constructor(
    readonly code: "INPUT" | "NOT_FOUND" | "CONFLICT" | "CRYPTO",
    message: string,
  ) {
    super(message);
    this.name = "ContractError";
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TEMPLATE = "employment-v1";
export const NOTICE =
  "개발·합성시험용 계약입니다. 실제 본인인증·메일 교부를 하지 않으며 법적 효력이 없습니다.";
export const TEXT = {
  employerAddress: ["회사 주소", 400],
  employerRepresentative: ["회사 대표자", 80],
  employeeAddress: ["직원 주소", 400],
  workplace: ["근무 장소", 400],
  duties: ["담당 업무", 1000],
  workingHours: ["소정근로시간", 1000],
  restHours: ["휴게시간", 1000],
  holidays: ["휴일", 1000],
  annualLeave: ["연차유급휴가", 1000],
  wageBreakdown: ["임금 구성·계산 방법", 2000],
  paymentTerms: ["임금 지급일·지급 방법", 1000],
} as const;
export type TextKey = keyof typeof TEXT;
export const REQUEST_DAYS = { min: 1, max: 30, default: 7 };
export type ContractTerms = Record<TextKey, string> & {
  startDate: string;
  endDate: string | null;
  monthlyWage: number;
  wageConfirmed: true;
};
// 초안은 빈 항목이 있어도 저장한다. endDate는 null이면 기간의 정함이 없음, 빈 글자면 아직 정하지 않음이다.
export type DraftTerms = Record<TextKey, string> & {
  startDate: string;
  endDate: string | null;
  monthlyWage: number | null;
  wageConfirmed: boolean;
};
export function draftTerms(input: unknown): DraftTerms {
  const fail = (message: string): never => {
    throw new ContractError("INPUT", message);
  };
  if (!input || typeof input !== "object" || Array.isArray(input))
    return fail("계약 조건을 확인하세요.");
  const value = input as Record<string, unknown>;
  const allowed = [...Object.keys(TEXT), "startDate", "endDate", "monthlyWage", "wageConfirmed"];
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    return fail("지원하지 않는 계약 항목입니다.");
  const terms = {} as Record<TextKey, string>;
  for (const key of Object.keys(TEXT) as TextKey[]) {
    const [label, max] = TEXT[key];
    const text = value[key];
    if (
      typeof text !== "string" ||
      text.length > max ||
      Array.from(text).some(
        (char) => char.charCodeAt(0) < 32 && ![9, 10, 13].includes(char.charCodeAt(0)),
      )
    )
      return fail(`${label}을(를) ${max}자 이내로 입력하세요.`);
    terms[key] = text.trim();
  }
  const { startDate, endDate, monthlyWage, wageConfirmed } = value;
  if (typeof startDate !== "string" || (startDate !== "" && !isCalendarDate(startDate)))
    return fail("계약 시작일을 확인하세요.");
  if (
    endDate !== null &&
    (typeof endDate !== "string" ||
      (endDate !== "" && (!isCalendarDate(endDate) || (startDate !== "" && endDate < startDate))))
  )
    return fail("계약 종료일은 시작일 이후의 실제 날짜로 입력하세요.");
  if (
    monthlyWage !== null &&
    (typeof monthlyWage !== "number" ||
      !Number.isSafeInteger(monthlyWage) ||
      monthlyWage < 1 ||
      monthlyWage > 1_000_000_000_000)
  )
    return fail("월 임금은 1원 이상 1조원 이하의 정수로 입력하세요.");
  if (typeof wageConfirmed !== "boolean") return fail("임금 조건 확인 여부를 확인하세요.");
  return {
    ...terms,
    startDate,
    endDate: endDate as string | null,
    monthlyWage: monthlyWage as number | null,
    wageConfirmed,
  };
}
// 작성 화면의 순서와 같다. 법적 완전성을 증명하지 않는다.
export function missingTerms(terms: DraftTerms): { key: keyof DraftTerms; label: string }[] {
  const text = (...keys: TextKey[]) =>
    keys.filter((key) => !terms[key].trim()).map((key) => ({ key, label: TEXT[key][0] }));
  const other = (missing: boolean, key: keyof DraftTerms, label: string) =>
    missing ? [{ key, label }] : [];
  return [
    ...text("employerRepresentative", "employerAddress", "employeeAddress"),
    ...other(!terms.startDate, "startDate", "계약 시작일"),
    ...other(terms.endDate === "", "endDate", "계약 기간(종료일)"),
    ...text("workplace", "duties", "workingHours", "restHours", "holidays", "annualLeave"),
    ...other(terms.monthlyWage === null, "monthlyWage", "월 임금"),
    ...text("wageBreakdown", "paymentTerms"),
    ...other(!terms.wageConfirmed, "wageConfirmed", "임금 조건 확인"),
  ];
}
// 서명을 요청하려면 모든 항목이 있어야 한다.
export function contractTerms(input: unknown): ContractTerms {
  const terms = draftTerms(input);
  const missing = missingTerms(terms);
  if (missing.length)
    throw new ContractError(
      "INPUT",
      `빠진 항목을 채운 뒤 요청하세요: ${missing.map((item) => item.label).join(", ")}`,
    );
  return terms as ContractTerms;
}
export function expectedRevision(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647)
    throw new ContractError("INPUT", "문서 판을 확인하세요.");
}
export function nextRevision(value: number) {
  expectedRevision(value);
  if (value === 2_147_483_647)
    throw new ContractError(
      "CONFLICT",
      "추가할 수 있는 문서 판의 한도에 도달했습니다. 초안을 취소하고 새로 작성하세요.",
    );
  return value + 1;
}
