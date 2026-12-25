import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { helpdeskModelConfig } from "@/config/env";
import { login, withContext } from "@/modules/auth";
import {
  conversationContext,
  HelpdeskConversationEngine,
  HelpdeskCredits,
  Inquiries,
  turnOf,
} from "@/modules/helpdesk";
import { helpdeskCreditBudget } from "@/modules/helpdesk/credit-schema";
import { mockConnection } from "@/modules/helpdesk/model";
import { PASSWORD, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { publishablePackage, setupPolicyCompany } from "@/test/policy-publish-fixture";
import {
  asked,
  choose,
  creditsOf,
  type Entry,
  nextQuestion,
  openChoice,
  type Sent,
  unanswered,
} from "./conversation-model";

// 화면이 만드는 요청을 실제 서버 엔진과 DB에 그대로 보내 대화 한 편을 끝까지 잇는다.
let t: Awaited<ReturnType<typeof createTestDb>>;
const key = randomBytes(32),
  hmac = randomBytes(32);
const keys = () => ({ active: "v1", keys: new Map([["v1", key]]) });
const credits = new HelpdeskCredits(() => hmac);
const now = () => new Date(`${TODAY}T03:00:00Z`);
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});

async function conversation() {
  const c = await setupPolicyCompany(t.db, keys, () => hmac);
  const [budget] = await t.db.select().from(helpdeskCreditBudget);
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    (tx) => credits.setTestBudget(tx, { dailyLimit: 1000, expectedRevision: budget.revision }),
    { now: now() },
  );
  const rules = publishablePackage(c.tenantId);
  rules.bundle.documents[1].clauses = [
    { key: "limit", name: "교육비 한도", body: "교육비는 연 100만원까지 지원합니다." },
    { key: "apply", name: "교육비 신청", body: "교육비 신청은 매월 10일까지입니다." },
    { key: "meal", name: "식대", body: "식대는 월 10만원을 지원합니다." },
  ];
  rules.evaluation.cases[0].expected.mustInclude = ["교육비"];
  await c.ready(rules);
  await c.publish();
  const { token } = await login(t.db, { email: c.email("a1"), password: PASSWORD }, { now: now() });
  const generate = vi.fn(mockConnection.generate);
  const config = () => helpdeskModelConfig({ NODE_ENV: "test" });
  const engine = new HelpdeskConversationEngine(t.db, {
    credits,
    keys,
    now,
    config,
    timeoutMs: 30_000,
    connection: { kind: "mock", generate },
  });

  const entries: Entry[] = [];
  const send = async (sent: Sent, chosen: Entry["chosen"] = null) => {
    const entry = { sent, chosen, result: await engine.converse(token, sent) };
    entries.push(entry);
    return entry;
  };
  const ask = (question: string) => send(nextQuestion(entries, question));
  const itemsOf = (entry: Entry) => {
    if (entry.result?.kind !== "conversation") throw new Error(`대화 아님: ${entry.result?.kind}`);
    return entry.result.items;
  };
  const pick = async (entry: Entry, index: number, name: string) => {
    const items = itemsOf(entry);
    const item = items[index];
    if (item.kind !== "clarify") throw new Error(`되묻기 아님: ${item.kind}`);
    expect(openChoice(entries, entry, index)).toBe(true);
    const source = item.sources.find((s) => s.name === name);
    const sent = source && choose(entry, items, index, source.clauseId);
    if (!sent) throw new Error("고를 수 없음");
    return send(sent, { label: name, requestId: entry.sent.requestId, index });
  };
  const answers = (entry: Entry) =>
    itemsOf(entry).map((item) => (item.kind === "answer" ? item.answer : item.kind));
  return { c, token, engine, generate, config, entries, send, ask, pick, answers };
}

