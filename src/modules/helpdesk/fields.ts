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
export type RegulationContent = {
  title: string;
  clauses: { id: string; name: string; body: string }[];
};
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
  return { title, clauses };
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
