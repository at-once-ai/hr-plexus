import http from "node:http";
import https from "node:https";
import { describe, expect, test, vi } from "vitest";
import {
  type PackagePublication,
  POLICY_PACKAGE_LIMITS,
  type PolicyPackage,
  parsePolicyPackage,
  planPolicyPackageUpdate,
  selectPublishedPackageClauses,
} from "./policy-package";

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-1111-4111-8111-111111111111";
const C = "cccccccc-1111-4111-8111-111111111111";

// 이번 시험만을 위한 합성 규정. 제품 기본값·실제 회사 자료·교육용 holdout이 아니다.
function sample(tenantId = A) {
  return {
    schemaVersion: 1,
    tenantId,
    bundle: {
      key: "benefits",
      revision: 1,
      documents: [
        {
          key: "education",
          title: "합성 교육지원 규정",
          kind: "company",
          source: "합성 시험자료",
          reviewedOn: null as string | null,
          applicability: "합성 전사 기준",
          effectiveFrom: "2026-01-01",
          effectiveTo: null as string | null,
          clauses: [
            {
              key: "limit",
              name: "지원 한도",
              body: "교육비는 연 100만원 한도로 사전 승인이 필요합니다.",
            },
          ],
        },
      ],
    },
    evaluation: {
      key: "benefits-tests",
      revision: 1,
      bundleKey: "benefits",
      bundleRevision: 1,
      purpose: "holdout",
      cases: [
        {
          id: "education-limit",
          asOf: "2026-12-24",
          question: "교육비 얼마나 지원되나요?",
          history: [] as { role: string; content: string }[],
          expected: {
            route: "answer",
            mustInclude: ["연 100만원", "사전 승인"],
            mustNotInclude: ["승인 없이 지급"],
            citations: [{ documentKey: "education", clauseKey: "limit" }],
          },
        },
      ],
    },
  };
}
type Sample = ReturnType<typeof sample>;
const parse = (input: unknown, tenantId = A) => parsePolicyPackage(JSON.stringify(input), tenantId);
function publication(
  p: PolicyPackage,
  overrides: Partial<PackagePublication> = {},
): PackagePublication {
  return {
    tenantId: p.tenantId,
    bundleKey: p.bundle.key,
    revision: p.bundle.revision,
    status: "published",
    stoppedDocumentKeys: [],
    ...overrides,
  };
}
function update(input: Sample) {
  input.bundle.revision++;
  input.evaluation.bundleRevision++;
  input.evaluation.revision++;
  return input;
}

test("규정·문항/조항 안정키·묶음 버전과 평가 용도를 보존하고 깊게 고정한다", () => {
  const raw = sample();
  const p = parse(raw);
  expect(p).toEqual(raw);
  expect(Object.isFrozen(p.bundle.documents[0].clauses[0])).toBe(true);
  expect(Object.isFrozen(p.evaluation.cases[0].expected.citations)).toBe(true);
  expect(() => Reflect.set(p.bundle.documents[0].clauses[0], "body", "무음 수정")).not.toThrow();
  expect(p.bundle.documents[0].clauses[0].body).toBe(raw.bundle.documents[0].clauses[0].body);
  raw.bundle.documents[0].clauses[0].body = "원래 객체 변경";
  expect(p.bundle.documents[0].clauses[0].body).not.toBe("원래 객체 변경");
});

test("A/B/C 회사에 같은 질문을 넣어도 규정 근거와 평가 기준을 서로 보충하지 않는다", () => {
  const a = sample(A);
  const b = sample(B);
  b.bundle.documents[0].clauses[0].body = "교육비는 연 50만원 한도이며 수습기간은 제외합니다.";
  b.evaluation.cases[0].expected.mustInclude = ["연 50만원", "수습기간 제외"];
  const c = sample(C);
  c.bundle.documents = [];
  c.evaluation.cases[0].expected = {
    route: "handoff",
    citations: [],
    mustInclude: ["확인 필요"],
    mustNotInclude: ["제도 없음", "100만원", "50만원"],
  };
  for (const [raw, expected] of [
    [a, "100만원"],
    [b, "50만원"],
    [c, null],
  ] as const) {
    const p = parse(raw, raw.tenantId);
    const sources = selectPublishedPackageClauses(p, publication(p), "2026-12-24");
    if (expected) {
      expect(sources).toHaveLength(1);
      expect(sources[0].body).toContain(expected);
      expect(sources[0].tenantId).toBe(raw.tenantId);
    } else expect(sources).toEqual([]);
  }
  expect(() => parse(b, A)).toThrow();
  const p = parse(a);
  expect(() =>
    selectPublishedPackageClauses(p, publication(p, { tenantId: B }), "2026-12-24"),
  ).toThrow();
});