test("이어 묻기·되묻기 선택·일부 답변·개인정보 중단·HR 문의가 한 대화에서 이어지고 크레딧이 원장과 같다", async () => {
  const { c, generate, config, entries, ask, pick, answers } = await conversation();
  const first = await ask("교육비 알려줘");
  expect(answers(first)).toEqual(["clarify"]);
  expect(answers(await pick(first, 0, "교육비 한도"))).toEqual([
    "교육비는 연 100만원까지 지원합니다.",
  ]);
  expect(answers(await ask("그럼 신청은 언제까지인가요?"))).toEqual([
    "교육비 신청은 매월 10일까지입니다.",
  ]);
  const mixed = await ask("식대는 얼마인가요? 우주여행은 되나요? 교육비 알려줘");
  expect(answers(mixed)).toEqual(["식대는 월 10만원을 지원합니다.", "rephrase", "clarify"]);
  expect(answers(await pick(mixed, 2, "교육비 신청"))).toEqual([
    "교육비 신청은 매월 10일까지입니다.",
  ]);
  expect((await ask("제 메일 a@b.kr 로 알려주세요")).result).toMatchObject({
    kind: "withheld",
    reason: "personal_data",
  });
  expect(answers(await ask("그럼 식대는요?"))).toEqual(["식대는 월 10만원을 지원합니다."]);

  // 우주여행을 되물은 뒤에 쓴 두 글(중단된 글과 다시 쓴 글)은 질문 횟수에 넣지 않는다.
  expect(asked(entries)).toBe(3);
  const balance = await c.as("admin", (tx) => credits.balance(tx));
  expect([creditsOf(entries), balance.used, balance.reserved]).toEqual([5, 5, 0]);
  expect(generate).toHaveBeenCalledTimes(5);
  // 이전 질문에 답변이나 중단된 질문이 섞이지 않는다.
  expect(JSON.stringify(entries.map((e) => e.sent.previous))).not.toMatch(/만원|10일|a@b\.kr/);

  // 답하지 못한 용건만 HR에 전달된다.
  const question = unanswered(entries, mixed);
  expect(question).toBe("우주여행은 되나요");
  const inquiries = new Inquiries(keys, config);
  const id = crypto.randomUUID();
  await c.as("a1", (tx) => inquiries.create(tx, { id, question, confirmed: true }));
  expect(await c.hr((tx) => inquiries.read(tx, id))).toMatchObject({ question, status: "open" });
});

test("응답을 잃어도 상태 확인으로 합계가 맞고, 되물은 뒤와 이전 질문이 찬 뒤에도 이어진다", async () => {
  const { c, token, engine, generate, entries, ask, pick, answers } = await conversation();
  expect(answers(await ask("교육비 알려줘"))).toEqual(["clarify"]);
  // 고르지 않고 다시 물으면 한 번 더 되묻고, 그다음에는 원문을 안내한다.
  expect(answers(await ask("교육비 알려주세요"))).toEqual(["clarify"]);
  const again = await ask("교육비 설명");
  expect(again.sent.reasked).toBe(2);
  expect(answers(again)).toEqual(["evidence"]);

  // 서버는 답하고 차감했지만 화면은 응답을 받지 못했다. 화면은 같은 요청의 상태만 확인한다.
  const lost = nextQuestion(entries, "식대는 얼마인가요?");
  await engine.converse(token, lost);
  const status = await c.as("a1", (tx) =>
    credits.checkExisting(tx, {
      requestId: lost.requestId,
      question: lost.question,
      context: conversationContext(turnOf(lost)),
    }),
  );
  if (!status) throw new Error("접수 기록 없음");
  entries.push({
    sent: lost,
    chosen: null,
    result: { kind: "status", mock: true, ...status, responseRecoverable: false },
  });
  expect(status).toMatchObject({ state: "used", credits: 1 });

  expect(answers(await ask("식대 알려줘"))).toEqual(["식대는 월 10만원을 지원합니다."]);
  const last = await ask("교육비 신청은 언제까지인가요? 그럼 해외 과정도 되나요?");
  expect(last.sent.previous).toEqual(["교육비 알려주세요", "교육비 설명", "식대 알려줘"]);
  // 뒤 용건은 앞 용건의 주제를 이어받으므로, 고를 때도 앞 용건이 함께 가야 같은 후보가 나온다.
  expect(answers(last)).toEqual(["clarify", "clarify"]);
  expect(answers(await pick(last, 1, "교육비 한도"))).toEqual([
    "교육비는 연 100만원까지 지원합니다.",
  ]);

  expect(asked(entries)).toBe(4);
  const balance = await c.as("admin", (tx) => credits.balance(tx));
  expect([creditsOf(entries), balance.used, balance.reserved]).toEqual([3, 3, 0]);
  expect(generate).toHaveBeenCalledTimes(3);
});

test("못 찾은 질문은 두 번 되묻고 목록에서 고르면 답하며 질문 한 번으로 센다", async () => {
  const { c, entries, ask, answers, send } = await conversation();
  expect(answers(await ask("학원비 대주나요?"))).toEqual(["rephrase"]);
  expect(answers(await ask("토익이요"))).toEqual(["rephrase"]);
  const list = await ask("영어 공부요");
  if (list.result?.kind !== "conversation" || list.result.items[0].kind !== "list")
    throw new Error("목록 아님");
  const { items } = list.result;
  const source = list.result.items[0].sources.find((s) => s.name === "교육비 한도");
  const sent = source && choose(list, items, 0, source.clauseId);
  if (!sent) throw new Error("고를 수 없음");
  const { requestId } = list.sent;
  expect(answers(await send(sent, { label: "교육비 한도", requestId, index: 0 }))).toEqual([
    "교육비는 연 100만원까지 지원합니다.",
  ]);
  expect(asked(entries)).toBe(1);
  const balance = await c.as("admin", (tx) => credits.balance(tx));
  expect([creditsOf(entries), balance.used, balance.reserved]).toEqual([1, 1, 0]);
});
