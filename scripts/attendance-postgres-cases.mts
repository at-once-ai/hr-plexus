// 2-1a 근태·휴가 MVP 실제 PostgreSQL 18 격리·동시성·직접 SQL 차단 회귀 시험.
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import {
  cancelCorrectionRequest,
  cancelLeaveRequest,
  clock,
  clockIn,
  createWorkType,
  decideCorrectionRequest,
  decideLeaveRequest,
  decidePlaceCheck,
  ensureDefaultLeaveTypes,
  getMyWeeklySummary,
  getTeamAttendanceStatus,
  listLeaveTypes,
  listMyLocationUsages,
  listPendingPlaceChecks,
  requestCorrection,
  requestLeave,
  setLocationConsent,
  syncEmployeeAnnualLeave,
  updateAttendanceSettings,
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

  // 6) 2-1c 휴가·연차 실제 PostgreSQL 18 동시 잔여 초과 경합·승인/취소 잠금 경합·보관역할 격리
  await c.as("hrAll", (tx) => ensureDefaultLeaveTypes(tx));
  await c.as("hrAll", (tx) => syncEmployeeAnnualLeave(tx, c.people.a1, TODAY));
  const leaveTypes = await c.as("a1", (tx) => listLeaveTypes(tx));
  const annualType = leaveTypes.find((x) => x.code === "ANNUAL");
  assert.ok(annualType);

  // 잔여 15일 상태에서 10일짜리 2건 동시 신청 → advisory lock으로 1건만 성공(총 20일 초과 차단)
  const leaveReqs = await Promise.allSettled([
    c.as("a1", (tx) =>
      requestLeave(tx, {
        leaveTypeId: annualType.id,
        startDate: "2026-11-02",
        endDate: "2026-11-13", // 영업일 10일
        unit: "day",
        reason: "동시 휴가 A",
      }),
    ),
    c.as("a1", (tx) =>
      requestLeave(tx, {
        leaveTypeId: annualType.id,
        startDate: "2026-11-16",
        endDate: "2026-11-27", // 영업일 10일
        unit: "day",
        reason: "동시 휴가 B",
      }),
    ),
  ]);
  assert.equal(leaveReqs.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(leaveReqs.filter((r) => r.status === "rejected").length, 1);
  const wonLeave = leaveReqs.find((r) => r.status === "fulfilled");
  assert.ok(wonLeave && wonLeave.status === "fulfilled");
  const leaveReqId = (wonLeave.value as { id: string }).id;

  // 실제 잠금 대기: 리더 승인 vs 직원 취소 경합 → 선행 1건만 성공
  const leaveRace = await blockedRace(
    (ready, gate) =>
      c.as("lead1", async (tx) => {
        await decideLeaveRequest(tx, {
          requestId: leaveReqId,
          decision: "approved",
          note: "승인 선행",
        });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        // 이미 승인된 뒤라도 취소 요청은 잠금 해제 후 재검사
        return cancelLeaveRequest(tx, leaveReqId);
      }),
  );
  assert.equal(leaveRace[0].status, "fulfilled");
  // 시작일이 미래이므로 승인 후 본인 취소가 정상 처리되어 cancelled로 수렴(잠금 직렬화 확인)
  assert.equal(leaveRace[1].status, "fulfilled");

  // operator_archive_check_owner는 attendance_leave_requests의 tenant_id만 조회 가능, reason 거부(42501)
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local role operator_archive_check_owner`);
    const found = await tx.execute<{ present: boolean }>(
      sql`select exists(select 1 from public.attendance_leave_requests where tenant_id = ${c.tenantId}::uuid) as present`,
    );
    assert.equal(found.rows[0].present, true);
  });
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select reason from public.attendance_leave_requests`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );

  console.log(
    "근태·휴가 2-1a/2-1b/2-1c 실제 PostgreSQL 18 동시 출근·정정·휴가 잔여 초과 경합·주52시간 팀 격리·타사/보관역할 격리 통과",
  );

  // 9) 2-1e 장소 사유 동시 처리·위치 동의 철회와 체크 경합·보관 역할 격리(실제 PostgreSQL)
  await c.as("hrAll", (tx) =>
    updateAttendanceSettings(tx, {
      weekStartDay: 1,
      defaultPlaceRule: "office",
      ipRestrictionEnabled: false,
      allowedCidrs: [],
      locationRestrictionEnabled: true,
      allowedLocations: [{ name: "본사", lat: 37.5012, lng: 127.0396, radiusMeters: 1000 }],
    }),
  );
  const coords = { lat: 37.5012, lng: 127.0396 };
  const day = (time: string) => new Date(`2026-10-21T${time}:00+09:00`);
  await c.as("a1", (tx) => clockIn(tx, { now: day("09:00"), reason: "현장 출근" }));
  const [pending] = await c.as("lead1", (tx) => listPendingPlaceChecks(tx));
  assert.ok(pending);
  const decisions = await blockedRace(
    (ready, gate) =>
      c.as("lead1", async (tx) => {
        await decidePlaceCheck(tx, { checkId: pending.id, decision: "approved" });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        return decidePlaceCheck(tx, { checkId: pending.id, decision: "rejected", note: "반려" });
      }),
  );
  assert.deepEqual(
    decisions.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  await c.as("a1", (tx) => setLocationConsent(tx, "agreed"));
  // 철회가 먼저 진행 중이면 뒤따르는 체크는 좌표를 받아도 쓰지 않는다
  const withdrawal = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        await setLocationConsent(tx, "withdrawn");
        ready();
        await gate;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        return clock(tx, "clock_out", { now: day("18:00"), coords });
      }),
  );
  assert.equal(withdrawal[0].status, "fulfilled");
  assert.ok(withdrawal[1].status === "fulfilled");
  assert.equal((withdrawal[1].value as { step?: string }).step, "reason");
  assert.deepEqual(await c.as("a1", (tx) => listMyLocationUsages(tx)), []);
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select reason from public.attendance_place_checks`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );
}
