import { helpdeskModelConfig } from "@/config/env";
import {
  inputUpperBound,
  questionPolicy,
  selectEvidence,
  validateOutput,
} from "@/modules/helpdesk/answer-policy";
import { MockHelpdeskModel, modelRequest } from "@/modules/helpdesk/model";
import { type Evaluation, HELPDESK_EVALUATION } from "./helpdesk-evaluation";
import {
  HELPDESK_TEMPORAL_EVALUATION,
  syntheticCandidates,
  type TemporalEvaluation,
} from "./helpdesk-temporal-evaluation";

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
    const policy = questionPolicy(c.question);
    if (policy.reason) return result(policy.reason === c.expected, policy.reason);
    stage = "synthetic_selection";
    const sources = "candidates" in c ? syntheticCandidates(c) : c.sources;
    if ("allowedIds" in c) {
      const actual = sources.map((s) => s.clauseId).sort();
      if (JSON.stringify(actual) !== JSON.stringify([...c.allowedIds].sort()))
        return result(false, "selection_mismatch");
    }
    stage = "evidence";
    const evidence = selectEvidence(policy.question, sources);
    if (evidence.reason) return result(evidence.reason === c.expected, evidence.reason);
    stage = "input";
    if (inputUpperBound(policy.question, evidence.sources) > 8000)
      return result(false, "input_limit");
    stage = "mock_output";
    const raw = await generate(
      modelRequest(policy.question, evidence.sources),
      new AbortController().signal,
    );
    const output = validateOutput(
      typeof raw === "string" ? JSON.parse(raw) : raw,
      evidence.sources,
    );
    if (!output) return result(false, "invalid_output");
    const passed =
      c.expected === "answer" &&
      output.decision === "answer" &&
      output.answer === c.quote &&
      output.citations.length === 1 &&
      output.citations[0].id === evidence.sources[0].clauseId &&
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
    suite: "helpdesk-offline-v1",
    mode: "mock",
    selection: "synthetic-only-not-database-or-rls",
    modelConfigVersion: helpdeskModelConfig({}).version,
    actualModelQuality: "not_measured",
    actualTokens: "not_measured",
    actualCost: "not_measured",
    total: cases.length,
    passed,
    failed: cases.length - passed,
    results,
  } as const;
}
