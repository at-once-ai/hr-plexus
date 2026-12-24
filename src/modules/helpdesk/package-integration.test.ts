import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { helpdeskModelConfig } from "@/config/env";
import { login, withContext } from "@/modules/auth";
import { PASSWORD, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { publishablePackage, setupPolicyCompany } from "@/test/policy-publish-fixture";
import { HelpdeskAnswerEngine } from "./answer-engine";
import { helpdeskCreditBudget } from "./credit-schema";
import { HelpdeskCredits } from "./credits";
import { type HelpdeskModel, MockHelpdeskModel, type ModelRequest } from "./model";
import { Regulations } from "./regulations";

// A2c: 저장부터 직원 답변까지 이어 붙인 상태를 실제 DB에서 확인한다. mock이며 AI 품질 시험이 아니다.
let t: Awaited<ReturnType<typeof createTestDb>>;
const credits = new HelpdeskCredits(() => hmac);
beforeAll(async () => {
  t = await createTestDb();
  const [b] = await t.db.select().from(helpdeskCreditBudget);
  const c = await fresh();
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    (tx) => credits.setTestBudget(tx, { dailyLimit: 100_000, expectedRevision: b.revision }),
    { now: now() },
  );
});
afterAll(async () => {
  await t?.client.close();
});
const key = randomBytes(32),
  hmac = randomBytes(32);
const keys = () => ({ active: "v1", keys: new Map([["v1", key]]) });
const now = () => new Date(`${TODAY}T03:00:00Z`);
const fresh = () => setupPolicyCompany(t.db, keys, () => hmac);
type Company = Awaited<ReturnType<typeof fresh>>;

// 직원으로 로그인해 묻는다. during은 모델이 답을 만드는 동안 실행된다.
async function employee(c: Company, during: () => Promise<unknown> = async () => {}) {
  const requests: ModelRequest[] = [];
  const model: HelpdeskModel = {
    kind: "mock",
    generate: async (request, signal) => {
      requests.push(request);
      await during();
      return new MockHelpdeskModel().generate(request, signal);
    },
  };
  const { token } = await login(t.db, { email: c.email("a1"), password: PASSWORD }, { now: now() });
  const engine = new HelpdeskAnswerEngine(t.db, {
    credits,
    keys,
    now,
    model,
    // 느린 시험 환경에서 교체·중단이 기본 제한을 넘기면 다른 이유로 끝난다. 허용 최대값을 쓴다.
    timeoutMs: 30_000,
    config: () => helpdeskModelConfig({ NODE_ENV: "test" }),
  });
  return {
    requests,
    ask: (question: string) => engine.ask(token, { requestId: randomUUID(), question }),
    balance: () => c.as("admin", (tx) => credits.balance(tx)),
  };
}

test("같은 질문에 회사마다 자기 규정으로만 답하고 규정이 없는 회사는 다른 회사 자료로 채우지 않는다", async () => {
  const a = await fresh(),
    b = await fresh(),
    none = await fresh();
  const forB = publishablePackage(b.tenantId);
  forB.bundle.documents[1].clauses[0].body = "합성 교육비는 분기 30만원이며 승인 없이 신청합니다.";
  await a.ready();
  await a.publish();
  await b.ready(forB);
  await b.publish();
  const answers = [];
  for (const c of [a, b, none]) answers.push(await (await employee(c)).ask("교육비"));
  expect(answers[0]).toMatchObject({ kind: "answer", credits: 1 });
  expect(JSON.stringify(answers[0])).toContain("연 100만원");
  expect(JSON.stringify(answers[0])).not.toContain("분기 30만원");
  expect(answers[1]).toMatchObject({ kind: "answer", credits: 1 });
  expect(JSON.stringify(answers[1])).toContain("분기 30만원");
  expect(JSON.stringify(answers[1])).not.toContain("연 100만원");
  expect(answers[2]).toMatchObject({ kind: "withheld", reason: "no_evidence", credits: 0 });
  expect(JSON.stringify(answers[2])).not.toMatch(/만원/);
});