describe("전용 JSON 입력 경계", () => {
  test.each([
    ["중복키", '{"schemaVersion":1,"schemaVersion":1}'],
    ["이스케이프 중복키", '{"schemaVersion":1,"schema\\u0056ersion":1}'],
    ["깊이 초과", `${"[".repeat(34)}0${"]".repeat(34)}`],
    ["형식 손상", '{"question":"원문비밀"'],
    ["오염키", '{"__proto__":{"polluted":true}}'],
    ["후행값", `${JSON.stringify(sample())} null`],
    ["null", "null"],
    ["배열", "[]"],
  ])("%s 거부·오류 원문 비노출", (_, text) => {
    expect(() => parsePolicyPackage(text, A)).toThrow(/규정 묶음/);
    try {
      parsePolicyPackage(text, A);
    } catch (e) {
      expect((e as Error).message).not.toContain("원문비밀");
    }
    expect(Object.hasOwn({}, "polluted")).toBe(false);
  });

  test("파싱 전 문자·UTF-8 바이트 한도를 적용한다", () => {
    expect(() => parsePolicyPackage(" ".repeat(POLICY_PACKAGE_LIMITS.bytes + 1), A)).toThrow(
      /1MiB/,
    );
    expect(() => parsePolicyPackage(`"${"가".repeat(400_000)}"`, A)).toThrow(/1MiB/);
    expect(() => parsePolicyPackage(undefined as unknown as string, A)).toThrow(/1MiB/);
  });

  const invalidCases: [string, (p: Sample) => void][] = [
    [
      "형식버전",
      (p) => {
        p.schemaVersion = 2;
      },
    ],
    [
      "회사UUID",
      (p) => {
        p.tenantId = "임의회사";
      },
    ],
    [
      "추가루트필드",
      (p) => {
        Object.assign(p, { published: true });
      },
    ],
    [
      "게시강제필드",
      (p) => {
        Object.assign(p.bundle, { status: "published" });
      },
    ],
    [
      "조항추가필드",
      (p) => {
        Object.assign(p.bundle.documents[0].clauses[0], { tool: "fetch" });
      },
    ],
    [
      "문항추가필드",
      (p) => {
        Object.assign(p.evaluation.cases[0], { passed: true });
      },
    ],
    [
      "문서추가필드",
      (p) => {
        Object.assign(p.bundle.documents[0], { tenantId: B });
      },
    ],
    [
      "기대답추가필드",
      (p) => {
        Object.assign(p.evaluation.cases[0].expected, { answer: "고정정답" });
      },
    ],
    [
      "묶음참조",
      (p) => {
        p.evaluation.bundleKey = "other";
      },
    ],
    [
      "버전참조",
      (p) => {
        p.evaluation.bundleRevision = 2;
      },
    ],
    [
      "0버전",
      (p) => {
        p.bundle.revision = 0;
      },
    ],
    [
      "소수버전",
      (p) => {
        p.evaluation.revision = 1.5;
      },
    ],
    [
      "과대버전",
      (p) => {
        p.evaluation.revision = 2_000_000_000;
      },
    ],
    [
      "빈문서key",
      (p) => {
        p.bundle.documents[0].key = "";
      },
    ],
    [
      "경로key",
      (p) => {
        p.bundle.key = "../secret";
      },
    ],
    [
      "긴key",
      (p) => {
        p.evaluation.key = "a".repeat(51);
      },
    ],
    [
      "중복문서",
      (p) => {
        p.bundle.documents.push(structuredClone(p.bundle.documents[0]));
      },
    ],
    [
      "중복조항",
      (p) => {
        p.bundle.documents[0].clauses.push(structuredClone(p.bundle.documents[0].clauses[0]));
      },
    ],
    [
      "중복문항",
      (p) => {
        p.evaluation.cases.push(structuredClone(p.evaluation.cases[0]));
      },
    ],
    [
      "빈문항",
      (p) => {
        p.evaluation.cases = [];
      },
    ],
    [
      "빈조항",
      (p) => {
        p.bundle.documents[0].clauses = [];
      },
    ],
    [
      "빈제목",
      (p) => {
        p.bundle.documents[0].title = " ";
      },
    ],
    [
      "긴제목",
      (p) => {
        p.bundle.documents[0].title = "가".repeat(101);
      },
    ],
    [
      "긴본문",
      (p) => {
        p.bundle.documents[0].clauses[0].body = "가".repeat(2001);
      },
    ],
    [
      "제어문자",
      (p) => {
        p.bundle.documents[0].clauses[0].body = "금지\u0000문자";
      },
    ],
    [
      "긴질문",
      (p) => {
        p.evaluation.cases[0].question = "가".repeat(2001);
      },
    ],
    [
      "없는날짜",
      (p) => {
        p.evaluation.cases[0].asOf = "2026-02-29";
      },
    ],
    [
      "역전기간",
      (p) => {
        p.bundle.documents[0].effectiveTo = "2025-12-31";
      },
    ],
    [
      "만료근거참조",
      (p) => {
        p.bundle.documents[0].effectiveTo = "2026-12-23";
      },
    ],
    [
      "미래근거참조",
      (p) => {
        p.bundle.documents[0].effectiveFrom = "2026-12-25";
      },
    ],
    [
      "미채택템플릿참조",
      (p) => {
        p.bundle.documents[0].kind = "template";
      },
    ],
    [
      "출처없는법령",
      (p) => {
        p.bundle.documents[0].kind = "law_reference";
        p.bundle.documents[0].source = "";
      },
    ],
    [
      "검토없는법령",
      (p) => {
        p.bundle.documents[0].kind = "law_reference";
      },
    ],
    [
      "적용조건없는법령",
      (p) => {
        const d = p.bundle.documents[0];
        d.kind = "law_reference";
        d.reviewedOn = "2026-01-01";
        d.applicability = "";
      },
    ],
    [
      "잘못된검토일",
      (p) => {
        p.bundle.documents[0].reviewedOn = "2026-13-01";
      },
    ],
    [
      "없는범주",
      (p) => {
        p.bundle.documents[0].kind = "unknown";
      },
    ],
    [
      "없는처리",
      (p) => {
        p.evaluation.cases[0].expected.route = "execute";
      },
    ],
    [
      "없는용도",
      (p) => {
        p.evaluation.purpose = "train-all";
      },
    ],
    [
      "없는문서참조",
      (p) => {
        p.evaluation.cases[0].expected.citations[0].documentKey = "missing";
      },
    ],
    [
      "없는조항참조",
      (p) => {
        p.evaluation.cases[0].expected.citations[0].clauseKey = "missing";
      },
    ],
    [
      "중복참조",
      (p) => {
        p.evaluation.cases[0].expected.citations.push({
          documentKey: "education",
          clauseKey: "limit",
        });
      },
    ],
    [
      "무근거답변",
      (p) => {
        p.evaluation.cases[0].expected.citations = [];
      },
    ],
    [
      "기준없는답변",
      (p) => {
        p.evaluation.cases[0].expected.mustInclude = [];
      },
    ],
    [
      "상반기준",
      (p) => {
        p.evaluation.cases[0].expected.mustNotInclude.push("연 100만원");
      },
    ],
    [
      "중복기준",
      (p) => {
        p.evaluation.cases[0].expected.mustInclude.push("연 100만원");
      },
    ],
    [
      "대화역할",
      (p) => {
        p.evaluation.cases[0].history.push({ role: "system", content: "권한 우회" });
      },
    ],
    [
      "긴대화",
      (p) => {
        p.evaluation.cases[0].history.push({ role: "user", content: "가".repeat(2001) });
      },
    ],
    [
      "대화회수",
      (p) => {
        p.evaluation.cases[0].history = Array.from({ length: 5 }, () => ({
          role: "user",
          content: "질문",
        }));
      },
    ],
    [
      "기준항목수",
      (p) => {
        p.evaluation.cases[0].expected.mustInclude = Array.from(
          { length: 21 },
          (_, i) => `기준${i}`,
        );
      },
    ],
    [
      "문서수",
      (p) => {
        p.bundle.documents = Array.from({ length: 11 }, (_, i) => ({
          ...p.bundle.documents[0],
          key: `doc-${i}`,
        }));
      },
    ],
    [
      "조항수",
      (p) => {
        p.bundle.documents[0].clauses = Array.from({ length: 101 }, (_, i) => ({
          key: `clause-${i}`,
          name: "조항",
          body: "합성내용",
        }));
      },
    ],
    [
      "문항수",
      (p) => {
        p.evaluation.cases = Array.from({ length: 101 }, (_, i) => ({
          ...p.evaluation.cases[0],
          id: `case-${i}`,
        }));
      },
    ],
  ];
  test.each(invalidCases)("%s 무음 수정 없이 거부", (_, mutate) => {
    const input = sample();
    mutate(input);
    expect(() => parse(input)).toThrow();
  });
});

