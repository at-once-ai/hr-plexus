import { AI_FEATURES } from "@/modules/ai";
import { inputUpperBound, policyReason, validateOutput } from "@/modules/helpdesk/answer-policy";
import { blockedReason, planTurn } from "@/modules/helpdesk/conversation";
import { conversationRequest, MockHelpdeskModel } from "@/modules/helpdesk/model";
import { type Evaluation, HELPDESK_EVALUATION } from "./helpdesk-evaluation";
import {
  HELPDESK_TEMPORAL_EVALUATION,
  syntheticCandidates,
  type TemporalEvaluation,
} from "./helpdesk-temporal-evaluation";
import { SINGLE } from "./single-question";

type Stage = "policy" | "synthetic_selection" | "evidence" | "input" | "mock_output";
export type CaseResult = { id: string; passed: boolean; stage: Stage; code: string };
type Generate = MockHelpdeskModel["generate"];

// 호출자가 제공하는 오류 메시지/모델 원문은 어떤 경로에서도 보고하지 않는다.
export async function evaluateCase(
  c: Evaluation | TemporalEvaluation,
  generate: Generate,
): Promise<CaseResult> {
  let stage: Stage = "policy";
  const result = (passed: boolean, code: string): CaseResult => ({ id: c.id, passed, stage, code });
  try {
    const turn = { ...SINGLE, question: c.question };
    const blocked = blockedReason(turn);
    if (blocked) return result(blocked === c.expected, blocked);
    stage = "synthetic_selection";
    const sources = "candidates" in c ? syntheticCandidates(c) : c.sources;
    if ("allowedIds" in c) {
      const actual = sources.map((s) => s.clauseId).sort();
      if (JSON.stringify(actual) !== JSON.stringify([...c.allowedIds].sort()))
        return result(false, "selection_mismatch");
    }
    // 직원 질문을 실제로 처리하는 대화 판정과 같은 함수를 쓴다.
    stage = policyReason(c.question) ? "policy" : "evidence";
    const plans = planTurn(turn, sources);
    if (!Array.isArray(plans)) return result(plans === c.expected, plans);
    if (plans.length !== 1) return result(false, "split");
    const [plan] = plans;
    if (plan.status !== "answer") {
      // 충돌하는 조항은 숨기거나 단정하지 않고 고르게 해야 한다.
      const shown = plan.reason !== "conflicting_evidence" || plan.status === "clarify";
      return result(shown && plan.reason === c.expected, plan.reason ?? "none");
    }
    stage = "input";
    const request = conversationRequest(plans);
    if (inputUpperBound(request) > 8000) return result(false, "input_limit");
    stage = "mock_output";
    const raw = await generate(request.issues[0], new AbortController().signal);
    const output = validateOutput(typeof raw === "string" ? JSON.parse(raw) : raw, plan.sources);
    if (!output) return result(false, "invalid_output");
    const passed =
      c.expected === "answer" &&
      output.decision === "answer" &&
      output.answer === c.quote &&
      output.citations.length === 1 &&
      output.citations[0].id === plan.sources[0].clauseId &&
      output.citations[0].quote === c.quote;
    return result(passed, output.decision);
  } catch {
    return result(false, "evaluation_error");
  }
}

export async function evaluateOffline() {
  const model = new MockHelpdeskModel();
  const cases = [...HELPDESK_EVALUATION, ...HELPDESK_TEMPORAL_EVALUATION];
  const results: CaseResult[] = [];
  for (const c of cases) results.push(await evaluateCase(c, model.generate.bind(model)));
  const passed = results.filter((r) => r.passed).length;
  return {
    suite: "helpdesk-offline-v2",
    mode: "mock",
    selection: "synthetic-only-not-database-or-rls",
    modelConfigVersion: AI_FEATURES["helpdesk.conversation"].version,
    actualModelQuality: "not_measured",
    actualTokens: "not_measured",
    actualCost: "not_measured",
    total: cases.length,
    passed,
    failed: cases.length - passed,
    results,
  } as const;
}
