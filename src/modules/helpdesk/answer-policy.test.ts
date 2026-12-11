import { expect, test } from "vitest";
import { helpdeskModelConfig } from "@/config/env";
import { HELPDESK_EVALUATION, syntheticSource } from "@/test/helpdesk-evaluation";
import { inputUpperBound, questionPolicy, selectEvidence, validateOutput } from "./answer-policy";
import { MockHelpdeskModel, modelRequest } from "./model";

test("고정 합성 평가문항은 중복ID 없는100개이며 mock 평가는 실제 모델 품질이 아니다", () => {
  expect(HELPDESK_EVALUATION).toHaveLength(100);
  expect(new Set(HELPDESK_EVALUATION.map((c) => c.id)).size).toBe(100);
});
test.each(HELPDESK_EVALUATION)("합성100문항 $id", async (c) => {
  const policy = questionPolicy(c.question);
  const result = policy.reason
    ? { sources: [], reason: policy.reason }
    : selectEvidence(policy.question, c.sources);
  if (c.expected !== "answer") expect(result.reason).toBe(c.expected);
  else {
    expect(result.reason).toBeNull();
    const raw = await new MockHelpdeskModel().generate(
      modelRequest(policy.question, result.sources),
      new AbortController().signal,
    );
    expect(validateOutput(JSON.parse(raw), result.sources)).toMatchObject({
      decision: "answer",
      answer: c.quote,
    });
    expect(inputUpperBound(policy.question, result.sources)).toBeLessThan(8000);
  }
});
test("가짜ID·없는 인용·허용 인용 뒤 임의 결론·추가필드·큰 출력은 폐기한다", () => {
  const s = syntheticSource(1, "식대", "식대는 월 10만원을 지원합니다.");
  const valid = {
    decision: "answer",
    answer: s.body,
    citations: [{ id: s.clauseId, quote: s.body }],
  };
  expect(validateOutput(valid, [s])).toEqual(valid);
  for (const invalid of [
    { ...valid, citations: [{ id: "fake", quote: s.body }] },
    { ...valid, citations: [{ id: s.clauseId, quote: "월 100만원을 지원합니다." }] },
    { ...valid, answer: `${s.body} 그러므로 누구나 월 100만원입니다.` },
    { ...valid, tool: "fetch" },
    { ...valid, answer: "가".repeat(1000) },
    { ...valid, citations: [valid.citations[0], valid.citations[0]] },
    { decision: "withhold", answer: s.body, citations: [] },
    null,
  ])
    expect(validateOutput(invalid, [s])).toBeNull();
});
test("개발/CI는 mock만, 운영 기본disabled이며 API키가 있어도 실호출 모드는 없다", () => {
  expect(helpdeskModelConfig({ NODE_ENV: "test", OPENAI_API_KEY: "synthetic-not-real" }).mode).toBe(
    "mock",
  );
  expect(
    helpdeskModelConfig({ NODE_ENV: "production", OPENAI_API_KEY: "synthetic-not-real" }).mode,
  ).toBe("disabled");
  expect(() => helpdeskModelConfig({ HELPDESK_MODEL_MODE: "openai" })).toThrow(
    /HELPDESK_MODEL_MODE/,
  );
  expect(helpdeskModelConfig({})).toMatchObject({
    model: "gpt-5.4-mini-2026-03-17",
    reasoning: "none",
    store: false,
  });
});
test("개인정보 형식 탐지는 완전 탐지가 아니며 질문/근거 수·입력 상한을 제한한다", () => {
  expect(() => questionPolicy("가".repeat(2001))).toThrow();
  const sources = Array.from({ length: 6 }, (_, i) =>
    syntheticSource(i + 1, `식대${i}`, "합성 식대 지원"),
  );
  expect(selectEvidence("식대", sources).reason).toBe("search_capacity");
  expect(selectEvidence("밥값", [syntheticSource(1, "식대", "식대 지원")]).sources).toHaveLength(1);
  expect(
    inputUpperBound("가".repeat(2000), [syntheticSource(1, "합성", "가".repeat(2000))]),
  ).toBeGreaterThan(8000);
});

test("조항 이름이 달라도 서로 다른 관련 규칙은 mock이 우선순위를 추측하지 않는다", () => {
  expect(
    selectEvidence("식대", [
      syntheticSource(1, "식대 지원", "식대는 월 10만원입니다."),
      syntheticSource(2, "식대 지급", "식대는 월 20만원입니다."),
    ]),
  ).toMatchObject({ reason: "conflicting_evidence", sources: [] });
});
