import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { helpdeskKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { withContext } from "@/modules/auth";
import { HelpdeskCredits, Regulations } from "@/modules/helpdesk";
import { helpdeskCreditBudget } from "@/modules/helpdesk/credit-schema";
import { correctCreditUsage, startSubscription } from "@/modules/subscription";
import { creditUsages } from "@/modules/subscription/schema";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function helpdeskCreditPostgresCases(db: Db, blockedRace: Race) {
  const hmac = randomBytes(32);
  const service = new HelpdeskCredits(() => hmac);
  const keys = helpdeskKeys({
    HELPDESK_ACTIVE_KEY_VERSION: "credit_pg",
    HELPDESK_ENCRYPTION_KEYS: JSON.stringify({ credit_pg: randomBytes(32).toString("base64") }),
  });
  const regulations = new Regulations(() => keys);
  const c = await setupAuthCompany(db);
  const other = await setupAuthCompany(db);
  const system = <T,>(fn: (tx: Tx) => Promise<T>) =>
    withContext(db, c.tenantId, { kind: "system" }, fn, { today: TODAY });
  const otherSystem = <T,>(fn: (tx: Tx) => Promise<T>) =>
    withContext(db, other.tenantId, { kind: "system" }, fn, { today: TODAY });
  for (const company of [c, other])
    await withContext(
      db,
      company.tenantId,
      { kind: "system" },
      (tx) =>
        startSubscription(tx, { module: "hr_ops", startDate: TODAY, basis: "합성 크레딧 PG" }),
      { today: TODAY },
    );
  const [budget] = await db.select().from(helpdeskCreditBudget);
  await system((tx) =>
    service.setTestBudget(tx, { dailyLimit: 100000, expectedRevision: budget.revision }),
  );
  const version = await c.as("hrAll", (tx) =>
    regulations.createDraft(tx, {
      expectedRevision: 0,
      title: "합성 크레딧 근거",
      effectiveFrom: TODAY,
      clauses: [{ name: "근거", body: "합성 시험용 본문" }],
    }),
  );
  await c.as("hrAll", (tx) => regulations.publish(tx, version.id, 1));
  await c.as("admin", (tx) => service.setLimit(tx, { limit: 1, expectedRevision: 0 }));
  const reserve = (tx: Tx, requestId: string = randomUUID()) =>
    service.reserve(tx, { requestId, question: "합성 PG 질문" });
  const rejectedLimit = (r: PromiseSettledResult<unknown>) => {
    assert.equal(r.status, "rejected");
    if (r.status === "rejected") assert.equal(r.reason.code, "LIMIT");
  };
  const lastId = randomUUID();
  const last = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        await reserve(tx, lastId);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("lead2", async (tx) => {
        await mark(tx);
        return reserve(tx);
      }),
  );
  assert.equal(last[0].status, "fulfilled");
  rejectedLimit(last[1]);
  assert.equal((await c.as("admin", (tx) => service.balance(tx))).reserved, 1);
  await c.as("a1", (tx) => service.finishWithoutAnswer(tx, lastId, "not_called"));

  const duplicateId = randomUUID();
  const duplicate = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        const r = await reserve(tx, duplicateId);
        ready();
        await gate;
        return r;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        return reserve(tx, duplicateId);
      }),
  );
  assert.equal(duplicate[0].status, "fulfilled");
  assert.equal(duplicate[1].status, "fulfilled");
  if (duplicate[0].status === "fulfilled")
    assert.equal((duplicate[0].value as { fresh: boolean }).fresh, true);
  if (duplicate[1].status === "fulfilled")
    assert.equal((duplicate[1].value as { fresh: boolean }).fresh, false);
  const claim = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        const r = await service.beginCall(tx, duplicateId);
        ready();
        await gate;
        return r;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        return service.beginCall(tx, duplicateId);
      }),
  );
  assert.equal(claim[0].status, "fulfilled");
  assert.equal(claim[1].status, "fulfilled");
  if (claim[0].status === "fulfilled") assert.deepEqual(claim[0].value, { invoke: true });
  if (claim[1].status === "fulfilled") assert.deepEqual(claim[1].value, { invoke: false });
  await c.as("a1", (tx) => service.finishWithoutAnswer(tx, duplicateId, "failed"));

  const shrinkId = randomUUID();
  const shrink = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        await reserve(tx, shrinkId);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("admin", async (tx) => {
        await mark(tx);
        return service.setLimit(tx, { limit: 0, expectedRevision: 1 });
      }),
  );
  assert.equal(shrink[0].status, "fulfilled");
  rejectedLimit(shrink[1]);
  await c.as("a1", (tx) => service.finishWithoutAnswer(tx, shrinkId, "not_called"));

  const used = await c.as("a1", (tx) => reserve(tx));
  await c.as("a1", (tx) => service.beginCall(tx, used.id));
  await c.as("a1", (tx) => service.commitAnswer(tx, used.id, [version.id]));
  const [usage] = await system((tx) =>
    tx.select().from(creditUsages).where(eq(creditUsages.tenantId, c.tenantId)),
  );
  const afterCorrection = randomUUID();
  const correction = await blockedRace(
    (ready, gate) =>
      system(async (tx) => {
        await correctCreditUsage(tx, { usageId: usage.id, credits: 1, reason: "합성 동시 정정" });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        return reserve(tx, afterCorrection);
      }),
  );
  assert.equal(correction[0].status, "fulfilled");
  assert.equal(correction[1].status, "fulfilled");
  await c.as("a1", (tx) => service.beginCall(tx, afterCorrection));
  const finalize = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        const r = await service.commitAnswer(tx, afterCorrection, [version.id]);
        ready();
        await gate;
        return r;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        return service.commitAnswer(tx, afterCorrection, [version.id]);
      }),
  );
  assert.equal(finalize[0].status, "fulfilled");
  assert.equal(finalize[1].status, "fulfilled");
  if (finalize[0].status === "fulfilled")
    assert.equal((finalize[0].value as { fresh: boolean }).fresh, true);
  if (finalize[1].status === "fulfilled")
    assert.equal((finalize[1].value as { fresh: boolean }).fresh, false);
  assert.equal((await c.as("admin", (tx) => service.balance(tx))).used, 1);

  await other.as("admin", (tx) => service.setLimit(tx, { limit: 0, expectedRevision: 0 }));
  const approvedId = randomUUID();
  const grant = await blockedRace(
    (ready, gate) =>
      otherSystem(async (tx) => {
        await service.approveExtra(tx, {
          amount: 1,
          mode: "postpaid",
          basis: "합성 계약",
          expectedRevision: 1,
        });
        ready();
        await gate;
      }),
    (mark) =>
      other.as("a1", async (tx) => {
        await mark(tx);
        return reserve(tx, approvedId);
      }),
  );
  assert.equal(grant[0].status, "fulfilled");
  assert.equal(grant[1].status, "fulfilled");
  await assert.rejects(
    c.as("a1", (tx) => service.status(tx, approvedId)),
    (e: unknown) => (e as { code?: string }).code === "NOT_FOUND",
  );
  await c.as("admin", (tx) => service.setLimit(tx, { limit: 2, expectedRevision: 1 }));
  await other.as("admin", (tx) => service.setLimit(tx, { limit: 1, expectedRevision: 2 }));
  const counts = await db.execute(
    sql`select count(*)::int as n from helpdesk_credit_requests where created_at>=date_trunc('day',clock_timestamp() at time zone 'UTC') at time zone 'UTC'`,
  );
  const [beforeGlobal] = await db.select().from(helpdeskCreditBudget);
  await system((tx) =>
    service.setTestBudget(tx, {
      dailyLimit: Number(counts.rows[0].n) + 1,
      expectedRevision: beforeGlobal.revision,
    }),
  );
  const global = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        await reserve(tx);
        ready();
        await gate;
      }),
    (mark) =>
      other.as("lead2", async (tx) => {
        await mark(tx);
        return reserve(tx);
      }),
  );
  assert.equal(global[0].status, "fulfilled");
  rejectedLimit(global[1]);
  console.log(
    "실제 PostgreSQL 크레딧 경합8종 통과(마지막1·동일ID·단일호출선점·상한축소·정정/예약·이중확정·수기승인·고객사간공유예산), 교차요청 거부 추가 확인",
  );
}
