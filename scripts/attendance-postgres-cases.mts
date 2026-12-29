// 2-1a 근태·휴가 MVP 실제 PostgreSQL 18 격리·동시성·직접 SQL 차단 회귀 시험.
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import {
  cancelCorrectionRequest,
  clockIn,
  createWorkType,
  decideCorrectionRequest,
  getMyWeeklySummary,
  getTeamAttendanceStatus,
  requestCorrection,
} from "@/modules/attendance";
import { withContext } from "@/modules/auth";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function attendancePostgresCases(db: Db, blockedRace: Race) {
  const c = await setupAuthCompany(db);
  const other = await setupAuthCompany(db);
  await withContext(
    db,
    c.tenantId,
    { kind: "system" },
    (tx) =>
      startSubscription(tx, {
        module: "attendance",
        startDate: "2026-10-01",
        basis: "attendance-pg-test",
      }),
    { today: "2026-10-01" },
  );

  // 1) 동시 중복 출근 체크 → advisory lock + UNIQUE로 1건만 성공
  const clockIns = await Promise.allSettled([
    c.as("a1", (tx) => clockIn(tx, { now: new Date("2026-10-15T00:00:00Z") })),
    c.as("a1", (tx) => clockIn(tx, { now: new Date("2026-10-15T00:01:00Z") })),
  ]);
  assert.equal(clockIns.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(clockIns.filter((r) => r.status === "rejected").length, 1);

  // 2) 동시 중복 정정 요청 → partial unique index + lock으로 1건만 성공
  const reqs = await Promise.allSettled([
    c.as("a1", (tx) =>
      requestCorrection(tx, {
        workDate: TODAY,
        requestedClockInAt: new Date("2026-10-15T00:00:00Z"),
        requestedClockOutAt: new Date("2026-10-15T09:00:00Z"),
        reason: "동시 요청 A",
      }),
    ),
    c.as("a1", (tx) =>
      requestCorrection(tx, {
        workDate: TODAY,
        requestedClockInAt: new Date("2026-10-15T00:00:00Z"),
        requestedClockOutAt: new Date("2026-10-15T09:30:00Z"),
        reason: "동시 요청 B",
      }),
    ),
  ]);
  assert.equal(reqs.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(reqs.filter((r) => r.status === "rejected").length, 1);
  const createdReq = reqs.find((r) => r.status === "fulfilled");
  assert.ok(createdReq && createdReq.status === "fulfilled");
  const requestId = (createdReq.value as { id: string }).id;

  // 3) 실제 잠금 대기: 리더 승인 vs 직원 취소 동시 경합 → 선행 1건만 성공
  const race = await blockedRace(
    (ready, gate) =>
      c.as("lead1", async (tx) => {
        await decideCorrectionRequest(tx, { requestId, decision: "approved", note: "승인 선행" });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        return cancelCorrectionRequest(tx, requestId);
      }),
  );
  assert.equal(race[0].status, "fulfilled");
  assert.equal(race[1].status, "rejected");

  // 4) 근무 유형 생성 후 타 고객사 조회 차단 + operator_archive_check_owner는 tenant_id만 조회 가능
  await c.as("hrAll", (tx) =>
    createWorkType(tx, {
      code: "PG-FIXED",
      name: "PG 고정근무",
      kind: "fixed",
      workDays: [1, 2, 3, 4, 5],
      startMinute: 540,
      endMinute: 1080,
    }),
  );
  const cross = await other.run((tx) => tx.execute(sql`select * from public.attendance_records`));
  assert.equal(cross.rows.length, 0);

  await db.transaction(async (tx) => {
    await tx.execute(sql`set local role operator_archive_check_owner`);
    const found = await tx.execute<{ present: boolean }>(
      sql`select exists(select 1 from public.attendance_records where tenant_id = ${c.tenantId}::uuid) as present`,
    );
    assert.equal(found.rows[0].present, true);
  });
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select note from public.attendance_records`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );

  // 5) 2-1b 주 52시간·팀 현황 권한 격리 (실제 PostgreSQL RLS 포함)
  const pgNow = new Date("2026-10-30T09:00:00Z"); // 18:00 KST
  const myWeekly = await c.as("a1", (tx) => getMyWeeklySummary(tx, { now: pgNow }));
  assert.equal(myWeekly.linkedEmployeeId, c.people.a1);
  assert.ok((myWeekly.summary?.workedMinutes ?? 0) > 0);
  const adminTeam = await c.as("admin", (tx) => getTeamAttendanceStatus(tx, { now: pgNow }));
  assert.equal(adminTeam.access, "none");
  const execTeam = await c.as("exec", (tx) => getTeamAttendanceStatus(tx, { now: pgNow }));
  assert.equal(execTeam.access, "summary");
  assert.equal(execTeam.members.length, 0);
  assert.ok(execTeam.orgSummary.length > 0);
  const lead1Team = await c.as("lead1", (tx) => getTeamAttendanceStatus(tx, { now: pgNow }));
  assert.equal(lead1Team.access, "detail");
  assert.ok(lead1Team.members.some((m) => m.employeeId === c.people.a1));
  assert.ok(!lead1Team.members.some((m) => m.employeeId === c.people.m1));

  console.log(
    "근태·휴가 2-1a/2-1b 실제 PostgreSQL 18 동시 출근·중복 정정·승인/취소 실제 잠금 경합·주52시간 팀 격리·타사/보관역할 격리 통과",
  );
}
