import { ContractError } from "./terms";

// 서명 입력의 형식. 화면과 서버가 같은 규칙을 쓴다.
export type Party = "company" | "employee";
export const PARTY_NAMES: Record<Party, string> = { company: "회사", employee: "직원" };
// 그린 서명은 그림 파일이 아니라 선의 좌표로 받는다. 파일을 해석하지 않아도 되고 크기가 작다.
export const PAD = { width: 1000, height: 450 };
export type Signature = { type: "typed"; name: string } | { type: "drawn"; strokes: number[][] };
export const REASON_MAX = 500;
const STROKES = 100;
const NUMBERS = 8000;

const fail = (message: string): never => {
  throw new ContractError("INPUT", message);
};

// 점 하나나 아주 짧은 선은 서명으로 받지 않는다.
export function drawnEnough(strokes: number[][]) {
  const xs = strokes.flatMap((s) => s.filter((_, i) => i % 2 === 0));
  const ys = strokes.flatMap((s) => s.filter((_, i) => i % 2 === 1));
  if (xs.length < 5) return false;
  const range = (values: number[]) =>
    values.reduce((a, b) => Math.max(a, b)) - values.reduce((a, b) => Math.min(a, b));
  return range(xs) + range(ys) >= 60;
}
export function parseSignature(input: unknown, expectedName: string): Signature {
  const v = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (v.type === "typed") {
    if (typeof v.name !== "string" || v.name.trim() !== expectedName.trim())
      return fail(`계약서에 적힌 이름과 똑같이 입력하세요: ${expectedName}`);
    return { type: "typed", name: expectedName.trim() };
  }
  if (v.type !== "drawn" || !Array.isArray(v.strokes)) return fail("서명을 입력하세요.");
  const inside = (n: unknown, i: number) =>
    Number.isInteger(n) && (n as number) >= 0 && (n as number) <= (i % 2 ? PAD.height : PAD.width);
  if (
    v.strokes.length > STROKES ||
    !v.strokes.every(
      (s) => Array.isArray(s) && s.length >= 2 && s.length % 2 === 0 && s.every(inside),
    ) ||
    v.strokes.reduce((sum, s) => sum + s.length, 0) > NUMBERS
  )
    return fail("서명이 너무 복잡합니다. 지우고 다시 그리세요.");
  const strokes = v.strokes as number[][];
  if (!drawnEnough(strokes)) return fail("서명이 너무 짧습니다. 지우고 다시 그리세요.");
  return { type: "drawn", strokes };
}
export function parseReason(input: unknown): string {
  const text = typeof input === "string" ? input.trim() : "";
  if (!text || text.length > REASON_MAX || /[^\P{Cc}\t\n\r]/u.test(text))
    return fail(`사유를 ${REASON_MAX}자 이내로 적으세요.`);
  return text;
}
export const strokePath = (strokes: number[][]) =>
  strokes
    .map((s) => {
      let path = "";
      for (let i = 0; i < s.length; i += 2) path += `${i ? "L" : "M"}${s[i]} ${s[i + 1]}`;
      return path;
    })
    .join("");
