import { isCalendarDate } from "@/lib/input";
import type { Party } from "./signature";
import { ContractError } from "./terms";

// 올린 PDF 계약의 규칙(P3~P8). 화면과 서버가 같은 판정을 쓴다.
export const UPLOAD_MB = 10;
export const UPLOAD_PAGES = 30;
// 칸의 위치와 크기는 쪽 크기를 10000으로 본 정수다. 화면 크기나 해상도와 관계없이 같은 자리에 놓인다.
export const UNIT = 10_000;
const MIN = 150;
// 칸이 계약 내용을 덮지 못하게 크기를 제한한다(A4에서 약 12.5cm × 4.4cm).
export const MARK_MAX = { w: 5000, h: 1500 };
const MAX_MARKS = 60;
export const MARK_KINDS = { sign: "서명", name: "이름", date: "서명한 날" } as const;
export type MarkKind = keyof typeof MARK_KINDS;
export type Mark = {
  page: number;
  party: Party;
  kind: MarkKind;
  x: number;
  y: number;
  w: number;
  h: number;
};
export type UploadPage = { width: number; height: number; hash: string };
export type Upload = {
  id: string;
  // 올린 원본의 SHA-256. 원본은 보관하지 않는다(P2).
  fileHash: string;
  pages: UploadPage[];
  marks: Mark[];
  // 원본에는 있지만 그림에 들어가지 않은 것. 올린 사람에게 알린다.
  omitted?: string[];
  // 올린 사람이 직접 적은 계약 종료일(선택, E2).
  expiresOn?: string;
};
export const PAGES_CHECK = "모든 쪽 확인";

const fail = (message: string): never => {
  throw new ContractError("INPUT", message);
};
export function parseTitle(input: unknown) {
  const title = typeof input === "string" ? input.trim() : "";
  return title && title.length <= 60 && !/[\p{Cc}{}]/u.test(title)
    ? title
    : fail("계약 이름을 60자 이내로 입력하세요.");
}
export function parseOptionalDate(input: unknown, label = "계약 종료일") {
  if (input === undefined || input === null || input === "") return undefined;
  if (typeof input !== "string") return fail(`${label}: YYYY-MM-DD 형식으로 입력하세요.`);
  const text = input.trim();
  if (!text) return undefined;
  return isCalendarDate(text) ? text : fail(`${label}: 올바른 날짜(YYYY-MM-DD)를 입력하세요.`);
}
export function parseMarks(input: unknown, pages: number): Mark[] {
  if (!Array.isArray(input) || input.length > MAX_MARKS)
    return fail(`칸은 ${MAX_MARKS}개까지 놓을 수 있습니다.`);
  const marks = input.map((item) => {
    const v = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const { page, party, kind, x, y, w, h } = v;
    const inside = (from: unknown, size: unknown, max: number) =>
      Number.isInteger(from) &&
      Number.isInteger(size) &&
      (from as number) >= 0 &&
      (size as number) >= MIN &&
      (size as number) <= max &&
      (from as number) + (size as number) <= UNIT;
    if (
      !Number.isInteger(page) ||
      (page as number) < 1 ||
      (page as number) > pages ||
      (party !== "company" && party !== "employee") ||
      typeof kind !== "string" ||
      !Object.hasOwn(MARK_KINDS, kind) ||
      !inside(x, w, MARK_MAX.w) ||
      !inside(y, h, MARK_MAX.h)
    )
      return fail("칸의 위치를 확인하세요. 쪽 밖으로 나가거나 크기가 맞지 않는 칸이 있습니다.");
    return { page, party, kind, x, y, w, h } as Mark;
  });
  for (const [i, a] of marks.entries())
    for (const b of marks.slice(i + 1))
      if (
        a.page === b.page &&
        a.x < b.x + b.w &&
        b.x < a.x + a.w &&
        a.y < b.y + b.h &&
        b.y < a.y + a.h
      )
        fail(`${a.page}쪽에 겹친 칸이 있습니다. 옮기거나 지우세요.`);
  return marks;
}
// 회사와 상대방의 서명 칸은 하나 이상 있어야 한다(P5).
export const missingMarks = (marks: Mark[]) =>
  (["company", "employee"] as const)
    .filter((party) => !marks.some((m) => m.party === party && m.kind === "sign"))
    .map((party) => `${party === "company" ? "회사" : "상대방"} 서명 칸`);
