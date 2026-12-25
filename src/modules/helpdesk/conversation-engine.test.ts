import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { helpdeskModelConfig } from "@/config/env";
import type { AiConnection } from "@/modules/ai";
import { disableUser, login, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { changeEndDate, listPeriods } from "@/modules/subscription";
import { PASSWORD, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { publishablePackage, setupPolicyCompany } from "@/test/policy-publish-fixture";
import { isPreparedWithoutCall } from "@/test/single-question";
import { type ConversationInput, HelpdeskConversationEngine } from "./conversation-engine";
import { helpdeskCreditBudget, helpdeskCreditRequests } from "./credit-schema";
import { HelpdeskCredits } from "./credits";
import { mockConnection } from "./model";
import { Regulations } from "./regulations";

let t: Awaited<ReturnType<typeof createTestDb>>;
const key = randomBytes(32),
  hmac = randomBytes(32);
const keys = () => ({ active: "v1", keys: new Map([["v1", key]]) });
const credits = new HelpdeskCredits(() => hmac);
const at = new Date(`${TODAY}T03:00:00Z`);
const fresh = () => setupPolicyCompany(t.db, keys, () => hmac);
type Company = Awaited<ReturnType<typeof fresh>>;
beforeAll(async () => {
  t = await createTestDb();
  const c = await fresh();
  const [b] = await t.db.select().from(helpdeskCreditBudget);
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    (tx) => credits.setTestBudget(tx, { dailyLimit: 100_000, expectedRevision: b.revision }),
    { now: at },
  );
});
afterAll(async () => {
  await t?.client.close();
});

// 교육비 조항 2개, 식대 1개, 휴게 법령 참고 1개를 게시한 회사.
function rules(tenantId: string, revision = 1) {
  const p = publishablePackage(tenantId, revision);
  p.bundle.documents[1].clauses = [
    { key: "limit", name: "교육비 한도", body: `교육비는 연 ${revision}00만원까지 지원합니다.` },
    { key: "apply", name: "교육비 신청", body: "교육비 신청은 매월 10일까지입니다." },
    { key: "meal", name: "식대", body: "식대는 월 10만원을 지원합니다." },
  ];
  p.evaluation.cases[0].expected.mustInclude = ["교육비"];
  return p;
}
async function company() {
  const c = await fresh();
  await c.ready(rules(c.tenantId));
  await c.publish();
  return c;
}
async function employee(c: Company, over: Partial<AiConnection> = {}) {
  let clock = at;
  const generate = vi.fn(over.generate ?? mockConnection.generate);
  const { token } = await login(t.db, { email: c.email("a1"), password: PASSWORD }, { now: at });
  const options = {
    credits,
    keys,
    now: () => clock,
    config: () => helpdeskModelConfig({ NODE_ENV: "test" }),
    timeoutMs: 30_000,
  };
  const engine = new HelpdeskConversationEngine(t.db, {
    ...options,
    connection: { kind: "mock", generate },
  });
  return {
    generate,
    token,
    options,
    tomorrow: () => {
      clock = new Date(`${TODAY}T15:01:00Z`);
    },
    ask: (question: string, patch: Partial<ConversationInput> = {}) =>
      engine.converse(token, {
        requestId: randomUUID(),
        question,
        previous: [],
        choice: null,
        reasked: 0,
        ...patch,
      }),
    balance: () => c.as("admin", (tx) => credits.balance(tx)),
    states: async () =>
      (
        await t.db
          .select()
          .from(helpdeskCreditRequests)
          .where(eq(helpdeskCreditRequests.tenantId, c.tenantId))
      ).map((r) => r.state),
  };
}

test("이어지는 질문, 되묻기, 선택이 이어지고 답한 질문만 1크레딧이다", async () => {
  const c = await company();
  const user = await employee(c);
  const first = await user.ask("교육비 알려줘");
  if (first.kind !== "conversation" || first.items[0].kind !== "clarify")
    throw new Error("되묻기가 아님");
  expect(first.credits).toBe(0);
  expect(first.items[0].sources.map((s) => s.name).sort()).toEqual(["교육비 신청", "교육비 한도"]);
  expect(user.generate).not.toHaveBeenCalled();
  const choice = first.items[0].sources.find((s) => s.name === "교육비 한도")?.clauseId ?? "";
  expect(await user.ask("교육비 알려줘", { choice, reasked: 1 })).toMatchObject({
    credits: 1,
    items: [{ kind: "answer", answer: "교육비는 연 100만원까지 지원합니다." }],
  });
  expect(
    await user.ask("그럼 신청은 언제까지인가요?", { previous: ["교육비 알려줘"] }),
  ).toMatchObject({
    credits: 1,
    items: [
      {
        kind: "answer",
        answer: "교육비 신청은 매월 10일까지입니다.",
        sources: [{ reference: { kind: "company" } }],
      },
    ],
  });
  expect(await user.balance()).toMatchObject({ used: 2, reserved: 0 });
  const audits = await t.db.select().from(auditLogs).where(eq(auditLogs.tenantId, c.tenantId));
  const own = audits.filter((a) => a.action === "helpdesk.answer.conversation");
  expect(own).toHaveLength(3);
  expect(own[2].detail).toMatchObject({
    feature: "helpdesk.conversation",
    modelConfigVersion: "helpdesk-conversation-mock-v1",
    inputBytes: expect.any(Number),
    outputBytes: expect.any(Number),
  });
  expect(JSON.stringify(own)).not.toMatch(/교육비|만원/);
});

test("여러 용건은 모델을 한 번만 부르고 답한 것과 보류한 것을 나눠 1크레딧만 쓴다", async () => {
  const user = await employee(await company());
  const result = await user.ask("식대는 얼마인가요? 우주여행은 되나요? 휴게시간은 언제인가요?");
  expect(result).toMatchObject({
    credits: 1,
    items: [
      { kind: "answer", answer: "식대는 월 10만원을 지원합니다." },
      { kind: "rephrase" },
      { kind: "answer", sources: [{ reference: { kind: "law_reference" } }] },
    ],
  });
  expect(user.generate.mock.calls.map(([feature, input]) => [feature, input])).toEqual([
    [
      "helpdesk.conversation",
      {
        issues: [
          {
            question: "식대는 얼마인가요",
            sources: [{ id: expect.any(String), text: "식대는 월 10만원을 지원합니다." }],
          },
          {
            question: "휴게시간은 언제인가요",
            sources: [
              { id: expect.any(String), text: "합성 휴게시간은 근로시간 도중에 제공합니다." },
            ],
          },
        ],
      },
    ],
  ]);
  expect(await user.balance()).toMatchObject({ used: 1, reserved: 0 });
});

test("전체 중단과 답 없는 질문은 모델을 부르지 않고 크레딧을 쓰지 않는다", async () => {
  const c = await company();
  const user = await employee(c);
  expect(await user.ask("식대는?", { previous: ["메일은 a@b.kr"] })).toMatchObject({
    kind: "withheld",
    reason: "personal_data",
  });
  expect(await user.ask("식대? 교육비? 휴게? 휴가?")).toMatchObject({
    kind: "withheld",
    reason: "too_many_issues",
  });
  expect(await user.ask("우주여행은 되나요?")).toMatchObject({
    kind: "conversation",
    credits: 0,
    items: [{ kind: "rephrase" }],
  });
  expect(user.generate).not.toHaveBeenCalled();
  expect(await user.balance()).toMatchObject({ used: 0, reserved: 0 });
  // 예약 전후 어디에서 멈췄든 사유는 남고 질문은 남지 않는다.
  const audits = await t.db.select().from(auditLogs).where(eq(auditLogs.tenantId, c.tenantId));
  const stopped = audits.filter((a) => a.action === "helpdesk.answer.withheld");
  expect(stopped.map((a) => a.detail)).toEqual(
    ["personal_data", "too_many_issues"].map((result) =>
      expect.objectContaining({ result, modelConfigVersion: "helpdesk-conversation-mock-v1" }),
    ),
  );
  expect(JSON.stringify(stopped)).not.toMatch(/a@b|식대/);
});

test("같은 요청은 다시 답하지 않고 이전 질문이나 선택만 바꿔도 다른 요청으로 거부한다", async () => {
  const user = await employee(await company());
  const requestId = randomUUID();
  expect(await user.ask("식대는?", { requestId })).toMatchObject({ credits: 1 });
  expect(await user.ask("식대는?", { requestId })).toMatchObject({
    kind: "status",
    state: "used",
    credits: 1,
  });
  for (const patch of [{ previous: ["교육비"] }, { choice: randomUUID() }, { reasked: 1 }])
    await expect(user.ask("식대는?", { requestId, ...patch })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  expect(user.generate).toHaveBeenCalledTimes(1);
  expect(await user.balance()).toMatchObject({ used: 1 });
});

test("다른 회사의 조항과 교체·중단된 조항은 선택해도 쓸 수 없다", async () => {
  const c = await company(),
    other = await company();
  const user = await employee(c);
  const options = async (who: Awaited<ReturnType<typeof employee>>) => {
    const r = await who.ask("교육비 알려줘");
    if (r.kind !== "conversation" || r.items[0].kind !== "clarify") throw new Error(r.kind);
    return r.items[0].sources[0].clauseId;
  };
  const foreign = await options(await employee(other));
  const own = await options(user);
  const changed = { credits: 0, items: [{ kind: "withheld", reason: "choice_changed" }] };
  expect(await user.ask("교육비 알려줘", { choice: foreign })).toMatchObject(changed);
  // 교체하면 같은 조항도 새 ID가 되므로 예전 선택은 쓰지 못한다.
  await c.ready(rules(c.tenantId, 2));
  await c.publish();
  expect(await user.ask("교육비 알려줘", { choice: own })).toMatchObject(changed);
  const latest = await options(user);
  await c.stop("education");
  expect(await user.ask("교육비 알려줘", { choice: latest })).toMatchObject(changed);
  // 목록을 보여 줄 차례라고 속여도 중단된 조항과 다른 회사의 조항은 고를 수 없다.
  for (const choice of [latest, foreign])
    expect(await user.ask("교육비 알려줘", { choice, reasked: 2 })).toMatchObject(changed);
  expect(user.generate).not.toHaveBeenCalled();
});

test.each(["교체", "중단", "계정", "구독"] as const)(
  "답을 만드는 동안 %s 변경이 있으면 모든 용건을 보류하고 예약을 푼다",
  async (kind) => {
    const c = await company();
    if (kind === "교체") await c.ready(rules(c.tenantId, 2));
    let change = async () => {};
    const user = await employee(c, {
      generate: async (...args) => {
        const raw = await mockConnection.generate(...args);
        await change();
        return raw;
      },
    });
    change = async () => {
      if (kind === "교체") await c.publish();
      else if (kind === "중단") await c.stop("law");
      else if (kind === "계정") await c.as("admin", (tx) => disableUser(tx, c.users.a1));
      else {
        await withContext(
          t.db,
          c.tenantId,
          { kind: "system" },
          async (tx) => {
            const [period] = await listPeriods(tx);
            await changeEndDate(tx, {
              subscriptionId: period.id,
              endDate: TODAY,
              reason: "합성 종료",
            });
          },
          { now: at },
        );
        user.tomorrow();
      }
    };
    const result = await user.ask("식대는 얼마인가요? 휴게시간은요?");
    expect(result).toMatchObject({ kind: "withheld", reason: "authorization_changed", credits: 0 });
    expect(JSON.stringify(result)).not.toMatch(/만원|도중/);
    expect(await user.states()).toEqual(["released"]);
  },
);

test("일부 용건의 출력만 잘못되면 그 용건만 보류하고 짝이 맞지 않으면 모두 버린다", async () => {
  const c = await company();
  const edit = (change: (results: { answer: string }[]) => unknown[]): Partial<AiConnection> => ({
    generate: async (...args) => {
      const { results } = JSON.parse((await mockConnection.generate(...args)) as string);
      return JSON.stringify({ results: change(results) });
    },
  });
  const question = "식대는 얼마인가요? 휴게시간은요?";
  const partial = await employee(
    c,
    edit(([a, b]) => [{ ...a, answer: "식대는 월 900만원입니다." }, b]),
  );
  expect(await partial.ask(question)).toMatchObject({
    credits: 1,
    items: [{ kind: "withheld", reason: "invalid_output" }, { kind: "answer" }],
  });
  for (const change of [
    ([a]: unknown[]) => [a],
    ([a, b]: unknown[]) => [b, a],
    ([a, b]: unknown[]) => [a, b, b],
  ]) {
    const broken = await employee(c, edit(change));
    expect(await broken.ask(question)).toMatchObject({
      kind: "withheld",
      reason: "invalid_output",
      credits: 0,
    });
  }
  expect(await partial.balance()).toMatchObject({ used: 1, reserved: 0 });
});

test("실패는 예약을 풀고 시간 초과는 불명으로 남기며 다시 부르지 않는다", async () => {
  const c = await company();
  const failed = await employee(c, {
    generate: async () => {
      throw new Error("합성 공급자 원문");
    },
  });
  const result = await failed.ask("식대는?");
  expect(result).toMatchObject({ kind: "withheld", reason: "provider_failed", credits: 0 });
  expect(JSON.stringify(result)).not.toContain("공급자 원문");
  const slow = await employee(c, { generate: () => new Promise<never>(() => {}) });
  const engine = new HelpdeskConversationEngine(t.db, {
    ...slow.options,
    timeoutMs: 5,
    connection: { kind: "mock", generate: slow.generate },
  });
  const input = {
    requestId: randomUUID(),
    question: "식대는?",
    previous: [],
    choice: null,
    reasked: 0,
  };
  expect(await engine.converse(slow.token, input)).toMatchObject({
    kind: "status",
    state: "unknown",
    credits: null,
  });
  expect(await engine.converse(slow.token, input)).toMatchObject({ state: "unknown" });
  expect(slow.generate).toHaveBeenCalledTimes(1);
  expect((await slow.states()).sort()).toEqual(["released", "unknown"]);
});

test("기능이 꺼져 있으면 검색과 호출 없이 멈춘다", async () => {
  const user = await employee(await company());
  const engine = new HelpdeskConversationEngine(t.db, {
    ...user.options,
    config: () => helpdeskModelConfig({ NODE_ENV: "production" }),
    connection: { kind: "mock", generate: user.generate },
  });
  expect(
    await engine.converse(user.token, {
      requestId: randomUUID(),
      question: "식대는?",
      previous: [],
      choice: null,
      reasked: 0,
    }),
  ).toMatchObject({ kind: "withheld", reason: "disabled" });
  expect(user.generate).not.toHaveBeenCalled();
  expect(await user.states()).toEqual([]);
});

test("모델을 부르지 않은 요청은 마지막 단계에서 예상 밖 오류가 나도 예약을 남기지 않는다", async () => {
  const c = await company();
  const user = await employee(c);
  let transactions = 0;
  const broken = new Proxy(t.db, {
    get(target, property) {
      if (property === "transaction")
        return async (...args: Parameters<typeof t.db.transaction>) => {
          const [fn, ...rest] = args;
          return target.transaction(
            async (tx) => {
              const result = await fn(tx);
              const shape = result as { kind?: string } | undefined;
              if (shape?.kind === "conversation" && ++transactions === 1)
                throw new Error("합성 저장소 오류");
              return result;
            },
            ...rest,
          );
        };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const engine = new HelpdeskConversationEngine(broken, {
    ...user.options,
    connection: { kind: "mock", generate: user.generate },
  });
  const result = await engine.converse(user.token, {
    requestId: randomUUID(),
    question: "교육비 알려줘",
    previous: [],
    choice: null,
    reasked: 0,
  });
  expect(transactions).toBe(1);
  expect(result).toMatchObject({ kind: "withheld", credits: 0 });
  expect(await user.states()).toEqual(["released"]);
});

test("한도에 걸리면 무엇을 기다려야 하는지 종류별로 알려 준다", async () => {
  const c = await company();
  const user = await employee(c);
  for (let i = 0; i < 10; i++) await user.ask("우주여행은 되나요?");
  await expect(user.ask("식대는?")).rejects.toMatchObject({
    code: "LIMIT",
    message: expect.stringContaining("1분 뒤"),
  });
  let nested: unknown;
  const busy = await company();
  const first = await employee(busy, {
    generate: async (...args) => {
      nested = await first.ask("식대는?").catch((error) => error);
      return mockConnection.generate(...args);
    },
  });
  expect(await first.ask("식대는?")).toMatchObject({ credits: 1 });
  expect(nested).toMatchObject({
    code: "LIMIT",
    message: expect.stringContaining("처리 중이거나"),
  });
});

test("두 번 되물어도 못 찾으면 볼 수 있는 조항 이름만 무료로 보여 주고 고르면 답한다", async () => {
  const c = await company();
  await company();
  const user = await employee(c);
  const first = await user.ask("우주여행 보내주나요?");
  const second = await user.ask("달나라요", { previous: ["우주여행 보내주나요?"], reasked: 1 });
  for (const result of [first, second])
    expect(result).toMatchObject({ credits: 0, items: [{ kind: "rephrase" }] });
  expect(JSON.stringify(first)).not.toEqual(JSON.stringify(second));
  const third = { previous: ["우주여행 보내주나요?", "달나라요"], reasked: 2 };
  const list = await user.ask("화성이요", third);
  if (list.kind !== "conversation" || list.items[0].kind !== "list") throw new Error("목록 아님");
  expect(list.credits).toBe(0);
  // 다른 회사와 미채택 서식의 조항은 나오지 않는다.
  expect(list.items[0].sources.map((s) => s.name).sort()).toEqual(
    ["교육비 신청", "교육비 한도", "식대", "휴게"].sort(),
  );
  expect(user.generate).not.toHaveBeenCalled();
  expect(await user.balance()).toMatchObject({ used: 0, reserved: 0 });
  const choice = list.items[0].sources.find((s) => s.name === "식대")?.clauseId ?? "";
  expect(await user.ask("화성이요", { ...third, choice })).toMatchObject({
    credits: 1,
    items: [{ kind: "answer", answer: "식대는 월 10만원을 지원합니다." }],
  });
  expect(await user.balance()).toMatchObject({ used: 1, reserved: 0 });
  const audits = await t.db.select().from(auditLogs).where(eq(auditLogs.tenantId, c.tenantId));
  const own = audits.filter((a) => a.action === "helpdesk.answer.conversation");
  expect(own.map((a) => a.detail)).toMatchObject([
    { rephrased: 1 },
    { rephrased: 1 },
    { listed: 1 },
    { answered: 1 },
  ]);
  expect(JSON.stringify(own)).not.toMatch(/우주|달나라|화성|식대/);
});

test("조항 이름 목록에는 초안·미래·중단 규정이 없고, 만드는 사이 규정이 바뀌면 내보내지 않는다", async () => {
  const c = await company();
  const regulations = new Regulations(keys);
  const add = async (name: string, effectiveFrom: string) =>
    c.hr((tx) =>
      regulations.createDraft(tx, {
        expectedRevision: 0,
        title: `합성 ${name}`,
        effectiveFrom,
        clauses: [{ name, body: `${name} 본문입니다.` }],
      }),
    );
  await add("초안 조항", TODAY);
  const future = await add("미래 조항", "2027-01-01");
  await c.hr((tx) => regulations.publish(tx, future.id, 1));
  const stopped = await add("중단 조항", TODAY);
  await c.hr((tx) => regulations.publish(tx, stopped.id, 1));
  await c.hr((tx) => regulations.stop(tx, stopped.id, 2));
  const shown = await add("게시 조항", TODAY);
  await c.hr((tx) => regulations.publish(tx, shown.id, 1));
  const user = await employee(c);
  const list = await user.ask("우주여행", { reasked: 2 });
  if (list.kind !== "conversation" || list.items[0].kind !== "list") throw new Error("목록 아님");
  expect(list.items[0].sources.map((s) => s.name).sort()).toEqual(
    ["게시 조항", "교육비 신청", "교육비 한도", "식대", "휴게"].sort(),
  );
  let changed = false;
  const wrapped = new Proxy(t.db, {
    get(target, property) {
      if (property === "transaction")
        return async (...args: Parameters<typeof t.db.transaction>) => {
          const result = await target.transaction(...args);
          if (!changed && isPreparedWithoutCall(result)) {
            changed = true;
            await c.hr((tx) => regulations.stop(tx, shown.id, 2));
          }
          return result;
        };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const result = await new HelpdeskConversationEngine(wrapped, user.options).converse(user.token, {
    requestId: randomUUID(),
    question: "우주여행",
    previous: [],
    choice: null,
    reasked: 2,
  });
  expect(changed).toBe(true);
  expect(result).toMatchObject({ kind: "withheld", reason: "authorization_changed", credits: 0 });
  expect(JSON.stringify(result)).not.toContain("게시 조항");
  expect(await user.balance()).toMatchObject({ used: 0, reserved: 0 });
});
