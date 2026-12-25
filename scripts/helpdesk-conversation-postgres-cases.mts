import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { helpdeskModelConfig } from "@/config/env";
import type { Db } from "@/db/client";
import { login } from "@/modules/auth";
import { HelpdeskConversationEngine, HelpdeskCredits } from "@/modules/helpdesk";
import { helpdeskCreditRequests } from "@/modules/helpdesk/credit-schema";
import { mockConnection } from "@/modules/helpdesk/model";
import { PASSWORD, TODAY } from "@/test/auth-fixture";
import { setupPolicyCompany } from "@/test/policy-publish-fixture";

// 대화 요청이 실제 PostgreSQL의 권한·예약·원장 제약에서도 같은 결과를 내는지 확인한다.
export async function helpdeskConversationPostgresCases(db: Db) {
  const key = randomBytes(32),
    hmac = randomBytes(32);
  const keys = () => ({ active: "v1", keys: new Map([["v1", key]]) });
  const now = () => new Date(`${TODAY}T03:00:00Z`);
  const credits = new HelpdeskCredits(() => hmac);
  const fresh = async () => {
    const c = await setupPolicyCompany(db, keys, () => hmac);
    await c.ready();
    await c.publish();
    const { token } = await login(db, { email: c.email("a1"), password: PASSWORD }, { now: now() });
    return { c, token };
  };
  const { c, token } = await fresh();
  let during = async () => {};
  let calls = 0;
  const engine = new HelpdeskConversationEngine(db, {
    credits,
    keys,
    now,
    timeoutMs: 30_000,
    config: () => helpdeskModelConfig({ NODE_ENV: "test" }),
    connection: {
      kind: "mock",
      generate: async (...args) => {
        calls++;
        await during();
        return mockConnection.generate(...args);
      },
    },
  });
  const input = (question: string, over: object = {}) => ({
    requestId: randomUUID(),
    question,
    previous: [] as string[],
    choice: null,
    reasked: 0,
    ...over,
  });
  const states = async () =>
    (
      await db
        .select()
        .from(helpdeskCreditRequests)
        .where(eq(helpdeskCreditRequests.tenantId, c.tenantId))
    )
      .map((r) => r.state)
      .sort();

  const two = await engine.converse(token, input("교육비는요? 휴게시간은요? 우주여행은요?"));
  assert.equal(two.kind, "conversation");
  if (two.kind === "conversation") {
    assert.equal(two.credits, 1);
    assert.deepEqual(
      two.items.map((i) => i.kind),
      ["answer", "answer", "rephrase"],
    );
  }
  assert.equal(calls, 1);
  assert.deepEqual(await states(), ["used"]);
  console.log("대화 PG1 여러용건 1회호출·1크레딧·일부보류 통과");

  const none = await engine.converse(token, input("우주여행은요?"));
  assert.equal(none.kind === "conversation" && none.credits, 0);
  assert.equal(calls, 1);
  assert.deepEqual(await states(), ["released", "used"]);
  console.log("대화 PG2 답없는요청 호출0·예약해제 통과");

  // 같은 요청이 동시에 와도 한 번만 부르고 한 번만 차감한다.
  const same = input("그럼 한도는요?", { previous: ["교육비 알려줘"] });
  const both = await Promise.all([engine.converse(token, same), engine.converse(token, same)]);
  assert.equal(calls, 2);
  assert.deepEqual(both.map((r) => r.kind).sort(), ["conversation", "status"]);
  assert.deepEqual(await states(), ["released", "used", "used"]);
  await assert.rejects(engine.converse(token, { ...same, previous: ["휴게 알려줘"] }), {
    code: "CONFLICT",
  });
  console.log("대화 PG3 동일요청 동시도착 1회차감·이전질문변조 거부 통과");

  const third = { previous: ["우주여행은요?", "달나라요"], reasked: 2 };
  const list = await engine.converse(token, input("화성이요", third));
  assert.ok(list.kind === "conversation" && list.items[0].kind === "list");
  assert.equal(list.credits, 0);
  assert.deepEqual(list.items[0].sources.map((x) => x.name).sort(), ["지원 한도", "휴게"].sort());
  assert.equal(calls, 2);
  const choice = list.items[0].sources[0].clauseId;
  const picked = await engine.converse(token, input("화성이요", { ...third, choice }));
  assert.equal(picked.kind === "conversation" && picked.credits, 1);
  assert.equal(calls, 3);
  assert.deepEqual(await states(), ["released", "released", "used", "used", "used"]);
  console.log("대화 PG5 되묻기2회뒤 조항이름목록 0크레딧·골라서 답변 1크레딧 통과");

  during = async () => {
    during = async () => {};
    await c.stop("law");
  };
  const stopped = await engine.converse(token, input("교육비는요? 휴게시간은요?"));
  assert.deepEqual(
    [stopped.kind, stopped.kind === "withheld" && stopped.reason],
    ["withheld", "authorization_changed"],
  );
  assert.deepEqual(await states(), ["released", "released", "released", "used", "used", "used"]);
  console.log("대화 PG4 답변중 문서중단 전체보류·예약해제 통과(신규5종)");
}