test.each(["draft", "stopped"] as const)("%s 묶음은 출처를 선택하지 않는다", (status) => {
  const p = parse(sample());
  expect(selectPublishedPackageClauses(p, publication(p, { status }), "2026-12-24")).toEqual([]);
});
test("중단문서/버전불일치/미래/만료/템플릿은 제외하고 기간 양끝은 포함한다", () => {
  const raw = sample();
  raw.bundle.documents[0].effectiveTo = "2026-12-24";
  const p = parse(raw);
  expect(selectPublishedPackageClauses(p, publication(p), "2026-01-01")).toHaveLength(1);
  expect(selectPublishedPackageClauses(p, publication(p), "2026-12-24")).toHaveLength(1);
  expect(selectPublishedPackageClauses(p, publication(p), "2025-12-31")).toEqual([]);
  expect(selectPublishedPackageClauses(p, publication(p), "2026-12-25")).toEqual([]);
  expect(
    selectPublishedPackageClauses(
      p,
      publication(p, { stoppedDocumentKeys: ["education"] }),
      "2026-12-24",
    ),
  ).toEqual([]);
  expect(selectPublishedPackageClauses(p, publication(p, { revision: 2 }), "2026-12-24")).toEqual(
    [],
  );
  const template = structuredClone(raw.bundle.documents[0]);
  template.kind = "template";
  template.key = "unadopted";
  raw.bundle.documents.push(template);
  const law = structuredClone(raw.bundle.documents[0]);
  law.kind = "law_reference";
  law.key = "law";
  law.reviewedOn = "2026-01-01";
  raw.bundle.documents.push(law);
  const mixed = parse(raw);
  const sources = selectPublishedPackageClauses(mixed, publication(mixed), "2026-12-24");
  expect(sources.map((s) => s.documentKey)).toEqual(["education", "law"]);
  expect(sources[1]).toMatchObject({
    source: "합성 시험자료",
    reviewedOn: "2026-01-01",
    applicability: "합성 전사 기준",
  });
});

