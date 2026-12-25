import { expect, test } from "vitest";
import type { Source } from "@/modules/helpdesk/answer-policy";
import { planTurn, turnOf } from "@/modules/helpdesk/conversation";
import {
  asked,
  choose,
  creditsOf,
  type Entry,
  type Item,
  nextQuestion,
  openChoice,
  unanswered,
  unsettled,
} from "./conversation-model";

const entry = (question: string, result: Entry["result"], over: Partial<Entry> = {}): Entry => ({
  sent: { requestId: question, question, previous: [], choice: null, clarified: false },
  chosen: null,
  result,
  ...over,
});
const conversation = (credits: 0 | 1, items: Item[]): Entry["result"] => ({
  kind: "conversation",
  mock: true,
  credits,
  items,
});
const held = (question: string): Item => ({
  question,
  kind: "withheld",
  reason: "no_evidence",
  message: "합성",
});
const blocked = (reason: "personal_data" | "too_many_issues"): Entry["result"] => ({
  kind: "withheld",
  mock: true,
  reason,
  message: "합성",
  credits: 0,
  canHandoff: true,
});

test("이전 질문은 최근 3개·4,000자까지만, 중단된 질문과 고른 내용은 빼고 보낸다", () => {
  const list = [
    entry("하나", conversation(1, [])),
    entry("둘", conversation(1, [])),
    entry("메일 a@b.kr", blocked("personal_data")),
    entry("셋", conversation(1, [])),
    entry("셋", conversation(1, []), { chosen: { label: "합성", requestId: "셋", index: 0 } }),
    entry("넷", conversation(1, [])),
  ];
  const next = nextQuestion(list, "다섯");
  expect(next).toMatchObject({ previous: ["둘", "셋", "넷"], choice: null, clarified: false });
  expect(asked(list)).toBe(5);
  expect(creditsOf(list)).toBe(5);
  const long = ["가", "나", "다"].map((c) => entry(c.repeat(1900), conversation(0, [])));
  expect(nextQuestion(long, "끝").previous.map((v) => v[0])).toEqual(["나", "다"]);
  // 서버의 상한을 그대로 통과해야 한다.
  expect(() => turnOf(nextQuestion(long, "끝"))).not.toThrow();
});

test("바로 앞에서 되물었으면 다음 질문에 그 사실을 알린다", () => {
  const clarify: Item = { question: "교육비", kind: "clarify", message: "", sources: [] };
  expect(nextQuestion([entry("교육비", conversation(0, [clarify]))], "교육비요").clarified).toBe(
    true,
  );
  expect(nextQuestion([], "교육비").clarified).toBe(false);
});

const source = (n: number, name: string, body: string): Source => ({
  clauseId: `0000000${n}-1111-4111-8111-111111111111`,
  versionId: `0000000${n}-2222-4222-8222-222222222222`,
  documentId: "00000009-3333-4333-8333-333333333333",
  number: 1,
  effectiveFrom: "2026-01-01",
  title: "합성 안내",
  name,
  body,
});
const sources = [
  source(1, "교육비 한도", "교육비는 연 100만원까지 지원합니다."),
  source(2, "교육비 신청", "교육비 신청은 매월 10일까지입니다."),
  source(3, "식대", "식대는 월 10만원을 지원합니다."),
];
test("여러 용건 중 하나를 골라도 서버가 같은 후보를 다시 만들어 답한다", () => {
  // 두 번째 용건은 첫 용건의 주제를 이어받아 되묻는다.
  const first = nextQuestion([], "교육비 신청은 언제인가요? 그럼 해외 과정도 되나요?");
  const plans = planTurn(turnOf(first), sources);
  if (!Array.isArray(plans)) throw new Error(plans);
  expect(plans[1].status).toBe("clarify");
  const items = plans.map(
    (p): Item =>
      p.status === "clarify"
        ? { question: p.question, kind: "clarify", message: "", sources: p.sources }
        : held(p.question),
  );
  for (const option of plans[1].sources) {
    const sent = choose(entry(first.question, null, { sent: first }), items, 1, option.clauseId);
    if (!sent) throw new Error("선택 실패");
    expect(planTurn(turnOf(sent), sources)).toMatchObject([
      { status: "answer", sources: [option] },
    ]);
  }
});

