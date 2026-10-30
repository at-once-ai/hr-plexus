// 라이브러리 점검(PRD 14.4-13). 세부 작업을 시작할 때마다 실행한다: npm run deps:check
// 높음·심각 취약점이 있으면 실패한다. 보통 이하와 오래된 라이브러리는 목록으로 알려 준다.
import { spawnSync } from "node:child_process";

// 고정된 명령만 실행한다(사용자 입력 없음)
const npm = (command: string) => spawnSync(`npm ${command}`, { encoding: "utf8", shell: true });

const audit = npm("audit --json");
let counts: Record<string, number> = {};
try {
  counts = JSON.parse(audit.stdout).metadata?.vulnerabilities ?? {};
} catch {
  console.error("취약점 검사 결과를 읽지 못했습니다(네트워크 확인).");
  process.exit(1);
}
const { critical = 0, high = 0, moderate = 0, low = 0 } = counts;
console.log(`취약점: 심각 ${critical}, 높음 ${high}, 보통 ${moderate}, 낮음 ${low}`);

const outdated = npm("outdated --json");
const list = Object.entries(
  JSON.parse(outdated.stdout || "{}") as Record<
    string,
    {
      current: string;
      wanted: string;
      latest: string;
    }
  >,
);
if (list.length === 0) console.log("오래된 라이브러리: 없음");
for (const [name, v] of list) {
  const major = v.current?.split(".")[0] !== v.latest?.split(".")[0];
  console.log(
    `  ${name} ${v.current} → ${v.latest}${major ? " (메이저: 영향 확인 후 별도 작업)" : ""}`,
  );
}

if (critical + high > 0) {
  console.error("높음·심각 취약점은 다음 작업 전에 고쳐야 합니다(npm audit 참고).");
  process.exit(1);
}
if (moderate + low > 0) {
  console.log("보통 이하 취약점은 이번 세부 작업 안에서 고치거나 PRD 14.6에 예외로 기록하세요.");
}
