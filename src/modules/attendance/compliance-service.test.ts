import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withContext } from "@/modules/auth";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { getAttendanceComplianceReport, getAttendanceHomeWidget } from "./compliance-service";
import {
  ensureDefaultLeaveTypes,
  listLeaveTypes,
  requestLeave,
  syncEmployeeAnnualLeave,
} from "./leave-service";
import { clockIn, clockOut, editAttendanceRecord } from "./service";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;

function kst(ymd: string, hhmm: string): Date {
  return new Date(`${ymd}T${hhmm}:00+09:00`);
}

beforeAll(async () => {
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  other = await setupAuthCompany(t.db);
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    (tx) =>
      startSubscription(tx, {
        module: "attendance",
        startDate: "2026-10-01",
        basis: "attendance-2-1d-test",
      }),
    { today: "2026-10-01" },
  );
});

afterAll(async () => {
  await t?.client.close();
});

describe("2-1d 5대 법정 기준 점검·홈 위젯 권한 격리(A1·A6)", () => {
  it("미구독 고객사는 점검 차단 및 홈 위젯 null을 반환한다", async () => {
    await expect(other.as("hrAll", (tx) => getAttendanceComplianceReport(tx))).rejects.toThrow(
      /구독/,
    );
    const widget = await other.as("a1", (tx) => getAttendanceHomeWidget(tx));
    expect(widget).toBeNull();
  });

  it("권한별 법정 기준 점검: 일반 구성원·관리자 차단, 리더/범위HR 상세, 경영진 요약 전용(items 빈 배열)", async () => {
    // a1: 주 52시간 초과 기록 생성(4일 × 13시간 = 52h) + 연차 미부여 상태
    for (const day of ["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29"]) {
      await c.as("hrAll", (tx) =>
        editAttendanceRecord(tx, {
          employeeId: c.people.a1,
          workDate: day,
          clockInAt: kst(day, "09:00"),
          clockOutAt: kst(day, "23:00"), // 14h - 1h 휴게 = 13h
          reason: "법정 점검 테스트",
        }),
      );
    }

    const now = kst(TODAY, "18:00");

    // 1) 일반 구성원·시스템관리자 차단
    expect((await c.as("a1", (tx) => getAttendanceComplianceReport(tx, { now }))).access).toBe(
      "none",
    );
    expect((await c.as("admin", (tx) => getAttendanceComplianceReport(tx, { now }))).access).toBe(
      "none",
    );

    // 2) 영업1팀 리더(lead1): 영업1팀 사원(a1, a2)만 items에 포함, 타팀(m1) 제외
    const leadReport = await c.as("lead1", (tx) => getAttendanceComplianceReport(tx, { now }));
    expect(leadReport.access).toBe("detail");
    if (leadReport.access !== "detail") throw new Error("expected detail");
    expect(
      leadReport.items.some((i) => i.employeeId === c.people.a1 && i.rule === "weekly_52h"),
    ).toBe(true);
    expect(
      leadReport.items.some((i) => i.employeeId === c.people.a1 && i.rule === "annual_leave_grant"),
    ).toBe(true);
    expect(leadReport.items.every((i) => i.employeeId !== c.people.m1)).toBe(true);

    // 3) 지정 범위 HR(hrSales): 영업본부 하위만 items에 포함, 마케팅팀(m1) 배제
    const hrSalesReport = await c.as("hrSales", (tx) => getAttendanceComplianceReport(tx, { now }));
    expect(hrSalesReport.access).toBe("detail");
    if (hrSalesReport.access !== "detail") throw new Error("expected detail");
    expect(hrSalesReport.companyWide).toBe(false);
    expect(hrSalesReport.items.some((i) => i.employeeId === c.people.a1)).toBe(true);
    expect(hrSalesReport.items.every((i) => i.employeeId !== c.people.m1)).toBe(true);

    // 4) 전사 HR(hrAll): 전사 상세 + 요약 모두 조회 가능
    const hrAllReport = await c.as("hrAll", (tx) => getAttendanceComplianceReport(tx, { now }));
    expect(hrAllReport.access).toBe("detail");
    if (hrAllReport.access !== "detail") throw new Error("expected detail");
    expect(hrAllReport.companyWide).toBe(true);
    expect(hrAllReport.items.some((i) => i.employeeId === c.people.m1)).toBe(true);

    // 5) 경영진(exec): 요약 전용, 개인 식별 목록 items는 항상 빈 배열
    const execReport = await c.as("exec", (tx) => getAttendanceComplianceReport(tx, { now }));
    expect(execReport.access).toBe("summary");
    if (execReport.access !== "summary") throw new Error("expected summary");
    expect(execReport.items).toEqual([]);
    expect(execReport.totalItems).toBe(0);
    expect(execReport.itemsTruncated).toBe(false);
    expect(execReport.companyWide).toBe(true);
    expect(execReport.ruleCounts.weekly_52h).toBeGreaterThanOrEqual(1);
    expect(execReport.orgSummary.length).toBeGreaterThanOrEqual(3);

    // 6) 잘못된 기간·기준일 입력 거부
    await expect(
      c.as("hrAll", (tx) => getAttendanceComplianceReport(tx, { now, days: 365 })),
    ).rejects.toThrow(/7~92일/);
    await expect(
      c.as("hrAll", (tx) => getAttendanceComplianceReport(tx, { now, asOfDate: "1800-01-01" })),
    ).rejects.toThrow(/1970-01-01/);
  });

  it("홈 위젯: 사원은 오늘 상태·주간 시간·잔여 연차, 리더는 승인 대기 건수, 시스템관리자는 null", async () => {
    await c.as("hrAll", (tx) => ensureDefaultLeaveTypes(tx));
    await c.as("hrAll", (tx) => syncEmployeeAnnualLeave(tx, c.people.a1, TODAY));
    const types = await c.as("a1", (tx) => listLeaveTypes(tx));
    const annual = types.find((x) => x.code === "ANNUAL");
    if (!annual) throw new Error("missing ANNUAL");

    await c.as("a1", (tx) => clockIn(tx, { now: kst(TODAY, "09:00") }));
    await c.as("a1", (tx) =>
      requestLeave(tx, {
        leaveTypeId: annual.id,
        startDate: "2026-11-02",
        endDate: "2026-11-02",
        unit: "day",
        reason: "홈 위젯 테스트 휴가",
      }),
    );

    const now = kst(TODAY, "14:00");
    const a1Widget = await c.as("a1", (tx) => getAttendanceHomeWidget(tx, now));
    expect(a1Widget).not.toBeNull();
    expect(a1Widget?.todayStatus).toBe("working");
    expect(a1Widget?.clock).toMatchObject({
      canClockIn: false,
      canClockOut: true,
      openWorkDate: TODAY,
    });
    expect(a1Widget?.weeklyLevel).toBe("critical");
    expect(a1Widget?.remainingLeaveTenths).toBe(140); // 15일 - 1일 대기

    const leadWidget = await c.as("lead1", (tx) => getAttendanceHomeWidget(tx, now));
    expect(leadWidget?.pendingLeaves).toBeGreaterThanOrEqual(1);
    expect(leadWidget?.clock).toMatchObject({ canClockIn: true, canClockOut: false });

    // 퇴근까지 기록하면 홈에서 다시 누를 수 없다.
    const end = kst(TODAY, "18:00");
    await c.as("a1", (tx) => clockOut(tx, { now: end }));
    const done = await c.as("a1", (tx) => getAttendanceHomeWidget(tx, end));
    expect(done?.todayStatus).toBe("done");
    expect(done?.clock).toMatchObject({ canClockIn: false, canClockOut: false });

    // 다음 날 24시간이 지나도록 퇴근이 없으면 새 출근은 되고 누락은 알린다.
    await c.as("lead1", (tx) => clockIn(tx, { now }));
    const later = new Date(now.getTime() + 25 * 60 * 60_000);
    const missed = await c.as("lead1", (tx) => getAttendanceHomeWidget(tx, later));
    expect(missed?.clock).toMatchObject({
      canClockIn: true,
      canClockOut: false,
      missedWorkDate: TODAY,
    });

    const adminWidget = await c.as("admin", (tx) => getAttendanceHomeWidget(tx, now));
    expect(adminWidget).toBeNull();
  });
});
