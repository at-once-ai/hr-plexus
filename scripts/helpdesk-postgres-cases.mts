import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { helpdeskKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { removeRole, withContext } from "@/modules/auth";
import { Regulations } from "@/modules/helpdesk";
import { helpdeskVersions } from "@/modules/helpdesk/schema";
import { changeEndDate, startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function helpdeskPostgresCases(db: Db, blockedRace: Race) {
  const c = await setupAuthCompany(db);
  const other = await setupAuthCompany(db);
  const system = <T,>(fn: (tx: Tx) => Promise<T>) =>
    withContext(db, c.tenantId, { kind: "system" }, fn, { today: TODAY });
  const subscription = await system((tx) =>
    startSubscription(tx, { module: "hr_ops", startDate: TODAY, basis: "합성 규정 PG 시험" }),
  );
  const keys = helpdeskKeys({
    HELPDESK_ACTIVE_KEY_VERSION: "pg",
    HELPDESK_ENCRYPTION_KEYS: JSON.stringify({ pg: randomBytes(32).toString("base64") }),
  });
  const service = new Regulations(() => keys);
  const input = {
    expectedRevision: 0,
    title: "합성 규정 PG",
    effectiveFrom: TODAY,
    clauses: [{ name: "식대", body: "합성 식대 규정입니다." }],
  };
  const first = await c.as("hrAll", (tx) => service.createDraft(tx, input));
  const second = await c.as("hrAll", (tx) =>
    service.createDraft(tx, {
      ...input,
      documentId: first.documentId,
      expectedRevision: 1,
    }),
  );
  const published = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await service.publish(tx, first.id, second.revision);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        return service.publish(tx, second.id, second.revision);
      }),
  );
  assert.equal(published[0].status, "fulfilled");
  assert.equal(published[1].status, "rejected");
  if (published[1].status === "rejected") assert.equal(published[1].reason.code, "CONFLICT");
  await assert.rejects(
    c.as("hrAll", (tx) => service.publish(tx, second.id, 3)),
    /기간/,
  );
  await withContext(
    db,
    other.tenantId,
    { kind: "system" },
    (tx) =>
      startSubscription(tx, { module: "hr_ops", startDate: TODAY, basis: "합성 격리 양성 대조군" }),
    { today: TODAY },
  );
  const foreign = await other.as("hrAll", (tx) => service.createDraft(tx, input));
  assert.equal((await other.as("hrAll", (tx) => service.read(tx, foreign.id))).id, foreign.id);
  const direct = await c.as("hrAll", (tx) =>
    tx.select().from(helpdeskVersions).where(eq(helpdeskVersions.tenantId, other.tenantId)),
  );
  assert.equal(direct.length, 0);
  await assert.rejects(
    c.as("hrAll", (tx) => service.read(tx, foreign.id)),
    (error: unknown) => (error as { code?: string }).code === "NOT_FOUND",
  );
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx
        .update(helpdeskVersions)
        .set({ status: "stopped", stoppedBy: c.users.hrAll, stoppedAt: new Date() })
        .where(eq(helpdeskVersions.id, first.id)),
    ),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "23514",
  );
  const stopped = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await service.stop(tx, first.id, 3);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        return service.read(tx, first.id);
      }),
  );
  assert.equal(stopped[0].status, "fulfilled");
  assert.equal(stopped[1].status, "rejected");
  if (stopped[1].status === "rejected") assert.equal(stopped[1].reason.code, "NOT_FOUND");
  await c.as("hrAll", (tx) => service.publish(tx, second.id, 4));
  const revocation = await blockedRace(
    (ready, gate) =>
      system(async (tx) => {
        await removeRole(tx, c.users.hrAll, "hr");
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        return service.createDraft(tx, input);
      }),
  );
  assert.equal(revocation[0].status, "fulfilled");
  assert.equal(revocation[1].status, "rejected");
  if (revocation[1].status === "rejected") assert.match(String(revocation[1].reason), /전사 범위/);
  const expiry = await blockedRace(
    (ready, gate) =>
      system(async (tx) => {
        await changeEndDate(tx, {
          subscriptionId: subscription.id,
          endDate: TODAY,
          reason: "합성 종료 경쟁",
        });
        ready();
        await gate;
      }),
    (mark) =>
      c.as(
        "a1",
        async (tx) => {
          await mark(tx);
          return service.read(tx, second.id);
        },
        { today: "2026-10-31" },
      ),
  );
  assert.equal(expiry[0].status, "fulfilled");
  assert.equal(expiry[1].status, "rejected");
  if (expiry[1].status === "rejected") assert.match(String(expiry[1].reason), /구독/);
  // 구독이 끝나도 시스템 키 검증은 가능하며 원문을 반환하지 않는다.
  assert.deepEqual(await system((tx) => service.verifyKeys(tx)), { count: 2 });
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_auth`);
      return tx.select().from(helpdeskVersions);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );
  console.log(
    "실제 PostgreSQL 규정 기반8종 통과(게시/중단/역할회수/구독종료 실제 잠금 경쟁4+기간중첩/직접SQL감사/고객사격리/운영사거부4), 키 검증 추가 통과",
  );
}
