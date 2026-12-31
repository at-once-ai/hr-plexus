// 디자인 토큰 명도 대비 확인(PRD 9장 접근성, 14.7 1-1b). 사용: npm run design:contrast
// globals.css의 밝은 화면(:root)과 어두운 화면(prefers-color-scheme: dark) 색 값을 읽어
// 글자는 4.5:1, 입력 테두리·큰 요소는 3:1 이상인지 본다. 하나라도 모자라면 실패로 끝난다.
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");

function block(source: string, start: number) {
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error("CSS 블록을 찾지 못했습니다.");
}

function vars(text: string) {
  const found: Record<string, string> = {};
  for (const m of text.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) found[m[1]] = m[2].trim();
  return found;
}

const light = vars(block(css, css.indexOf(":root")));
const darkStart = css.indexOf("@media (prefers-color-scheme: dark)");
const dark = { ...light, ...vars(block(block(css, darkStart), 0)) };

function resolve(table: Record<string, string>, value: string): string {
  const ref = value.match(/^var\(--([a-z0-9-]+)\)$/);
  return ref ? resolve(table, table[ref[1]]) : value;
}

function luminance(hex: string) {
  const v = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(v.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// [글자(앞), 배경, 기준, 설명]
const PAIRS: [string, string, number, string][] = [
  ["fg", "bg", 4.5, "본문 / 바탕"],
  ["fg", "surface", 4.5, "본문 / 패널"],
  ["muted", "surface", 4.5, "보조 글자 / 패널"],
  ["muted", "bg", 4.5, "보조 글자 / 바탕"],
  ["muted", "surface-2", 4.5, "표 머리 / 표 머리 바탕"],
  ["accent", "surface", 4.5, "링크 / 패널"],
  ["accent", "bg", 4.5, "링크 / 바탕"],
  ["accent", "accent-soft", 4.5, "현재 메뉴 / 강조 바탕"],
  ["on-accent", "accent", 4.5, "강조 바탕 글자"],
  ["on-accent", "accent-strong", 4.5, "강조 바탕 글자(올렸을 때)"],
  ["danger", "surface", 4.5, "오류 글자 / 패널"],
  ["danger", "danger-soft", 4.5, "위험 배지"],
  ["success", "success-soft", 4.5, "성공 배지"],
  ["warning", "warning-soft", 4.5, "주의 배지"],
  ["fg", "info-soft", 4.5, "안내 상자 글자"],
  ["line-strong", "surface", 3, "입력 테두리 / 패널"],
  ["on-danger", "danger", 4.5, "위험 단추 글자"],
  ["on-action", "action", 4.5, "주요 단추 글자"],
  ["on-action", "action-strong", 4.5, "주요 단추 글자(올렸을 때)"],
  ["nav-fg", "nav-bg", 4.5, "탐색 메뉴 글자"],
  ["nav-muted", "nav-bg", 4.5, "탐색 메뉴 보조 글자"],
  ["nav-fg", "nav-line", 4.5, "탐색 메뉴 올림 글자"],
  ["action", "surface", 3, "주요 단추 / 패널"],
  ["select-line", "surface", 3, "선택 표시 / 패널"],
  ["info", "info-soft", 4.5, "안내 배지"],
  ["violet", "violet-soft", 4.5, "기다림 표시"],
  ["muted", "accent-soft", 4.5, "보조 글자 / 선택 바탕"],
  ["point", "nav-line", 3, "현재 메뉴 아이콘"],
  ["on-point", "point", 4.5, "운영사 현재 메뉴"],
];

let failed = 0;
for (const [name, table] of [
  ["밝은 화면", light],
  ["어두운 화면", dark],
] as const) {
  console.log(`[${name}]`);
  for (const [fg, bg, need, label] of PAIRS) {
    const r = ratio(resolve(table, table[fg]), resolve(table, table[bg]));
    const ok = r >= need;
    if (!ok) failed += 1;
    console.log(`  ${ok ? "통과" : "부족"}  ${r.toFixed(2)}:1 (기준 ${need})  ${label}`);
  }
}
if (failed) {
  console.error(`명도 대비 부족 ${failed}건`);
  process.exit(1);
}
console.log("명도 대비 모두 통과");