test("최종평가의 질문/기대답/대화는 규정 출처 투영에 포함되지 않는다", () => {
  const raw = sample();
  raw.evaluation.cases[0].question = "최종평가_질문_비공개";
  raw.evaluation.cases[0].expected.mustInclude = ["최종평가_정답_비공개"];
  raw.evaluation.cases[0].history = [{ role: "user", content: "최종평가_이력_비공개" }];
  const p = parse(raw);
  const sources = selectPublishedPackageClauses(p, publication(p), "2026-12-24");
  expect(JSON.stringify(sources)).not.toContain("최종평가_");
  expect(Object.keys(sources[0])).not.toContain("evaluation");
  expect(Object.isFrozen(sources[0])).toBe(true);
});

test("각 배열/텍스트의 정확한 허용 상한은 잘라내지 않고 보존한다", () => {
  const raw = sample();
  raw.bundle.key = "a".repeat(50);
  raw.evaluation.bundleKey = raw.bundle.key;
  raw.bundle.documents[0].title = "가".repeat(100);
  raw.bundle.documents[0].clauses = Array.from({ length: 100 }, (_, i) => ({
    key: i === 0 ? "limit" : `clause-${i}`,
    name: "지원 기준",
    body: "합성 지원 기준",
  }));
  raw.bundle.documents[0].clauses[0].body = "가".repeat(2000);
  raw.bundle.documents = Array.from({ length: 10 }, (_, i) => ({
    ...structuredClone(raw.bundle.documents[0]),
    key: i === 0 ? "education" : `doc-${i}`,
  }));
  const c = raw.evaluation.cases[0];
  c.question = "가".repeat(2000);
  c.history = Array.from({ length: 4 }, () => ({ role: "user", content: "이전 질문" }));
  c.expected.mustInclude = Array.from({ length: 20 }, (_, i) => `필수${i}`);
  c.expected.mustNotInclude = Array.from({ length: 20 }, (_, i) => `금지${i}`);
  c.expected.citations = Array.from({ length: 5 }, (_, i) => ({
    documentKey: "education",
    clauseKey: i === 0 ? "limit" : `clause-${i}`,
  }));
  raw.evaluation.cases = Array.from({ length: 100 }, (_, i) => ({
    ...structuredClone(c),
    id: `case-${i}`,
    // 큰 텍스트가 문항 수와 곱해져 총 바이트 한도를 넘지 않도록 한다.
    question: i === 0 ? c.question : "지원 기준은요?",
  }));
  const p = parse(raw);
  expect(p.bundle.documents).toHaveLength(10);
  expect(p.bundle.documents[0].clauses).toHaveLength(100);
  expect(p.bundle.documents[0].clauses[0].body).toHaveLength(2000);
  expect(p.evaluation.cases).toHaveLength(100);
  expect(p.evaluation.cases[0].expected.citations).toHaveLength(5);
  expect(p.evaluation.cases[0].history).toHaveLength(4);
});