test("법령 참고와 회사 규정의 본문이 다르면 적용 순위를 정하지 않고 두 원문을 출처와 함께 무료로 안내한다", async () => {
  const c = await fresh();
  const p = publishablePackage(c.tenantId);
  p.bundle.documents[1].clauses.push({
    key: "rest",
    name: "휴게 운영",
    body: "합성 회사의 휴게시간은 점심 60분입니다.",
  });
  await c.ready(p);
  await c.publish();
  const user = await employee(c);
  const result = await user.ask("휴게시간");
  if (result.kind !== "evidence") throw new Error(`원문 안내가 아님: ${result.kind}`);
  expect(result).toMatchObject({ reason: "conflicting_evidence", credits: 0 });
  const shown = result.sources
    .map(({ body, reference }) => ({ body, reference }))
    .sort((a, b) => a.body.localeCompare(b.body));
  expect(shown).toEqual(
    [
      {
        body: "합성 회사의 휴게시간은 점심 60분입니다.",
        reference: {
          kind: "company",
          source: "합성 출처",
          reviewedOn: null,
          applicability: "시험 전용",
        },
      },
      {
        body: "합성 휴게시간은 근로시간 도중에 제공합니다.",
        reference: {
          kind: "law_reference",
          source: "합성 법령 출처",
          reviewedOn: "2026-10-01",
          applicability: "시험 조건에서만 참고",
        },
      },
    ].sort((a, b) => a.body.localeCompare(b.body)),
  );
  expect(user.requests).toEqual([]);
  expect(await user.balance()).toMatchObject({ used: 0, reserved: 0 });
});

test("모델 요청에는 질문과 게시된 근거 본문만 들어간다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  // 게시 뒤 실제 규정 초안까지 만든 새 판도 섞이면 안 된다.
  await c.ready();
  const user = await employee(c);
  expect(await user.ask("교육비")).toMatchObject({ kind: "answer" });
  expect(user.requests).toEqual([
    {
      question: "교육비",
      sources: [
        { id: expect.any(String), text: "합성 교육비는 연 100만원, 사전 승인이 필요합니다." },
      ],
    },
  ]);
});

test.each(["교체", "문서 중단", "전체 중단"] as const)(
  "답을 만드는 동안 %s되면 이전 근거의 답변과 과금을 전달하지 않는다",
  async (kind) => {
    const c = await fresh();
    await c.ready();
    await c.publish();
    if (kind === "교체") await c.ready();
    const user = await employee(c, () =>
      kind === "교체" ? c.publish() : c.stop(kind === "문서 중단" ? "education" : null),
    );
    const result = await user.ask("교육비");
    expect(user.requests).toHaveLength(1);
    expect(result).toMatchObject({ kind: "withheld", reason: "authorization_changed", credits: 0 });
    expect(JSON.stringify(result)).not.toContain("만원");
    expect(await user.balance()).toMatchObject({ used: 0, reserved: 0 });
    // 다음 질문은 바뀐 상태를 따른다.
    const next = await (await employee(c)).ask("교육비");
    if (kind === "교체") expect(JSON.stringify(next)).toContain("연 200만원");
    else expect(next).toMatchObject({ kind: "withheld", reason: "no_evidence" });
  },
);

test("답과 관계없는 문서만 중단되면 답변은 그대로 전달한다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  const user = await employee(c, () => c.stop("law"));
  expect(await user.ask("교육비")).toMatchObject({ kind: "answer", credits: 1 });
  expect(await user.balance()).toMatchObject({ used: 1, reserved: 0 });
});

test("묶음을 모두 중단해도 개별 규정은 계속 안내한다", async () => {
  const c = await fresh();
  const regulations = new Regulations(keys);
  const single = await c.hr((tx) =>
    regulations.createDraft(tx, {
      expectedRevision: 0,
      title: "합성 식대 규정",
      effectiveFrom: TODAY,
      clauses: [{ name: "식대", body: "식대는 월 10만원을 지원합니다." }],
    }),
  );
  await c.hr((tx) => regulations.publish(tx, single.id, single.revision));
  await c.ready();
  await c.publish();
  await c.stop(null);
  const user = await employee(c);
  expect(await user.ask("교육비")).toMatchObject({ kind: "withheld", reason: "no_evidence" });
  const answer = await user.ask("식대");
  if (answer.kind !== "answer") throw new Error(`답변이 아님: ${answer.kind}`);
  expect(answer.sources[0]).not.toHaveProperty("reference");
});
