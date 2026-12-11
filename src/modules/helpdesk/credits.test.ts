import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { helpdeskKeys, helpdeskRequestKey } from "@/config/env";
import { recordAudit, withContext } from "@/modules/auth";
import { auditLogs, users } from "@/modules/auth/schema";
import {
  changeEndDate,
  correctCreditUsage,
  listPeriods,
  recordCreditUsage,
} from "@/modules/subscription";
import { creditUsages } from "@/modules/subscription/schema";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { subscribeForTest } from "@/test/subscription-fixture";
import {
  helpdeskCreditAlerts,
  helpdeskCreditBudget,
  helpdeskCreditMonths,
  helpdeskCreditRequests,
} from "./credit-schema";
import { HelpdeskCredits } from "./credits";
import { Regulations } from "./regulations";

let db: Awaited<ReturnType<typeof createTestDb>>["db"];
let client: Awaited<ReturnType<typeof createTestDb>>["client"];
const hmac = randomBytes(32);
const keyring = helpdeskKeys({
  HELPDESK_ACTIVE_KEY_VERSION: "test",
  HELPDESK_ENCRYPTION_KEYS: JSON.stringify({ test: randomBytes(32).toString("base64") }),
});
const question = "합성-질문원문-식대규정을 알려주세요";
beforeAll(async () => {
  ({ db, client } = await createTestDb());
});
afterAll(async () => {
  await client?.close();
});
async function fixture(budget = 100000) {
  const c = await setupAuthCompany(db);
  await subscribeForTest(db, c.tenantId, ["hr_ops"]);
  const service = new HelpdeskCredits(() => hmac);
  const system = <T>(fn: Parameters<typeof withContext<T>>[3], today = TODAY) =>
    withContext(db, c.tenantId, { kind: "system" }, fn, { today });
  const [b] = await db.select().from(helpdeskCreditBudget);
  await system((tx) =>
    service.setTestBudget(tx, { dailyLimit: budget, expectedRevision: b.revision }),
  );
  const regulations = new Regulations(() => keyring);
  const v = await c.as("hrAll", (tx) =>
    regulations.createDraft(tx, {
      expectedRevision: 0,
      title: "합성 식대",
      effectiveFrom: TODAY,
      clauses: [{ name: "식대", body: "합성 식대는 월 10만원입니다." }],
    }),
  );
  await c.as("hrAll", (tx) => regulations.publish(tx, v.id, 1));
  const reserve = (
    role: "a1" | "lead2" | "m2" | "lead1" | "hrAll" = "a1",
    id: string = randomUUID(),
  ) => c.as(role, (tx) => service.reserve(tx, { requestId: id, question }));
  const limit = async (n: number) => {
    const b = await c.as("admin", (tx) => service.balance(tx));
    return c.as("admin", (tx) => service.setLimit(tx, { limit: n, expectedRevision: b.revision }));
  };
  return { c, service, system, regulations, v, reserve, limit };
}

test("월1000 기본량·예약 포함 잔량·상한 축소·sysadmin 권한을 적용한다", async () => {
  const { c, service, reserve, limit } = await fixture();
  expect(await c.as("admin", (tx) => service.balance(tx))).toMatchObject({
    month: "2026-10-01",
    limit: 1000,
    available: 1000,
    used: 0,
    reserved: 0,
  });
  await limit(1);
  const r = await reserve();
  expect(await c.as("admin", (tx) => service.balance(tx))).toMatchObject({
    available: 0,
    used: 0,
    reserved: 1,
  });
  await expect(reserve("lead2")).rejects.toMatchObject({ code: "LIMIT" });
  await expect(limit(0)).rejects.toMatchObject({ code: "LIMIT" });
  await expect(
    c.as("hrAll", (tx) => service.setLimit(tx, { limit: 999, expectedRevision: 1 })),
  ).rejects.toThrow(/시스템 관리자/);
  await expect(c.as("a1", (tx) => service.balance(tx))).rejects.toThrow(/시스템 관리자/);
  await c.as("a1", (tx) => service.finishWithoutAnswer(tx, r.id, "not_called"));
  await limit(0);
  await expect(reserve()).rejects.toMatchObject({ code: "LIMIT" });
});

