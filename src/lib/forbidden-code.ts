// 금지 코드 검사(PRD 14.4-13). `npm run check`가 scripts/security-check.mts로 실행한다.
// 문자열을 이어 붙인 SQL, HTML 직접 넣기, 문자열 코드 실행을 막는다.

export const FORBIDDEN: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\bsql\s*\.\s*raw\s*\(/,
    reason: "문자열을 이어 붙인 SQL(sql.raw) 금지. 매개변수를 쓰세요.",
  },
  { pattern: /\.\s*unsafe\s*\(/, reason: "매개변수 없이 실행하는 SQL(unsafe) 금지." },
  { pattern: /dangerouslySetInnerHTML/, reason: "HTML 직접 넣기 금지. React 출력만 쓰세요." },
  { pattern: /\.\s*(innerHTML|outerHTML)\s*=/, reason: "HTML 직접 넣기 금지." },
  { pattern: /\binsertAdjacentHTML\s*\(/, reason: "HTML 직접 넣기 금지." },
  { pattern: /(^|[^.\w])eval\s*\(/, reason: "문자열 코드 실행(eval) 금지." },
  { pattern: /\bnew\s+Function\s*\(/, reason: "문자열 코드 실행(new Function) 금지." },
];

export type Finding = { file: string; line: number; reason: string; text: string };

export function findForbidden(file: string, source: string): Finding[] {
  const findings: Finding[] = [];
  source.split("\n").forEach((text, i) => {
    for (const rule of FORBIDDEN) {
      if (rule.pattern.test(text)) {
        findings.push({ file, line: i + 1, reason: rule.reason, text: text.trim() });
      }
    }
  });
  return findings;
}
