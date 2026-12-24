import { isCalendarDate } from "@/lib/input";

export class HelpdeskError extends Error {
  constructor(
    readonly code: "INPUT" | "NOT_FOUND" | "CONFLICT" | "CRYPTO" | "LIMIT" | "STATE",
    message: string,
  ) {
    super(message);
    this.name = "HelpdeskError";
  }
}
export const HELP_DESK_LIMITS = { name: 100, body: 2000, clauses: 100, pageSize: 20 } as const;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const notFound = () =>
  new HelpdeskError("NOT_FOUND", "규정을 찾을 수 없거나 열람할 수 없습니다.");
export const conflict = () =>
  new HelpdeskError("CONFLICT", "규정이 변경되었습니다. 다시 조회한 뒤 처리하세요.");

// 오류에 입력 원문을 넣지 않고 어느 항목의 어느 칸인지만 앞에 붙인다.
export function at<T>(place: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (!(error instanceof HelpdeskError)) throw error;
    const nested = /^[가-힣0-9 ›]+: /.test(error.message);
    throw new HelpdeskError(error.code, `${place}${nested ? " › " : ": "}${error.message}`);
  }
}
export function idOf(value: unknown) {
  if (typeof value !== "string" || !UUID.test(value)) throw notFound();
  return value.toLowerCase();
}
export function revisionOf(value: unknown) {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) >= 2_000_000_000)
    throw new HelpdeskError("INPUT", "규정 버전을 확인하세요.");
  return value as number;
}
export function plainText(value: unknown, max: number, multiline = false) {
  if (typeof value !== "string" || value.length > max * 2)
    throw new HelpdeskError("INPUT", `규정 내용은 ${max}자 이내로 입력하세요.`);
  const text = value.trim();
  const hasControls = Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code === 127 || (code < 32 && !(multiline && [9, 10, 13].includes(code)));
  });
  if (!text || Array.from(text).length > max || hasControls)
    throw new HelpdeskError("INPUT", `규정 내용은 1~${max}자의 일반 텍스트로 입력하세요.`);
  return text;
}
export type ClauseInput = { name: string; body: string };
// 묶음에서 만든 규정판에만 있다. 직원이 원문과 함께 확인할 출처이며 모델 입력에는 넣지 않는다.
export type RegulationReference = {
  kind: "company" | "law_reference";
  source: string;
  reviewedOn: string | null;
  applicability: string;
};
export type RegulationContent = {
  title: string;
  clauses: { id: string; name: string; body: string }[];
  reference?: RegulationReference;
};
function referenceOf(value: unknown): RegulationReference {
  const r = value as Record<string, unknown> | null;
  if (
    !r ||
    typeof r !== "object" ||
    Object.keys(r).length !== 4 ||
    (r.kind !== "company" && r.kind !== "law_reference") ||
    (r.reviewedOn !== null && !isCalendarDate(r.reviewedOn))
  )
    throw new HelpdeskError("INPUT", "규정 출처 정보를 확인하세요.");
  const source = r.source === "" ? "" : plainText(r.source, 1000);
  const applicability = r.applicability === "" ? "" : plainText(r.applicability, 2000, true);
  if (r.kind === "law_reference" && (!source || !applicability || r.reviewedOn === null))
    throw new HelpdeskError("INPUT", "법령 참고자료의 출처 정보를 확인하세요.");
  return { kind: r.kind, source, reviewedOn: r.reviewedOn as string | null, applicability };
}
export function contentOf(value: unknown): RegulationContent {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new HelpdeskError("INPUT", "규정 내용과 조항을 확인하세요.");
  const input = value as Record<string, unknown>;
  const title = plainText(input.title, HELP_DESK_LIMITS.name);
  if (
    !Array.isArray(input.clauses) ||
    input.clauses.length < 1 ||
    input.clauses.length > HELP_DESK_LIMITS.clauses
  )
    throw new HelpdeskError("INPUT", "규정 조항은 1~100개로 입력하세요.");
  const ids = new Set<string>();
  const clauses = input.clauses.map((raw: unknown) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new HelpdeskError("INPUT", "규정 조항을 확인하세요.");
    const clause = raw as Record<string, unknown>;
    const id = idOf(clause.id);
    if (ids.has(id)) throw new HelpdeskError("INPUT", "규정 조항이 중복되었습니다.");
    ids.add(id);
    return {
      id,
      name: plainText(clause.name, HELP_DESK_LIMITS.name),
      body: plainText(clause.body, HELP_DESK_LIMITS.body, true),
    };
  });
  return input.reference === undefined
    ? { title, clauses }
    : { title, clauses, reference: referenceOf(input.reference) };
}
export function datesOf(from: unknown, to: unknown) {
  if (
    !isCalendarDate(from) ||
    (to !== null && !isCalendarDate(to)) ||
    (typeof to === "string" && to < from)
  )
    throw new HelpdeskError("INPUT", "규정 시행일·종료일을 확인하세요.");
  return { effectiveFrom: from, effectiveTo: to as string | null };
}
