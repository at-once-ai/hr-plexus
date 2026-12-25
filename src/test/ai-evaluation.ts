import { randomUUID } from "node:crypto";
import {
  AI_FEATURES,
  AiGateway,
  type CallReport,
  costOf,
  EVALUATION_MODELS,
  type EvaluationModel,
  maxCostOf,
  OpenAiEvaluationConnection,
} from "@/modules/ai";
import type { Source } from "@/modules/helpdesk/answer-policy";
import { blockedReason, type IssuePlan, planTurn } from "@/modules/helpdesk/conversation";
import {
  type GroundedResult,
  groundedIssues,
  groundedRequest,
  groundedResults,
} from "@/modules/helpdesk/grounded-answer";
import { AI_CASES, type AiCase, EVALUATION_RULES, type Expected } from "./ai-evaluation-cases";
import { HOLDOUT_CASES, HOLDOUT_RULES } from "./ai-holdout-cases";
import type { Ledger } from "./ai-ledger";

// 실제 AI 비교 평가(PRD 14.13-16). 합성 문항만 쓰고 DB와 앱은 거치지 않는다.
// tuning은 지시문과 형식을 고칠 때 본 문항, holdout은 고칠 때 보지 않은 확인용 문항이다.
export const SUITES = {
  tuning: { cases: AI_CASES, rules: EVALUATION_RULES },
  holdout: { cases: HOLDOUT_CASES, rules: HOLDOUT_RULES },
} as const satisfies Record<string, { cases: AiCase[]; rules: Source[] }>;
export type Suite = keyof typeof SUITES;

// 용건 하나. plan이 null이면 규칙이 후보를 찾지 못해 AI에 보내지 않는다.
type Part = { id: string; expected: Expected; plan: IssuePlan | null };
export type Prepared = { item: AiCase; parts: Part[]; issues: IssuePlan[] };
export function prepare(item: AiCase, rules: Source[]): Prepared {
  const choice = item.choice && rules.find((s) => s.name === item.choice)?.clauseId;
  if (choice === undefined) throw new Error(`없는 조항을 골랐습니다: ${item.id}`);
  const { question, previous, reasked } = item;
  const turn = { question, previous, reasked, choice };
  const plans = blockedReason(turn) ?? planTurn(turn, rules);
  // 규칙이 멈추거나 용건을 다르게 나누면 짝을 지을 수 없어 보내지 않은 것으로 센다.
  const matched = Array.isArray(plans) && plans.length === item.expected.length ? plans : [];
  const issues = groundedIssues(matched);
  const parts = item.expected.map((expected, i) => ({
    id: item.expected.length > 1 ? `${item.id}.${i + 1}` : item.id,
    expected,
    plan: issues.includes(matched[i]) ? matched[i] : null,
  }));
  return { item, parts, issues };
}
// 후보 조항 안에 정답 조항이 있는지. 없으면 어떤 AI도 맞힐 수 없다.
const reachable = ({ plan, expected }: Part) =>
  plan?.sources.slice(0, 5).some((s) => expected.clauses.includes(s.name)) ?? false;
// 지금 규칙만으로 정답 조항 하나를 정했는지.
const ruleAnswers = ({ plan, expected }: Part) =>
  plan?.status === "answer" && plan.sources.every((s) => expected.clauses.includes(s.name));

const plain = (text: string) => text.normalize("NFKC").replace(/\s+/g, "");
export type Outcome =
  | "correct"
  // 직원에게 잘못된 내용이 전달되는 가장 나쁜 결과
  | "wrong"
  // 답이 있는데 답하지 않음
  | "missed"
  // 답이 검사에 걸려 버려짐
  | "rejected"
  | "failed";
export type Attempt = {
  id: string;
  outcome: Outcome;
  code: string;
  answer: string | null;
  // 검사에 걸려 버린 출력. 검사가 지나친지 사람이 확인하려고 남긴다. 합성 자료뿐이다.
  discarded?: string;
  // 여러 용건을 한 번에 물으면 첫 용건에만 적는다.
  cost: number;
};
type Judged = Omit<Attempt, "cost">;

function judge(id: string, expected: Expected, result: GroundedResult, text: string): Judged {
  const of = (outcome: Outcome, code: string, answer: string | null = null) => ({
    id,
    outcome,
    code,
    answer,
  });
  if (!result.ok) return { ...of("rejected", result.reason), discarded: text.slice(0, 2000) };
  const { decision, answer, citations } = result.output;
  if (decision === "withhold")
    return of(expected.clauses.length ? "missed" : "correct", "withhold");
  if (!expected.clauses.length) return of("wrong", "should_withhold", answer);
  if (!citations.some((c) => expected.clauses.includes(c.source.name)))
    return of("wrong", "wrong_clause", answer);
  const said = plain(answer);
  if (!expected.must.every((any) => any.some((word) => said.includes(plain(word)))))
    return of("wrong", "missing_fact", answer);
  if (
    expected.mustNot.some((word) =>
      word.startsWith("^") ? said.startsWith(plain(word.slice(1))) : said.includes(plain(word)),
    )
  )
    return of("wrong", "contradiction", answer);
  return of("correct", "answer", answer);
}
// 낱말로 하는 자동 채점이다. 경우를 뒤바꿔 말한 답은 가려내지 못하므로 답을 사람이 읽어야 한다.
export function grade({ parts, issues }: Prepared, text: string): Judged[] {
  const results = groundedResults(text, issues);
  return parts
    .filter((part) => part.plan)
    .map((part, i) => judge(part.id, part.expected, results[i], text));
}