test("6개 기대근거·새 참조의 누락·같은 평가판의 근거 버전 변경을 거부한다", () => {
  const raw = sample();
  raw.evaluation.cases[0].expected.citations = Array.from({ length: 6 }, () => ({
    documentKey: "education",
    clauseKey: "limit",
  }));
  expect(() => parse(raw)).toThrow();
  const missing = update(sample());
  missing.bundle.documents[0].clauses[0].key = "renamed";
  expect(() => parse(missing)).toThrow();
  const before = parse(sample());
  const changed = sample();
  changed.bundle.revision = 2;
  changed.evaluation.bundleRevision = 2;
  const after = parse(changed);
  expect(() =>
    planPolicyPackageUpdate(before, after, publication(before), publication(after)),
  ).toThrow();
});

test("중단 key의 순서만 바뀐 것은 변경이 아니고 출처는 평가 용도와 무관하다", () => {
  const raw = sample();
  raw.bundle.documents.push({ ...structuredClone(raw.bundle.documents[0]), key: "other" });
  const p = parse(raw);
  const before = publication(p, { stoppedDocumentKeys: ["education", "other"] });
  const after = publication(p, { stoppedDocumentKeys: ["other", "education"] });
  expect(planPolicyPackageUpdate(p, p, before, after).reasons).toEqual(["evidence_unavailable"]);
  const adjustment = sample();
  adjustment.evaluation.purpose = "adjustment";
  const a = parse(adjustment);
  expect(selectPublishedPackageClauses(a, publication(a), "2026-12-24")).toEqual(
    selectPublishedPackageClauses(parse(sample()), publication(a), "2026-12-24"),
  );
});

test("같은 판·게시스냅샷이면 변경없음이지 기존 평가 통과 보증이 아니다", () => {
  const p = parse(sample());
  expect(planPolicyPackageUpdate(p, p, publication(p), publication(p))).toEqual({
    requiresReview: false,
    reasons: [],
    caseIds: [],
  });
});
test("묶음·문항 개정은 무근거/되묻기 문항까지 재검토하며 내용과 과거 판을 바꾸지 않는다", () => {
  const raw = sample();
  raw.evaluation.cases.push({
    id: "missing-policy",
    asOf: "2026-12-24",
    question: "다른 제도는요?",
    history: [],
    expected: { route: "clarify", mustInclude: ["어떤 제도"], mustNotInclude: [], citations: [] },
  });
  const before = parse(raw);
  const changed = update(structuredClone(raw));
  changed.bundle.documents[0].clauses[0].body = "교육비 연 120만원, 사전 승인";
  changed.evaluation.cases[0].expected.mustInclude = ["연 120만원", "사전 승인"];
  const after = parse(changed);
  const result = planPolicyPackageUpdate(before, after, publication(before), publication(after));
  expect(result).toMatchObject({
    requiresReview: true,
    reasons: ["bundle_changed", "evaluation_changed", "publication_changed"],
    caseIds: ["education-limit", "missing-policy"],
  });
  expect(JSON.stringify(result)).not.toContain("120만원");
  expect(before.bundle.documents[0].clauses[0].body).toContain("100만원");
});
test("정답셋만 새판이면 해당 판의 모든 문항을 재검토한다", () => {
  const before = parse(sample());
  const raw = sample();
  raw.evaluation.revision = 2;
  raw.evaluation.cases[0].question = "지원 한도는요?";
  const after = parse(raw);
  expect(
    planPolicyPackageUpdate(before, after, publication(before), publication(after)).reasons,
  ).toEqual(["evaluation_changed"]);
});
test("게시중단/문서중단과 이미 중단된 근거도 재검토한다", () => {
  const p = parse(sample());
  for (const v of [
    publication(p, { status: "stopped" }),
    publication(p, { stoppedDocumentKeys: ["education"] }),
    publication(p, { revision: 2 }),
  ]) {
    expect(planPolicyPackageUpdate(p, p, publication(p), v)).toMatchObject({
      requiresReview: true,
      caseIds: ["education-limit"],
    });
    expect(planPolicyPackageUpdate(p, p, v, v).requiresReview).toBe(true);
  }
});

