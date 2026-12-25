// 금지 코드 검사(PRD 14.4-13). `npm run check`가 scripts/security-check.mts로 실행한다.
// 문자열을 이어 붙인 SQL, HTML 직접 넣기, 문자열 코드 실행, 코드 안 비밀값, env.ts 밖의 환경변수 읽기를 막는다.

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
  // 비밀값은 환경변수로만(PRD 14.4-13)
  { pattern: /\bsk-(ant-)?[A-Za-z0-9_-]{20,}/, reason: "API 키로 보이는 값. 환경변수로 옮기세요." },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, reason: "클라우드 접근 키로 보이는 값. 환경변수로 옮기세요." },
  {
    pattern: /\b(ghp|gho|github_pat)_[A-Za-z0-9_]{20,}/,
    reason: "GitHub 토큰으로 보이는 값. 환경변수로 옮기세요.",
  },
  {
    pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
    reason: "Slack 토큰으로 보이는 값. 환경변수로 옮기세요.",
  },
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, reason: "개인키. 코드에 넣지 마세요." },
  {
    pattern: /\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis):\/\/[^\s:/@'"`]+:[^\s@'"`]+@/,
    reason: "비밀번호가 든 DB 접속 주소. 환경변수(DATABASE_URL)로 옮기세요.",
  },
];

// 환경변수는 src/config/env.ts에서만 읽는다.
// 예외: Next.js가 정하는 런타임 표시 NEXT_RUNTIME(비밀값·설정 아님, 빌드 때 런타임별 코드를 나누는 데 필요)
const ENV_READ = /\bprocess\s*\.\s*env\b(?!\.NEXT_RUNTIME\b)/;
const ENV_FILE = /(^|[\\/])src[\\/]config[\\/]env\.ts$/;
// 테스트는 vi.stubEnv로 환경을 바꿔 볼 뿐 process.env를 직접 읽지 않는다
const TEST_FILE = /\.test\.tsx?$/;

// AI 공급자 연결은 공통 창구 안에서만(PRD 14.13). 시험 파일도 예외가 아니다.
// 알려진 이름과 주소를 찾는 검사이며 모든 우회를 막지는 못한다.
const AI_PROVIDER =
  /["'`](openai|ollama|ai|groq-sdk|cohere-ai|langchain|@anthropic-ai|@mistralai|@ai-sdk|@langchain|@azure\/openai|@google\/gen(erative-)?ai|@aws-sdk\/client-bedrock[\w-]*|@modelcontextprotocol)(\/[^"'`]*)?["'`]\s*\)?\s*(;|$|\.)|api\.(openai|anthropic|groq|mistral)\.(com|ai)|generativelanguage\.googleapis\.com|\/chat\/completions\b|\/v1\/(responses|messages|completions)\b|\/api\/(chat|generate)\b/;
const AI_GATEWAY = /(^|[\\/])src[\\/]modules[\\/]ai[\\/]/;

// 유료 평가용 연결과 키는 평가 명령에서만 쓴다. 앱 코드가 가져다 쓰면 고객 자료가 나갈 수 있다.
const AI_EVALUATION =
  /\bOpenAiEvaluationConnection\b|\bevaluation\s*:\s*true\b|\baiEvaluationKey\b|\bAI_EVALUATION_KEY\b/;
const AI_EVALUATION_FILE =
  /(^|[\\/])(src[\\/](modules[\\/]ai|test)[\\/]|src[\\/]config[\\/]env\.ts$|scripts[\\/]ai-evaluate\.mts$|\.env\.example$)/;

export type Finding = { file: string; line: number; reason: string; text: string };

export function findForbidden(file: string, source: string): Finding[] {
  const findings: Finding[] = [];
  const checkEnv = !ENV_FILE.test(file) && !TEST_FILE.test(file);
  source.split("\n").forEach((text, i) => {
    const add = (reason: string) => findings.push({ file, line: i + 1, reason, text: text.trim() });
    for (const rule of FORBIDDEN) {
      if (rule.pattern.test(text)) add(rule.reason);
    }
    if (!AI_GATEWAY.test(file) && AI_PROVIDER.test(text))
      add("AI 공급자 직접 연결 금지. src/modules/ai 창구를 쓰세요.");
    if (!AI_EVALUATION_FILE.test(file) && AI_EVALUATION.test(text))
      add("유료 평가용 AI 연결은 평가 명령에서만 쓰세요.");
    if (checkEnv && ENV_READ.test(text)) add("환경변수는 src/config/env.ts에서만 읽으세요.");
  });
  return findings;
}
