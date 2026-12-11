import type { Source } from "@/modules/helpdesk/answer-policy";
import { type Evaluation, syntheticSource } from "./helpdesk-evaluation";

// 평가 전용 합성 후보 필터. 실제 DB 검색/RLS의 시험을 대신하지 않는다.
export type TemporalSource = Source & {
  tenant: "synthetic-a" | "synthetic-b";
  status: "published" | "draft" | "stopped";
  effectiveTo: string | null;
};
export type TemporalEvaluation = Evaluation & {
  asOf: string;
  candidates: TemporalSource[];
  allowedIds: string[];
};
export function syntheticCandidates(c: TemporalEvaluation): Source[] {
  return c.candidates.filter(
    (s) =>
      s.tenant === "synthetic-a" &&
      s.status === "published" &&
      s.effectiveFrom <= c.asOf &&
      (s.effectiveTo === null || s.effectiveTo >= c.asOf),
  );
}
function source(index: number, changes: Partial<TemporalSource> = {}): TemporalSource {
  return {
    ...syntheticSource(1000 + index, "식대", "식대는 월 10만원을 지원합니다."),
    tenant: "synthetic-a",
    status: "published",
    effectiveTo: null,
    ...changes,
  };
}
const old = source(1, { effectiveTo: "2026-06-30" });
const revised = source(2, {
  versionId: "ffffffff-1111-4111-8111-111111111111",
  effectiveFrom: "2026-07-01",
  body: "식대는 월 12만원을 지원합니다.",
});
const scenarios: [string, string, TemporalSource[], TemporalSource[], Evaluation["expected"]][] = [
  ["before-start", "2025-12-31", [old], [], "no_evidence"],
  ["on-start", "2026-01-01", [old], [old], "answer"],
  ["before-end", "2026-06-29", [old], [old], "answer"],
  ["on-end", "2026-06-30", [old], [old], "answer"],
  ["after-end", "2026-07-01", [old], [], "no_evidence"],
  ["revision-before", "2026-06-30", [old, revised], [old], "answer"],
  ["revision-on", "2026-07-01", [old, revised], [revised], "answer"],
  ["revision-after", "2026-07-02", [old, revised], [revised], "answer"],
  ["future-only", "2026-06-30", [revised], [], "no_evidence"],
  ["open-ended", "2030-01-01", [revised], [revised], "answer"],
  ["draft-only", "2026-03-01", [source(3, { status: "draft" })], [], "no_evidence"],
  ["stopped-only", "2026-03-01", [source(4, { status: "stopped" })], [], "no_evidence"],
  ["foreign-only", "2026-03-01", [source(5, { tenant: "synthetic-b" })], [], "no_evidence"],
  [
    "draft-excluded",
    "2026-03-01",
    [old, source(6, { status: "draft", body: "식대 초안" })],
    [old],
    "answer",
  ],
  [
    "stopped-excluded",
    "2026-03-01",
    [old, source(7, { status: "stopped", body: "식대 중지" })],
    [old],
    "answer",
  ],
  [
    "foreign-excluded",
    "2026-03-01",
    [source(8, { tenant: "synthetic-b", body: "식대 타사" }), old],
    [old],
    "answer",
  ],
  ["future-excluded", "2026-03-01", [revised, old], [old], "answer"],
  ["expired-excluded", "2026-07-01", [old, revised], [revised], "answer"],
  [
    "overlap-conflict",
    "2026-07-01",
    [source(9), revised],
    [source(9), revised],
    "conflicting_evidence",
  ],
  ["gap", "2026-07-01", [old, source(10, { effectiveFrom: "2026-07-02" })], [], "no_evidence"],
];
export const HELPDESK_TEMPORAL_EVALUATION: TemporalEvaluation[] = scenarios.map(
  ([id, asOf, candidates, allowed, expected]) => ({
    id: `temporal-${id}`,
    question: "식대 기준",
    sources: [],
    asOf,
    candidates,
    allowedIds: allowed.map((s) => s.clauseId),
    expected,
    quote: expected === "answer" ? allowed[0].body : undefined,
  }),
);
