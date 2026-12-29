// 2-2b 정원 계획: 실제 PostgreSQL에서 동시 등록·수정 경합과 최소 권한을 확인한다.
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { withContext } from "@/modules/auth";
import { createCode } from "@/modules/core-hr";
import {
  cancelHeadcountPlan,
  createHeadcountPlan,
  headcountOverview,
  updateHeadcountPlan,
} from "@/modules/hris";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (markPid: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function headcountPostgresCases(db: Db, blockedRace: Race) {
  const c = await setupAuthCompany(db);
  await withContext(
    db,
    c.tenantId,
    { kind: "system" },
    (tx) => startSubscription(tx, { module: "hris", startDate: TODAY, basis: "정원 PG 시험" }),
    { today: TODAY },
  );
  const period = { startDate: "2026-10-01", endDate: "2026-12-31" };
  const orgId = c.orgs.team1;

  // 1) 전사 HR과 범위 HR이 겹친 기간을 동시에 등록하면 뒤쪽은 기다렸다가 거부된다.
  let planId = "";
  const created = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        planId = (await createHeadcountPlan(tx, { orgId, ...period, planned: 5 })).id;
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        await createHeadcountPlan(tx, { orgId, ...period, planned: 7 });
      }),
  );
  assert.equal(created[0].status, "fulfilled");
  assert.equal(created[1].status, "rejected");
  assert.match(String((created[1] as PromiseRejectedResult).reason), /기간이 겹치는/);

  // 2) 같은 화면을 본 두 사람의 수정·취소는 먼저 끝난 쪽만 반영된다.
  const changed = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await updateHeadcountPlan(tx, planId, { ...period, planned: 6, version: 1 });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        await cancelHeadcountPlan(tx, planId, 1);
      }),
  );
  assert.equal(changed[0].status, "fulfilled");
  assert.equal(changed[1].status, "rejected");
  assert.match(String((changed[1] as PromiseRejectedResult).reason), /그사이/);
  const view = await c.as("lead1", (tx) => headcountOverview(tx));
  assert.deepEqual(view.total, {
    planned: 6,
    current: 3,
    onLeave: 0,
    expected: 3,
    vacancy: 3,
    surplus: 0,
  });

  // 3) 기간을 늘리는 수정과 직무별 새 등록이 겹쳐도 뒤쪽이 거부된다.
  const jobCodeId = await c.run((tx) =>
    createCode(tx, { kind: "job", code: "PG-JOB", name: "경합 직무" }),
  );
  const extended = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await updateHeadcountPlan(tx, planId, {
          startDate: period.startDate,
          endDate: "2027-03-31",
          planned: 6,
          version: 2,
        });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        await createHeadcountPlan(tx, {
          orgId,
          jobCodeId,
          startDate: "2027-01-01",
          endDate: "2027-06-30",
          planned: 1,
        });
      }),
  );
  assert.equal(extended[0].status, "fulfilled");
  assert.equal(extended[1].status, "rejected");
  assert.match(String((extended[1] as PromiseRejectedResult).reason), /기간이 겹치는/);

  // 4) 보관 점검 역할은 회사 ID만 읽는다.
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local role operator_archive_check_owner`);
    const found = await tx.execute<{ present: boolean }>(
      sql`select exists(select 1 from public.hris_headcount_plans where tenant_id = ${c.tenantId}::uuid) as present`,
    );
    assert.equal(found.rows[0].present, true);
  });
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select planned_count from public.hris_headcount_plans`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );
  console.log("정원 계획 실제 잠금 경합3종(등록·수정/취소·기간 연장)·보관 역할 최소 권한 통과");
}