test("같은ID·같은본문은 재예약0, 다른본문은 거부하고 원문/무키해시는 보관하지 않는다", async () => {
  const { c, service, reserve } = await fixture();
  const r = await reserve();
  expect(await reserve("a1", r.id)).toMatchObject({ fresh: false, state: "reserved" });
  await expect(
    c.as("a1", (tx) => service.reserve(tx, { requestId: r.id, question: "다른본문" })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(c.as("lead2", (tx) => service.status(tx, r.id))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  const raw = await db
    .select()
    .from(helpdeskCreditRequests)
    .where(eq(helpdeskCreditRequests.tenantId, c.tenantId));
  const logs = await c.run((tx) => tx.select().from(auditLogs));
  expect(JSON.stringify({ raw, logs })).not.toContain(question);
  expect(raw[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
  const changedKey = new HelpdeskCredits(() => randomBytes(32));
  await expect(
    c.as("a1", (tx) => changedKey.reserve(tx, { requestId: r.id, question })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

test("외부호출 시작은 한 번만, 정상답변 확정은1크레딧·원장/예약 원자적 반영", async () => {
  const { c, service, reserve, v, limit } = await fixture();
  await limit(1);
  const r = await reserve();
  expect(await c.as("a1", (tx) => service.beginCall(tx, r.id))).toEqual({ invoke: true });
  expect(await c.as("a1", (tx) => service.beginCall(tx, r.id))).toEqual({ invoke: false });
  await expect(
    c.as("a1", (tx) => service.commitAnswer(tx, r.id, [randomUUID()])),
  ).rejects.toMatchObject({ code: "STATE" });
  expect(await c.as("a1", (tx) => service.commitAnswer(tx, r.id, [v.id]))).toEqual({
    state: "used",
    fresh: true,
  });
  expect(await c.as("a1", (tx) => service.commitAnswer(tx, r.id, [v.id]))).toEqual({
    state: "used",
    fresh: false,
  });
  expect(await c.as("a1", (tx) => service.status(tx, r.id))).toMatchObject({
    credits: 1,
    responseRecoverable: false,
  });
  expect(await c.as("admin", (tx) => service.balance(tx))).toMatchObject({
    used: 1,
    reserved: 0,
    available: 0,
  });
  expect(await c.run((tx) => tx.select().from(creditUsages))).toHaveLength(1);
  await expect(
    c.as("a1", (tx) => service.finishWithoutAnswer(tx, r.id, "failed")),
  ).rejects.toMatchObject({ code: "STATE" });
});

test("실패/보류는0, 불명상태는 차감없이 예약 유지·자동 재호출 금지·명시적 운영정리만", async () => {
  const { c, service, system, reserve, limit } = await fixture();
  await limit(1);
  for (const result of ["failed", "withheld"] as const) {
    const r = await reserve();
    await c.as("a1", (tx) => service.beginCall(tx, r.id));
    await c.as("a1", (tx) => service.finishWithoutAnswer(tx, r.id, result));
  }
  const r = await reserve();
  await c.as("a1", (tx) => service.beginCall(tx, r.id));
  await c.as("a1", (tx) => service.finishWithoutAnswer(tx, r.id, "unknown"));
  expect(await c.as("admin", (tx) => service.balance(tx))).toMatchObject({
    used: 0,
    reserved: 1,
    available: 0,
  });
  expect(await c.as("a1", (tx) => service.beginCall(tx, r.id))).toEqual({ invoke: false });
  await expect(
    c.as("a1", (tx) => service.finishWithoutAnswer(tx, r.id, "failed")),
  ).rejects.toMatchObject({ code: "STATE" });
  await expect(
    c.as("admin", (tx) => service.resolveUnknown(tx, r.id, "confirmed_no_answer")),
  ).rejects.toThrow(/서버 운영/);
  await system((tx) => service.resolveUnknown(tx, r.id, "confirmed_no_answer"));
  expect(await c.as("admin", (tx) => service.balance(tx))).toMatchObject({
    used: 0,
    reserved: 0,
    available: 1,
  });
  expect(await reserve("a1", r.id)).toMatchObject({ fresh: false, state: "released" });
});

test("수기 승인만 추가량을 늘리며 revision·월 구분·기존 불변 정정을 유지한다", async () => {
  const { c, service, system, reserve, limit, v } = await fixture();
  await limit(0);
  const grant = { amount: 1, mode: "prepaid" as const, basis: "합성 계약", expectedRevision: 1 };
  await expect(c.as("admin", (tx) => service.approveExtra(tx, grant))).rejects.toThrow(/서버 운영/);
  await system((tx) => service.approveExtra(tx, grant));
  await expect(system((tx) => service.approveExtra(tx, grant))).rejects.toMatchObject({
    code: "CONFLICT",
  });
  const r = await reserve();
  await c.as("a1", (tx) => service.beginCall(tx, r.id));
  await c.as("a1", (tx) => service.commitAnswer(tx, r.id, [v.id]));
  const [u] = await c.run((tx) => tx.select().from(creditUsages));
  await system((tx) =>
    correctCreditUsage(tx, { usageId: u.id, credits: 1, reason: "합성 오류 정정" }),
  );
  expect(await c.as("admin", (tx) => service.balance(tx))).toMatchObject({
    used: 0,
    extra: 1,
    available: 1,
  });
  expect(await c.run((tx) => tx.select().from(creditUsages))).toHaveLength(2);
  expect(await c.as("admin", (tx) => service.balance(tx), { today: "2026-11-01" })).toMatchObject({
    month: "2026-11-01",
    extra: 0,
    used: 0,
    reserved: 0,
    limit: 1000,
  });
});

test("80/100% 알림은 예약 포함·월/단계별 한 번, 해제/정정으로 중복하지 않는다", async () => {
  const { c, service, reserve, limit } = await fixture();
  await limit(5);
  for (const role of ["a1", "lead2", "m2"] as const) {
    const r = await reserve(role);
    await c.as(role, (tx) => service.beginCall(tx, r.id));
    // 원문/공급자 없이도 임계값을 시험하기 위해 합성 기존 원장 사용을 기록한다.
    await c.as(role, (tx) => service.finishWithoutAnswer(tx, r.id, "withheld"));
    await c.as(role, (tx) =>
      recordCreditUsage(tx, { module: "hr_ops", feature: "합성 기존 기능", credits: 1 }),
    );
  }
  const r4 = await reserve();
  expect((await c.as("admin", (tx) => service.balance(tx))).notifications).toEqual([80]);
  const r5 = await reserve("lead2");
  expect((await c.as("admin", (tx) => service.balance(tx))).notifications).toEqual([80, 100]);
  await c.as("a1", (tx) => service.finishWithoutAnswer(tx, r4.id, "not_called"));
  await c.as("lead2", (tx) => service.finishWithoutAnswer(tx, r5.id, "not_called"));
  await reserve();
  expect((await c.as("admin", (tx) => service.balance(tx))).notifications).toEqual([80, 100]);
});

test("사용자1/회사4 동시예약·사용자 분당10·공유 전역예산으로 실패호출도 제한한다", async () => {
  const { c, service, reserve } = await fixture();
  await reserve();
  await expect(reserve()).rejects.toMatchObject({ code: "LIMIT" });
  await reserve("lead2");
  await reserve("m2");
  await reserve("lead1");
  await expect(reserve("hrAll")).rejects.toMatchObject({ code: "LIMIT" });
  const f = await fixture();
  for (let i = 0; i < 10; i++) {
    const r = await f.reserve();
    await f.c.as("a1", (tx) => f.service.finishWithoutAnswer(tx, r.id, "not_called"));
  }
  await expect(f.reserve()).rejects.toMatchObject({ code: "LIMIT" });
  const disabled = await fixture(0);
  await expect(disabled.reserve()).rejects.toMatchObject({ code: "LIMIT" });
  expect((await c.as("admin", (tx) => service.balance(tx))).reserved).toBe(4);
});

test("월 경계·규정 중단·구독 종료 후에는 정상 확정하지 않고 예약을 유지한다", async () => {
  const { c, service, reserve, system, regulations, v } = await fixture();
  const r = await reserve();
  await c.as("a1", (tx) => service.beginCall(tx, r.id));
  await expect(
    c.as("a1", (tx) => service.commitAnswer(tx, r.id, [v.id]), { today: "2026-11-01" }),
  ).rejects.toMatchObject({ code: "STATE" });
  await c.as("hrAll", (tx) => regulations.stop(tx, v.id, 2));
  await expect(c.as("a1", (tx) => service.commitAnswer(tx, r.id, [v.id]))).rejects.toMatchObject({
    code: "STATE",
  });
  const periods = await c.as("admin", (tx) => listPeriods(tx));
  const period = periods.find((p) => p.module === "hr_ops");
  expect(period).toBeTruthy();
  await system((tx) =>
    changeEndDate(tx, {
      subscriptionId: period?.id as string,
      endDate: TODAY,
      reason: "합성 종료",
    }),
  );
  await expect(
    c.as("a1", (tx) => service.commitAnswer(tx, r.id, [v.id]), { today: "2026-10-31" }),
  ).rejects.toThrow();
  expect(
    (await db.select().from(helpdeskCreditRequests).where(eq(helpdeskCreditRequests.id, r.id)))[0]
      .state,
  ).toBe("calling");
});

test("다른 고객사·위조배우·중지계정·운영사 역할은 예약/원장에 접근하지 못한다", async () => {
  const f = await fixture();
  const other = await fixture();
  const r = await f.reserve();
  await expect(other.c.as("a1", (tx) => f.service.status(tx, r.id))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(f.c.as("admin", (tx) => f.service.status(tx, r.id))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(
    withContext(
      db,
      other.c.tenantId,
      { kind: "user", userId: f.c.users.a1 },
      (tx) => f.service.status(tx, r.id),
      { today: TODAY },
    ),
  ).rejects.toThrow();
  await f.c.run((tx) =>
    tx.update(users).set({ disabledAt: new Date() }).where(eq(users.id, f.c.users.a1)),
  );
  await expect(f.c.as("a1", (tx) => f.service.status(tx, r.id))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_auth`);
      return tx.select().from(helpdeskCreditRequests);
    }),
  ).rejects.toMatchObject({ cause: { code: "42501" } });
});

test("직접 SQL에서도 삭제·잘못된 원장·예약 없는 과금을 거부한다", async () => {
  const { c, service, reserve } = await fixture();
  const r = await reserve();
  await expect(
    c.as("a1", (tx) => tx.execute(sql`delete from helpdesk_credit_requests where id=${r.id}`)),
  ).rejects.toMatchObject({ cause: { code: "42501" } });
  await expect(
    c.as("a1", (tx) =>
      tx
        .update(helpdeskCreditRequests)
        .set({ state: "used", usageId: randomUUID() })
        .where(eq(helpdeskCreditRequests.id, r.id)),
    ),
  ).rejects.toMatchObject({ cause: { code: "23514" } });
  await c.as("a1", (tx) => service.beginCall(tx, r.id));
  await expect(
    c.as("a1", (tx) =>
      tx
        .update(helpdeskCreditRequests)
        .set({ state: "used", usageId: randomUUID() })
        .where(eq(helpdeskCreditRequests.id, r.id)),
    ),
  ).rejects.toThrow();
  await expect(
    c.as("a1", (tx) =>
      recordCreditUsage(tx, { module: "hr_ops", feature: "helpdesk.answer", credits: 1 }),
    ),
  ).rejects.toMatchObject({ cause: { code: "23514" } });
  expect((await c.as("a1", (tx) => service.status(tx, r.id))).state).toBe("calling");
});

test("키 설정·입력 상한을 검사하고 실패한 예약은 월 초기화도 롤백한다", async () => {
  const { c, service, reserve } = await fixture(0);
  expect(() => helpdeskRequestKey({})).toThrow(/HELPDESK_REQUEST_HMAC_KEY/);
  expect(helpdeskRequestKey({ HELPDESK_REQUEST_HMAC_KEY: hmac.toString("base64") })).toEqual(hmac);
  await expect(
    c.as("a1", (tx) =>
      service.reserve(tx, { requestId: randomUUID(), question: "가".repeat(2001) }),
    ),
  ).rejects.toMatchObject({ code: "INPUT" });
  await expect(reserve()).rejects.toMatchObject({ code: "LIMIT" });
  expect(
    await db
      .select()
      .from(helpdeskCreditMonths)
      .where(
        and(
          eq(helpdeskCreditMonths.tenantId, c.tenantId),
          eq(helpdeskCreditMonths.month, "2026-10-01"),
        ),
      ),
  ).toHaveLength(0);
  await c.run((tx) =>
    recordAudit(tx, { action: "test.no_question", detail: { state: "synthetic" } }),
  );
});

test("미호출 예약 만료는 해제하지만 호출 중 만료는 불명으로 유지하며 재호출하지 않는다", async () => {
  const { c, service, system, reserve } = await fixture();
  const notCalled = await reserve();
  const calling = await reserve("lead2");
  await c.as("lead2", (tx) => service.beginCall(tx, calling.id));
  const future = new HelpdeskCredits(
    () => hmac,
    () => new Date(Date.now() + 6 * 60_000),
  );
  expect(await system((tx) => future.expireStale(tx))).toEqual({ count: 2 });
  expect(await c.as("a1", (tx) => service.status(tx, notCalled.id))).toMatchObject({
    state: "released",
    credits: 0,
  });
  expect(await c.as("lead2", (tx) => service.status(tx, calling.id))).toMatchObject({
    state: "unknown",
    credits: null,
  });
  expect(await c.as("lead2", (tx) => service.beginCall(tx, calling.id))).toEqual({ invoke: false });
  expect(await system((tx) => future.expireStale(tx))).toEqual({ count: 0 });
  expect(await c.as("admin", (tx) => service.balance(tx))).toMatchObject({ used: 0, reserved: 1 });
});

test("응답 후 DB커밋 실패는 사용/예약을 함께 롤백하고 호출 시작 상태를 보존한다", async () => {
  const { c, service, reserve, v } = await fixture();
  const r = await reserve();
  await c.as("a1", (tx) => service.beginCall(tx, r.id));
  await expect(
    c.as("a1", async (tx) => {
      await service.commitAnswer(tx, r.id, [v.id]);
      throw new Error("합성 커밋 전 장애");
    }),
  ).rejects.toThrow(/합성 커밋 전 장애/);
  expect(await c.as("admin", (tx) => service.balance(tx))).toMatchObject({ used: 0, reserved: 1 });
  expect(await c.as("a1", (tx) => service.beginCall(tx, r.id))).toEqual({ invoke: false });
  await c.as("a1", (tx) => service.finishWithoutAnswer(tx, r.id, "unknown"));
  expect(await c.as("a1", (tx) => service.status(tx, r.id))).toMatchObject({
    state: "unknown",
    responseRecoverable: false,
  });
});

test("직접 SQL로 알림을 위조하거나 일반 사용자 집계 함수·내부 집계를 호출할 수 없다", async () => {
  const { c, limit } = await fixture();
  await limit(1000);
  await expect(
    c.as("a1", (tx) =>
      tx
        .insert(helpdeskCreditAlerts)
        .values({ tenantId: c.tenantId, month: "2026-10-01", stage: 100 }),
    ),
  ).rejects.toMatchObject({ cause: { code: "42501" } });
  for (const internal of [false, true]) {
    await expect(
      c.as("a1", (tx) =>
        internal
          ? tx.execute(sql`select * from helpdesk_credit_totals_internal('2026-10-01'::date)`)
          : tx.execute(sql`select * from helpdesk_credit_totals('2026-10-01'::date)`),
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  }
  expect(await c.as("a1", (tx) => tx.select().from(helpdeskCreditMonths))).toHaveLength(0);
});

test("기존 hr_ops 원장 사용도 같은 트랜잭션에서80/100% 알림을 생성한다", async () => {
  const { c, service, limit } = await fixture();
  await limit(5);
  await c.as("a1", (tx) =>
    recordCreditUsage(tx, { module: "hr_ops", feature: "합성 기존 기능", credits: 4 }),
  );
  expect((await c.as("admin", (tx) => service.balance(tx))).notifications).toEqual([80]);
  await c.as("a1", (tx) =>
    recordCreditUsage(tx, { module: "hr_ops", feature: "합성 기존 기능", credits: 1 }),
  );
  expect((await c.as("admin", (tx) => service.balance(tx))).notifications).toEqual([80, 100]);
  await expect(
    c.as("a1", (tx) =>
      recordCreditUsage(tx, { module: "hr_ops", feature: "합성 기존 기능", credits: 1 }),
    ),
  ).rejects.toMatchObject({ cause: { code: "23514" } });
});
