import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assignRole, withContext } from "@/modules/auth";
import { addPersonnelAction } from "@/modules/core-hr";
import { deliverEvents, unregisterSubscriber } from "@/modules/events";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { ATTENDANCE_SUBSCRIBER, registerAttendanceEventSubscriber } from "./events";
import {
  adjustAnnualLeave,
  cancelLeaveRequest,
  createLeaveType,
  decideLeaveRequest,
  ensureDefaultLeaveTypes,
  getEmployeeLeaveBalance,
  getMyLeaveOverview,
  listLeaveRequests,
  listLeaveTypes,
  requestLeave,
  syncAllAnnualLeave,
  syncEmployeeAnnualLeave,
  toggleLeaveType,
} from "./leave-service";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;

beforeAll(async () => {
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  other = await setupAuthCompany(t.db);
  registerAttendanceEventSubscriber();
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    (tx) =>
      startSubscription(tx, {
        module: "attendance",
        startDate: "2026-10-01",
        basis: "attendance-2-1c-test",
      }),
    { today: "2026-10-01" },
  );
});

afterAll(async () => {
  unregisterSubscriber(ATTENDANCE_SUBSCRIBER);
  await t?.client.close();
});

describe("2-1c 휴가·연차 자동 부여·신청·승인·Core HR 이벤트 연동(A1·A5)", () => {
  it("미구독 고객사는 휴가 조회·신청이 차단된다", async () => {
    await expect(other.as("a1", (tx) => getMyLeaveOverview(tx))).rejects.toThrow(/구독/);
  });

  it("전사 HR만 휴가 유형을 등록·중지할 수 있고, 연차 자동 부여는 멱등하게 동작한다", async () => {
    await expect(
      c.as("hrSales", (tx) => createLeaveType(tx, { code: "DENIED", name: "범위 HR 불가" })),
    ).rejects.toThrow(/전사 범위 HR/);

    await c.as("hrAll", (tx) => ensureDefaultLeaveTypes(tx));
    await c.as("hrAll", (tx) => ensureDefaultLeaveTypes(tx)); // 멱등
    const types = await c.as("a1", (tx) => listLeaveTypes(tx));
    expect(types.map((x) => x.code)).toEqual(
      expect.arrayContaining(["ANNUAL", "SICK", "FAMILY", "OFFICIAL"]),
    );

    const refresh = await c.as("hrAll", (tx) =>
      createLeaveType(tx, {
        code: "REFRESH",
        name: "리프레시",
        isAnnual: false,
        allowHalfDay: false,
        maxDaysPerRequest: 5,
      }),
    );
    await c.as("hrAll", (tx) => toggleLeaveType(tx, refresh.id, false));
    const activeOnly = await c.as("a1", (tx) => listLeaveTypes(tx, false));
    expect(activeOnly.some((x) => x.code === "REFRESH")).toBe(false);

    // 2024-01-01 입사자 a1 → 2026-10-30 기준 1년차(2025, 소멸)·2년차(2026, 유효 15일) 자동 부여
    const first = await c.as("hrSales", (tx) => syncEmployeeAnnualLeave(tx, c.people.a1, TODAY));
    expect(first.insertedCount).toBeGreaterThan(0);
    // 재실행 시 중복 부여 0건(멱등)
    const second = await c.as("hrSales", (tx) => syncEmployeeAnnualLeave(tx, c.people.a1, TODAY));
    expect(second.insertedCount).toBe(0);

    // 범위 밖 사원(m1)은 hrSales가 연차 동기화/조정 불가
    await expect(
      c.as("hrSales", (tx) => syncEmployeeAnnualLeave(tx, c.people.m1, TODAY)),
    ).rejects.toThrow(/권한/);

    const bal = await c.as("a1", (tx) => getEmployeeLeaveBalance(tx, c.people.a1, TODAY));
    expect(bal.activeGrantedTenths).toBe(150);
    expect(bal.remainingTenths).toBe(150);
    expect(bal.expiredTenths).toBeGreaterThan(0);

    // 전사 일괄 동기화
    const allRes = await c.as("hrAll", (tx) => syncAllAnnualLeave(tx, TODAY));
    expect(allRes.scannedEmployees).toBeGreaterThanOrEqual(10);
  });

  it("휴가 신청·반차(오전/오후 허용, 중복 차단)·잔여 초과 차단·자가 승인 차단·리더+경영진 겸직 타팀 승인 차단", async () => {
    const types = await c.as("a1", (tx) => listLeaveTypes(tx));
    const annual = types.find((x) => x.code === "ANNUAL");
    const family = types.find((x) => x.code === "FAMILY");
    if (!annual || !family) throw new Error("missing default types");

    // 반차 불가 유형에 반차 신청 시 차단
    await expect(
      c.as("a1", (tx) =>
        requestLeave(tx, {
          leaveTypeId: family.id,
          startDate: "2026-11-02",
          endDate: "2026-11-02",
          unit: "half_am",
          reason: "반차 불가 테스트",
        }),
      ),
    ).rejects.toThrow(/반차/);

    // 같은 날 오전반차 + 오후반차는 각각 허용, 동일 오전반차 중복은 차단
    const am = await c.as("a1", (tx) =>
      requestLeave(tx, {
        leaveTypeId: annual.id,
        startDate: "2026-11-02",
        endDate: "2026-11-02",
        unit: "half_am",
        reason: "병원 방문",
      }),
    );
    await c.as("a1", (tx) =>
      requestLeave(tx, {
        leaveTypeId: annual.id,
        startDate: "2026-11-02",
        endDate: "2026-11-02",
        unit: "half_pm",
        reason: "개인 용무",
      }),
    );
    await expect(
      c.as("a1", (tx) =>
        requestLeave(tx, {
          leaveTypeId: annual.id,
          startDate: "2026-11-02",
          endDate: "2026-11-02",
          unit: "half_am",
          reason: "오전 반차 중복",
        }),
      ),
    ).rejects.toThrow(/겹칩니다/);

    // 잔여 연차 초과(현재 14일 남음, 15일 신청) 차단
    await expect(
      c.as("a1", (tx) =>
        requestLeave(tx, {
          leaveTypeId: annual.id,
          startDate: "2026-11-09",
          endDate: "2026-11-27", // 영업일 15일
          unit: "day",
          reason: "장기 휴가 초과",
        }),
      ),
    ).rejects.toThrow(/부족/);

    // 자가 승인 차단
    await expect(
      c.as("a1", (tx) => decideLeaveRequest(tx, { requestId: am.id, decision: "approved" })),
    ).rejects.toThrow(/본인/);

    // 리더+경영진 겸직(lead2에게 executive 추가)도 타팀(a1, 영업1팀) 승인 차단
    await c.as("admin", (tx) => assignRole(tx, c.users.lead2, { role: "executive" }));
    await expect(
      c.as("lead2", (tx) => decideLeaveRequest(tx, { requestId: am.id, decision: "approved" })),
    ).rejects.toThrow(/권한/);

    // 영업1팀 리더(lead1) 승인 대기 목록에 노출 및 승인 성공
    const pending = await c.as("lead1", (tx) =>
      listLeaveRequests(tx, { scope: "pending_approvals" }),
    );
    expect(pending.some((r) => r.request.id === am.id)).toBe(true);
    const approvedReq = await c.as("lead1", (tx) =>
      decideLeaveRequest(tx, { requestId: am.id, decision: "approved", note: "승인합니다" }),
    );
    expect(approvedReq.status).toBe("approved");

    // 시작일(11-02 > TODAY 10-30) 전에는 본인이 승인 건도 취소 가능 → 잔여 복원
    const cancelled = await c.as("a1", (tx) => cancelLeaveRequest(tx, am.id));
    expect(cancelled.status).toBe("cancelled");

    // HR 수동 조정(+2.5일) 반영 확인
    await c.as("hrSales", (tx) =>
      adjustAnnualLeave(tx, {
        employeeId: c.people.a1,
        deltaTenths: 25,
        effectiveFrom: "2026-01-01",
        expiresOn: "2026-12-31",
        note: "우수사원 포상 휴가",
      }),
    );
    const afterBal = await c.as("a1", (tx) => getEmployeeLeaveBalance(tx, c.people.a1, TODAY));
    // 15.0 + 2.5 - 0.5(오후반차 pending) = 17.0일 = 170 tenths
    expect(afterBal.remainingTenths).toBe(170);
  });

  it("Core HR 이벤트 연동: 퇴사 효력 발생 시 예정·승인 휴가가 자동 취소된다", async () => {
    const types = await c.as("m2", (tx) => listLeaveTypes(tx));
    const annual = types.find((x) => x.code === "ANNUAL");
    if (!annual) throw new Error("missing ANNUAL");

    const req = await c.as("m2", (tx) =>
      requestLeave(tx, {
        leaveTypeId: annual.id,
        startDate: "2026-11-10",
        endDate: "2026-11-11",
        unit: "day",
        reason: "예정 휴가",
      }),
    );
    await c.as("hrAll", (tx) =>
      decideLeaveRequest(tx, { requestId: req.id, decision: "approved" }),
    );

    // 2026-10-30 퇴사 발령 확정 → 이벤트 전달 → 11-10~11-11 승인 휴가 자동 취소
    await c.run((tx) =>
      approved(
        tx,
        TODAY,
        (changeId) => addPersonnelAction(tx, changeId, c.people.m2, { status: "terminated" }),
        "personnel",
      ),
    );
    await deliverEvents(t.db, { tenantId: c.tenantId, now: new Date("2026-10-30T01:00:00Z") });

    const allReqs = await c.as("hrAll", (tx) => listLeaveRequests(tx, { scope: "all" }));
    const target = allReqs.find((r) => r.request.id === req.id);
    expect(target?.request.status).toBe("cancelled");
    expect(target?.request.decisionNote).toContain("퇴사");
  });
});
