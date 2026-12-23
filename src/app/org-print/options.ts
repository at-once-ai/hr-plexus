import { hasOption, isCalendarDate } from "@/lib/input";

// 출력 화면의 외부 입력은 DB 조회 전에 검사한다(PRD 14.4-13).
export const PAPERS = {
  a4l: "A4 가로",
  a4p: "A4 세로",
  a3l: "A3 가로",
  a3p: "A3 세로",
} as const;

export type Paper = keyof typeof PAPERS;

export function printPaper(value: unknown): Paper {
  return hasOption(PAPERS, value) ? value : "a4l";
}

export const isPrintDate = isCalendarDate;

export { diagramHeadcount as printHeadcount } from "@/lib/org-diagram-view";