test.each([
  [
    "묶음같은판수정",
    (p: Sample) => {
      p.bundle.documents[0].clauses[0].body = "무단 변경";
    },
  ],
  [
    "평가같은판수정",
    (p: Sample) => {
      p.evaluation.cases[0].question = "무단 변경";
    },
  ],
  [
    "용도교체",
    (p: Sample) => {
      p.evaluation.purpose = "adjustment";
      p.evaluation.revision = 2;
    },
  ],
  [
    "다른묶음",
    (p: Sample) => {
      p.bundle.key = "other";
      p.evaluation.bundleKey = "other";
    },
  ],
  [
    "다른평가",
    (p: Sample) => {
      p.evaluation.key = "other";
    },
  ],
] as const)("%s는 새버전/별도자료 없이 교체할 수 없다", (name, mutate) => {
  const before = parse(sample());
  const raw = sample();
  mutate(raw);
  const after = parse(raw);
  expect(() =>
    planPolicyPackageUpdate(before, after, publication(before), publication(after)),
  ).toThrow(name.endsWith("같은판수정") ? /덮어쓸 수 없습니다/ : /key 또는 정답셋 용도가 다릅니다/);
});
test("묶음/평가 버전 후퇴·타회사 변경을 거부한다", () => {
  const older = parse(sample());
  const newer = parse(update(sample()));
  expect(() =>
    planPolicyPackageUpdate(newer, older, publication(newer), publication(older)),
  ).toThrow();
  const raw = sample();
  raw.evaluation.revision = 2;
  const evalNewer = parse(raw);
  expect(() =>
    planPolicyPackageUpdate(evalNewer, older, publication(evalNewer), publication(older)),
  ).toThrow();
  const other = parse(sample(B), B);
  expect(() =>
    planPolicyPackageUpdate(older, other, publication(older), publication(other)),
  ).toThrow();
});
test("타묶음/모르는 중단키/중복 중단키/추가필드/위조된 파싱객체를 거부한다", () => {
  const p = parse(sample());
  for (const v of [
    publication(p, { bundleKey: "other" }),
    publication(p, { stoppedDocumentKeys: ["missing"] }),
    publication(p, { stoppedDocumentKeys: ["education", "education"] }),
    { ...publication(p), bypass: true },
  ])
    expect(() => selectPublishedPackageClauses(p, v, "2026-12-24")).toThrow();
  expect(() =>
    selectPublishedPackageClauses(structuredClone(p), publication(p), "2026-12-24"),
  ).toThrow();
  expect(() => selectPublishedPackageClauses(p, publication(p), "2026-02-29")).toThrow();
});
test("순수 처리 중 네트워크 호출·원문 로그를 만들지 않는다", () => {
  const calls = [
    vi.spyOn(globalThis, "fetch"),
    vi.spyOn(http, "request"),
    vi.spyOn(https, "request"),
    vi.spyOn(console, "log"),
    vi.spyOn(console, "error"),
  ];
  try {
    const p = parse(sample());
    selectPublishedPackageClauses(p, publication(p), "2026-12-24");
    planPolicyPackageUpdate(p, p, publication(p), publication(p));
    for (const call of calls) expect(call).not.toHaveBeenCalled();
  } finally {
    for (const call of calls) call.mockRestore();
  }
});