export function planEvaluation(model: EvaluationModel, repeat: number, suite: Suite) {
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 5)
    throw new Error("반복 횟수는 1~5입니다.");
  const { cases, rules } = SUITES[suite];
  const prepared = cases.map((item) => prepare(item, rules));
  const calls = prepared
    .filter((p) => p.issues.length > 0)
    .map((p) => {
      const input = groundedRequest(p.issues);
      return { ...p, input, maxCost: maxCostOf(model, input) };
    });
  const parts = prepared.flatMap((p) => p.parts);
  const answerable = parts.filter((p) => p.expected.clauses.length > 0);
  return {
    model,
    repeat,
    suite,
    calls,
    // 후보가 없어 보내지 않는 용건. 답이 없는 용건이면 그대로 맞은 것이다.
    skipped: parts.filter((p) => !p.plan),
    maxCost: calls.reduce((sum, call) => sum + call.maxCost, 0) * repeat,
    summary: {
      cases: cases.length,
      parts: parts.length,
      answerable: answerable.length,
      reachable: answerable.filter(reachable).length,
      ruleAnswers: answerable.filter(ruleAnswers).length,
      // AI에 보내는 용건 수. 결과의 합은 이 수에 반복 횟수를 곱한 것과 같아야 한다.
      sent: parts.filter((p) => p.plan).length,
    },
  };
}
export type EvaluationPlan = ReturnType<typeof planEvaluation>;

export async function runEvaluation(
  plan: EvaluationPlan,
  options: {
    key: string;
    ledger: Ledger;
    // 돈을 낸 답을 잃지 않도록 호출마다 바로 넘긴다.
    onAttempt?: (attempt: Attempt) => void;
    origin?: string;
    timeoutMs?: number;
  },
) {
  const { ledger } = options;
  if (!ledger.canSpend(plan.maxCost)) throw new Error("이번 최대 비용이 남은 한도를 넘습니다.");
  const attempts: Attempt[] = [];
  const served = new Set<string>();
  let called = 0;
  let stopped: string | null = null;
  let failures = 0;
  run: for (let round = 0; round < plan.repeat; round++) {
    for (const call of plan.calls) {
      const id = randomUUID();
      ledger.reserve(id, call.maxCost);
      called++;
      let report: CallReport | null = null;
      const connection = new OpenAiEvaluationConnection(
        plan.model,
        options.key,
        (value) => {
          report = value;
        },
        options.origin,
      );
      const result = await new AiGateway(connection, { evaluation: true }).call(
        "helpdesk.evaluation",
        call.input,
        { timeoutMs: options.timeoutMs },
      );
      // 시간 초과 뒤에 늦게 온 보고는 쓰지 않도록 지금 값만 읽는다.
      const { status, usage, model, tier } = (report as CallReport | null) ?? {
        status: null,
        usage: null,
        model: null,
        tier: null,
      };
      // 다른 모델이나 요금 등급이 답했으면 우리 단가로 셀 수 없다. 버린 답도 확인한다.
      const odd =
        (model !== null || result.ok) && !model?.startsWith(EVALUATION_MODELS[plan.model].id)
          ? "unexpected_model"
          : (tier !== null || result.ok) && tier !== "default"
            ? "unexpected_tier"
            : null;
      // 사용량을 모르면 공급자가 처리했을 수 있으므로 최대 비용을 그대로 둔다.
      const settled = usage && !odd ? costOf(plan.model, usage) : null;
      const cost = settled ?? call.maxCost;
      if (settled !== null) ledger.settle(id, settled);
      if (model) served.add(model);
      const judged: Judged[] = result.ok
        ? grade(call, result.text)
        : call.parts
            .filter((part) => part.plan)
            .map((part) => ({
              id: part.id,
              outcome: result.reason === "invalid_output" ? "rejected" : "failed",
              code: status && status !== 200 ? `http_${status}` : result.reason,
              answer: null,
            }));
      for (const [i, value] of judged.entries()) {
        const attempt = { ...value, cost: i === 0 ? cost : 0 };
        attempts.push(attempt);
        options.onAttempt?.(attempt);
      }
      failures = result.ok || result.reason === "invalid_output" ? 0 : failures + 1;
      // 키나 요청 형식이 잘못됐으면 다시 물어도 같으므로 바로 멈춘다.
      if (status && status >= 400 && status < 500 && status !== 429) stopped = `http_${status}`;
      else if (failures >= 3) stopped = "repeated_failure";
      // 계산한 최대 비용이나 요청한 모델과 다르면 나머지 비용도 믿을 수 없다.
      else if (cost > call.maxCost) stopped = "cost_over_estimate";
      else if (odd) stopped = odd;
      if (stopped) break run;
    }
  }
  const count = (outcome: Outcome) => attempts.filter((a) => a.outcome === outcome).length;
  const skipped = (answerable: boolean) =>
    plan.skipped.filter((p) => p.expected.clauses.length > 0 === answerable).length * plan.repeat;
  return {
    version: AI_FEATURES["helpdesk.evaluation"].version,
    suite: plan.suite,
    grading: "자동 채점이며 사람이 답을 읽고 확인하기 전이다",
    model: plan.model,
    served: [...served],
    repeat: plan.repeat,
    stopped,
    // 호출 수. 아래 결과는 용건 수로 센다.
    planned: plan.calls.length * plan.repeat,
    called,
    ...plan.summary,
    // 보내지 않은 용건 가운데 답이 있는 것은 놓친 것이다. 결과와 같은 분모로 센다.
    notCalled: { correct: skipped(false), missed: skipped(true) },
    results: {
      correct: count("correct"),
      wrong: count("wrong"),
      missed: count("missed"),
      rejected: count("rejected"),
      failed: count("failed"),
    },
    cost: attempts.reduce((sum, a) => sum + a.cost, 0),
    attempts,
  };
}
