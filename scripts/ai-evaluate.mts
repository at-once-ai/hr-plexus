// 실제 AI 비교 평가 명령(PRD 14.13-16). plan은 무료이고 run만 유료 호출을 한다.
//   npm run ai:evaluate plan holdout gpt-6-luna 3
//   npm run ai:evaluate run holdout gpt-6-luna 3 <이번에 허용할 최대 달러>
// tuning은 지시문을 고칠 때 본 문항, holdout은 고칠 때 보지 않은 확인용 문항이다.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { aiEvaluationKey, EnvError } from "@/config/env";
import { EVALUATION_MODELS, type EvaluationModel } from "@/modules/ai";
import { planEvaluation, runEvaluation, SUITES, type Suite } from "@/test/ai-evaluation";
import { EVALUATION_LIMIT, Ledger, LedgerError, readLedger, totalOf } from "@/test/ai-ledger";

const DIR = ".data/ai-evaluation";
const LEDGER = `${DIR}/ledger.jsonl`;
const usd = (amount: number) => `$${(amount / 1e9).toFixed(4)}`;
class UsageError extends Error {}

async function main() {
  const [mode, suite, model, times, max, ...rest] = process.argv.slice(2);
  if (
    rest.length ||
    !["plan", "run"].includes(mode) ||
    !Object.hasOwn(SUITES, suite ?? "") ||
    !Object.hasOwn(EVALUATION_MODELS, model ?? "") ||
    !/^[1-5]$/.test(times ?? "") ||
    (mode === "plan" ? max !== undefined : !/^\d{1,2}(\.\d{1,2})?$/.test(max ?? ""))
  )
    throw new UsageError(
      `사용법: plan|run ${Object.keys(SUITES).join("|")} ${Object.keys(EVALUATION_MODELS).join("|")} 반복(1~5) [run일 때 최대 달러]`,
    );
  const plan = planEvaluation(model as EvaluationModel, Number(times), suite as Suite);
  const { cases, parts, answerable, reachable, ruleAnswers } = plan.summary;
  console.log(
    [
      `문항 ${cases}개, 용건 ${parts}개, 답이 있는 용건 ${answerable}개`,
      `  후보에 정답 조항이 있음 ${reachable}개, 지금 규칙만으로 정답 조항을 정함 ${ruleAnswers}개`,
      `호출 ${plan.calls.length * plan.repeat}번, 이번 최대 비용 ${usd(plan.maxCost)}`,
      `지금까지 장부 합계 ${usd(totalOf(readLedger(LEDGER)))} / 한도 ${usd(EVALUATION_LIMIT)}`,
    ].join("\n"),
  );
  if (mode === "plan") {
    console.log("계획만 확인했습니다. 호출과 비용은 없습니다.");
    return;
  }
  if (plan.maxCost > Number(max) * 1e9)
    throw new UsageError("이번 최대 비용이 허용한 금액보다 큽니다. 시작하지 않았습니다.");
  const key = aiEvaluationKey();
  const ledger = new Ledger(LEDGER);
  try {
    mkdirSync(DIR, { recursive: true });
    const file = `${DIR}/${new Date().toISOString().replace(/[:.]/g, "-")}-${suite}-${model}.json`;
    const report = await runEvaluation(plan, {
      key,
      ledger,
      onAttempt: (attempt) => appendFileSync(`${file}l`, `${JSON.stringify(attempt)}\n`),
    });
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
    console.log(
      [
        `결과 ${JSON.stringify(report.results)}, 부르지 않음 ${JSON.stringify(report.notCalled)}`,
        `이번 비용 ${usd(report.cost)}, 장부 합계 ${usd(ledger.total)}`,
        `자세한 결과: ${file}`,
        "자동 채점입니다. 틀린 뜻을 놓칠 수 있으니 답을 직접 읽고 확인하세요.",
      ].join("\n"),
    );
    if (report.stopped) {
      console.error(`중간에 멈췄습니다: ${report.stopped}`);
      process.exitCode = 1;
    }
  } finally {
    ledger.close();
  }
}

main().catch((error) => {
  // 우리가 만든 안내만 보여 준다. 다른 오류에는 주소나 원문이 섞일 수 있다.
  const safe = [UsageError, LedgerError, EnvError].some((type) => error instanceof type);
  console.error(safe ? error.message : "평가를 끝내지 못했습니다.");
  process.exitCode = 1;
});
