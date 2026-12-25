import { expect, test } from "vitest";
import { turnOf } from "@/modules/helpdesk/conversation";
import {
  asked,
  creditsOf,
  type Entry,
  type Item,
  nextQuestion,
  unanswered,
  unsettled,
} from "./conversation-model";

const entry = (question: string, result: Entry["result"], reasked = 0): Entry => ({
  sent: { requestId: question, question, previous: [], reasked },
  result,
});
const conversation = (credits: 0 | 1, items: Item[]): Entry["result"] => ({
  kind: "conversation",
  mock: true,
  credits,
  items,
});
const answer = (question: string): Item => ({
  question,
  kind: "answer",
  answer: "합성",
  sources: [],
});
const held = (question: string): Item => ({
  question,
  kind: "withheld",
  reason: "legal_judgment",
  message: "합성",
});
const lost = (question: string): Item => ({ question, kind: "rephrase", message: "" });
const several = (question: string, kind: "clarify" | "evidence" | "list" = "clarify"): Item => ({
  question,
  kind,
  message: "",
  sources: [],
});
const blocked = (reason: "personal_data" | "too_many_issues"): Entry["result"] => ({
  kind: "withheld",
  mock: true,
  reason,
  message: "합성",
  credits: 0,
  canHandoff: true,
});
const status = (state: string, credits: number | null): Entry["result"] => ({
  kind: "status",
  mock: true,
  state,
  credits,
  responseRecoverable: false,
});

test("이전 질문은 최근 3개·4,000자까지만, 중단된 질문은 빼고 보낸다", () => {
  const list = [
    entry("하나", conversation(1, [answer("하나")])),
    entry("둘", conversation(1, [answer("둘")])),
    entry("메일 a@b.kr", blocked("personal_data")),
    entry("셋", conversation(1, [answer("셋")])),
    entry("넷", conversation(1, [answer("넷")])),
  ];
  expect(nextQuestion(list, "다섯")).toMatchObject({ previous: ["둘", "셋", "넷"], reasked: 0 });
  expect(asked(list)).toBe(5);
  expect(creditsOf(list)).toBe(4);
  const long = ["가", "나", "다"].map((c) => entry(c.repeat(1900), conversation(0, [])));
  expect(nextQuestion(long, "끝").previous.map((v) => v[0])).toEqual(["나", "다"]);
  // 서버의 상한을 그대로 통과해야 한다.
  expect(() => turnOf(nextQuestion(long, "끝"))).not.toThrow();
});

test("되묻기에 대한 답은 두 번까지 이어 세고 질문 횟수에는 넣지 않는다", () => {
  const list = [entry("가", conversation(0, [lost("가")]))];
  expect(nextQuestion([], "교육비").reasked).toBe(0);
  expect(nextQuestion(list, "나").reasked).toBe(1);
  list.push(entry("나", conversation(0, [several("나")]), 1));
  expect(nextQuestion(list, "다").reasked).toBe(2);
  // 목록이나 원문 안내까지 보여 줬거나 답했으면 다음 글은 새 질문이다.
  for (const item of [several("다", "list"), several("다", "evidence"), answer("다")])
    expect(nextQuestion([...list, entry("다", conversation(0, [item]), 2)], "라").reasked).toBe(0);
  list.push(entry("다", conversation(0, [several("다", "list")]), 2));
  expect(asked(list)).toBe(1);
  // 일부만 답했으면 남은 되묻기에 대한 답으로 본다.
  const mixed = entry("둘", conversation(1, [answer("식대"), several("교육비")]));
  expect(nextQuestion([mixed], "신청").reasked).toBe(1);
});

test("되묻기에 대한 답이 중단되면 같은 차례에 다시 답한다", () => {
  for (const result of [
    blocked("personal_data"),
    blocked("too_many_issues"),
    status("released", 0),
  ]) {
    const list = [entry("가", conversation(0, [lost("가")])), entry("나", result, 1)];
    expect(nextQuestion(list, "다").reasked).toBe(1);
    expect(asked(list)).toBe(1);
    // 새 질문이 중단된 것은 되묻기가 아니다.
    expect(nextQuestion([entry("가", result)], "나").reasked).toBe(0);
  }
  // 서버에 닿지 않은 글은 없던 것으로 보고 그 앞의 되묻기를 잇는다.
  const missed = [
    entry("가", conversation(0, [lost("가")])),
    entry("나", status("not_received", 0), 1),
  ];
  expect(nextQuestion(missed, "다").reasked).toBe(1);
});

test("응답을 잃은 질문은 상태를 확인한 뒤에도 다음 질문에 붙이지 않는다", () => {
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

test("HR 문의 초안에는 답을 받지 못한 용건을 모두 넣고 답한 용건은 뺀다", () => {
  const one = (result: Entry["result"], question = "전체") => {
    const e = entry(question, result);
    return unanswered([e], e);
  };
  expect(
    one(
      conversation(1, [
        answer("식대는"),
        held("위법인가요"),
        lost("우주여행"),
        several("교육비"),
        several("휴가", "evidence"),
        several("기숙사", "list"),
      ]),
    ),
  ).toBe("위법인가요\n우주여행\n교육비\n휴가\n기숙사");
  expect(one(conversation(1, [answer("식대는")]))).toBe("");
  expect(one(blocked("too_many_issues"), "넷을 물음")).toBe("넷을 물음");
  expect(one(null)).toBe("");
});

test("되묻기를 거친 문의에는 처음 질문부터 넣고 중단된 답은 빼며 길이를 지킨다", () => {
  const list = [
    entry("학원비 대주나요", conversation(0, [lost("학원비 대주나요")])),
    entry("메일 a@b.kr", blocked("personal_data"), 1),
    entry("토익이요", conversation(0, [lost("토익이요")]), 1),
    entry("영어 공부요", conversation(0, [several("영어 공부요", "list")]), 2),
  ];
  expect(unanswered(list, list[3])).toBe("학원비 대주나요\n토익이요\n영어 공부요");
  expect(unanswered(list, list[2])).toBe("학원비 대주나요\n토익이요");
  // 앞의 다른 질문은 이어진 되묻기가 아니므로 넣지 않는다.
  const other = [
    entry("주차", conversation(0, [lost("주차")])),
    entry("식대", conversation(0, [lost("식대")])),
  ];
  expect(unanswered(other, other[1])).toBe("식대");
  const long = [..."가나다"].map((c, i) => entry(c, conversation(0, [lost(c.repeat(900))]), i));
  expect(unanswered(long, long[2])).toBe(`${"가".repeat(900)}\n${"다".repeat(900)}`);
});
