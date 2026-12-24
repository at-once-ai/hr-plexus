import type { PackageEdit, PolicyPackage } from "@/modules/helpdesk/client";

// 편집 화면의 메모리 형식이다. 반복 입력칸을 구분할 id를 붙이며 저장할 때 뺀다.
type Line = { id: string; text: string };
export type EditorDocument = {
  -readonly [K in keyof PolicyPackage["bundle"]["documents"][number]]: K extends "clauses"
    ? { key: string; name: string; body: string }[]
    : PolicyPackage["bundle"]["documents"][number][K];
};
export type EditorCase = {
  id: string;
  asOf: string;
  question: string;
  history: (Line & { role: "user" | "assistant" })[];
  route: "answer" | "clarify" | "handoff";
  mustInclude: Line[];
  mustNotInclude: Line[];
  citations: { documentKey: string; clauseKey: string }[];
};
export type EditorState = {
  tenantId: string;
  draftId: string | null;
  revision: number;
  displayName: string;
  bundleKey: string;
  bundleRevision: number;
  evaluationKey: string;
  evaluationRevision: number;
  purpose: "adjustment" | "holdout";
  documents: EditorDocument[];
  cases: EditorCase[];
};
export const line = (text = ""): Line => ({ id: crypto.randomUUID(), text });
// 읽기 전용 목록은 서버가 준 순서가 곧 위치다.
export const numbered = <T>(items: readonly T[]) =>
  items.map((item, i) => ({ item, number: i + 1 }));
const today = () => new Date().toLocaleDateString("sv-SE");

export const newClause = () => ({ key: `c-${crypto.randomUUID()}`, name: "", body: "" });
export const newDocument = (): EditorDocument => ({
  key: `d-${crypto.randomUUID()}`,
  title: "",
  kind: "company",
  source: "",
  reviewedOn: null,
  applicability: "",
  effectiveFrom: "",
  effectiveTo: null,
  clauses: [newClause()],
});
export const newCase = (): EditorCase => ({
  id: `q-${crypto.randomUUID()}`,
  asOf: today(),
  question: "",
  history: [],
  route: "answer",
  mustInclude: [line()],
  mustNotInclude: [],
  citations: [],
});
export const newEditor = (tenantId: string): EditorState => ({
  tenantId,
  draftId: null,
  revision: 0,
  displayName: "",
  bundleKey: `b-${crypto.randomUUID()}`,
  bundleRevision: 1,
  evaluationKey: `e-${crypto.randomUUID()}`,
  evaluationRevision: 1,
  purpose: "holdout",
  documents: [newDocument()],
  cases: [newCase()],
});
// 비워 둔 줄은 입력하지 않은 것으로 본다.
const texts = (values: Line[]) => values.map((v) => v.text).filter((v) => v.trim() !== "");
// 저장된 판은 바꾸지 않는다. 규정이나 정답셋을 고치면 양쪽 모두 다음 판으로 올린다.
export const editorOf = (tenantId: string, value: PackageEdit): EditorState => ({
  tenantId,
  draftId: value.id,
  revision: value.revision,
  displayName: value.displayName,
  bundleKey: value.bundle.key,
  bundleRevision: value.bundle.revision + 1,
  evaluationKey: value.evaluation.key,
  evaluationRevision: value.evaluation.revision + 1,
  purpose: value.evaluation.purpose,
  documents: value.bundle.documents.map((d) => ({
    ...d,
    clauses: d.clauses.map((c) => ({ ...c })),
  })),
  cases: value.evaluation.cases.map((c) => ({
    id: c.id,
    asOf: c.asOf,
    question: c.question,
    history: c.history.map((h) => ({ ...line(h.content), role: h.role })),
    route: c.expected.route,
    mustInclude: c.expected.mustInclude.map((v) => line(v)),
    mustNotInclude: c.expected.mustNotInclude.map((v) => line(v)),
    citations: c.expected.citations.map((r) => ({ ...r })),
  })),
});
export const packageOf = (e: EditorState): PolicyPackage => ({
  schemaVersion: 1,
  tenantId: e.tenantId,
  bundle: { key: e.bundleKey, revision: e.bundleRevision, documents: e.documents },
  evaluation: {
    key: e.evaluationKey,
    revision: e.evaluationRevision,
    bundleKey: e.bundleKey,
    bundleRevision: e.bundleRevision,
    purpose: e.purpose,
    cases: e.cases.map((c) => ({
      id: c.id,
      asOf: c.asOf,
      question: c.question,
      history: c.history.map((h) => ({ role: h.role, content: h.text })),
      expected: {
        route: c.route,
        mustInclude: texts(c.mustInclude),
        mustNotInclude: texts(c.mustNotInclude),
        citations: c.citations,
      },
    })),
  },
});
// 가져오기 화면에 보여 주는 합성 예시다. 형식이 바뀌면 시험이 실패한다.
export const samplePackage = (tenantId: string): PolicyPackage => ({
  schemaVersion: 1,
  tenantId,
  bundle: {
    key: "benefits",
    revision: 1,
    documents: [
      {
        key: "education",
        title: "교육지원 규정(예시)",
        kind: "company",
        source: "사내 규정집",
        reviewedOn: null,
        applicability: "정규직",
        effectiveFrom: "2026-01-01",
        effectiveTo: null,
        clauses: [{ key: "limit", name: "지원 한도", body: "교육비는 연 100만원까지 지원합니다." }],
      },
    ],
  },
  evaluation: {
    key: "benefits-check",
    revision: 1,
    bundleKey: "benefits",
    bundleRevision: 1,
    purpose: "holdout",
    cases: [
      {
        id: "education-limit",
        asOf: "2026-12-01",
        question: "교육비는 얼마까지 지원되나요?",
        history: [],
        expected: {
          route: "answer",
          mustInclude: ["연 100만원"],
          mustNotInclude: [],
          citations: [{ documentKey: "education", clauseKey: "limit" }],
        },
      },
    ],
  },
});