test("HR 문의 초안에는 답하지 못한 용건만 넣는다", () => {
  const answered: Item = { question: "식대는", kind: "answer", answer: "합성", sources: [] };
  expect(
    unanswered(entry("전체", conversation(1, [answered, held("우주여행"), held("기숙사")]))),
  ).toBe("우주여행\n기숙사");
  expect(unanswered(entry("전체", conversation(1, [answered])))).toBe("");
  expect(unanswered(entry("넷을 물음", blocked("too_many_issues")))).toBe("넷을 물음");
});

test("응답을 잃은 질문은 상태를 확인한 뒤에도 다음 질문에 붙이지 않는다", () => {
  const status = (state: string, credits: number | null): Entry["result"] => ({
    kind: "status",
    mock: true,
    state,
    credits,
    responseRecoverable: false,
  });
  for (const result of [null, status("not_received", 0), status("used", 1)])
    expect(nextQuestion([entry("메일 a@b.kr", result)], "식대는?").previous).toEqual([]);
  // 확인한 크레딧은 합계에 들어가고, 서버에 닿지 않은 질문은 횟수에 넣지 않는다.
  const list = [entry("가", status("used", 1)), entry("나", status("not_received", 0))];
  expect([creditsOf(list), asked(list)]).toEqual([1, 1]);
  for (const [state, credits, open] of [
    ["unknown", null, true],
    ["calling", null, true],
    ["used", 1, false],
    ["released", 0, false],
  ] as const) {
    const result = status(state, credits);
    expect(result && unsettled(result), state).toBe(open);
  }
});

test("이전 질문이 세 개여도 뒤 용건을 고를 때 주제를 잃지 않는다", () => {
  const sent = {
    requestId: "r",
    question: "지급 기한은요? 지급 방법은요?",
    previous: ["교육비 알려줘", "그럼 신청은요?", "그럼 한도는요?"],
    choice: null,
    clarified: false,
  };
  const plans = planTurn(turnOf(sent), sources);
  if (!Array.isArray(plans)) throw new Error(plans);
  expect(plans[1].status).toBe("clarify");
  const items = plans.map(
    (p): Item => ({ question: p.question, kind: "clarify", message: "", sources: p.sources }),
  );
  for (const option of plans[1].sources) {
    const next = choose(entry("x", null, { sent }), items, 1, option.clauseId);
    if (!next) throw new Error("선택 실패");
    expect(next.previous).toHaveLength(3);
    expect(planTurn(turnOf(next), sources)).toMatchObject([
      { status: "answer", sources: [option] },
    ]);
  }
  // 길이를 넘기면 일부를 버리고 보내지 않는다.
  const long = { ...sent, previous: ["가".repeat(100), "나".repeat(1900), "다".repeat(1995)] };
  expect(choose(entry("x", null, { sent: long }), items, 1, sources[0].clauseId)).toBeNull();
});

test("되묻기가 둘이면 차례로 고르고, 고른 용건과 새 질문 뒤에는 다시 고를 수 없다", () => {
  const first = entry("둘", conversation(0, []));
  const pick = (index: number) =>
    entry("고름", conversation(1, []), { chosen: { label: "", requestId: "둘", index } });
  expect([openChoice([first], first, 0), openChoice([first], first, 1)]).toEqual([true, true]);
  const once = [first, pick(0)];
  expect([openChoice(once, first, 0), openChoice(once, first, 1)]).toEqual([false, true]);
  expect(openChoice([first, entry("새 질문", null)], first, 1)).toBe(false);
  // 서버에 닿지 않은 선택은 다시 고를 수 있다.
  const missed: Entry = {
    ...pick(0),
    result: {
      kind: "status",
      mock: true,
      state: "not_received",
      credits: 0,
      responseRecoverable: false,
    },
  };
  expect(openChoice([first, missed], first, 0)).toBe(true);
});

test("골라서 답을 받을 수 있는 용건은 HR 문의 초안에 넣지 않는다", () => {
  const clarify: Item = { question: "교육비", kind: "clarify", message: "", sources: [] };
  expect(unanswered(entry("전체", conversation(0, [held("우주여행"), clarify])))).toBe("우주여행");
});
