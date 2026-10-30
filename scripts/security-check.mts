// 금지 코드 검사(PRD 14.4-13). npm run check에서 Biome 다음에 실행한다.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type Finding, findForbidden } from "@/lib/forbidden-code";

// 규칙 정의 파일 자체는 검사하지 않는다
const SKIP = new Set([join("src", "lib", "forbidden-code.ts")]);
const EXTENSIONS = /\.(ts|tsx|mts|js|mjs|jsx)$/;

function walk(dir: string, out: string[]) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (EXTENSIONS.test(name) && !SKIP.has(path)) out.push(path);
  }
  return out;
}

const files = [...walk("src", []), ...walk("scripts", [])];
const findings: Finding[] = files.flatMap((f) => findForbidden(f, readFileSync(f, "utf8")));
for (const f of findings) console.error(`${f.file}:${f.line}  ${f.reason}\n    ${f.text}`);
if (findings.length > 0) {
  console.error(`금지 코드 ${findings.length}건 (PRD 14.4-13)`);
  process.exit(1);
}
console.log(`금지 코드 검사 통과 (${files.length}개 파일)`);
