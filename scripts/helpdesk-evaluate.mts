import { evaluateOffline } from "../src/test/helpdesk-offline-evaluation";

try {
  // 입력 파일/사용자 질문/모드 선택을 받지 않는다. 원문 오류/스택 출력도 금지한다.
  if (process.argv.length !== 2) {
    console.error(JSON.stringify({ code: "arguments_not_allowed" }));
    process.exitCode = 1;
  } else {
    const report = await evaluateOffline();
    console.log(JSON.stringify(report, null, 2));
    if (report.total !== 120 || report.failed !== 0) process.exitCode = 1;
  }
} catch {
  console.error(JSON.stringify({ code: "evaluation_failed" }));
  process.exitCode = 1;
}
