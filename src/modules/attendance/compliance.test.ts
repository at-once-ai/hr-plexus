import { describe, expect, it } from "vitest";
import { evaluateEmployeeCompliance } from "./compliance";

describe("2-1d 5대 법정 기준 규칙 기반 점검 순수 로직(A6)", () => {
  it("주 52시간 초과·법정 휴게 미달·퇴근 누락·가산 근로·연차 미부여 5대 항목을 정확히 검출한다", () => {
    const findings = evaluateEmployeeCompliance({
      asOfDate: "2026-10-30",
      now: new Date("2026-10-30T10:00:00Z"),
      weekStartDay: 1,
      annualLeaveBasis: "hire_date",
      hireDate: "2024-01-01",
      records: [
        // 4일간 매일 13시간(780분) → 주 52시간(3120분) 도달, 10-26은 9시간 체류에 휴게 30분(법정 60분 미달)
        {
          workDate: "2026-10-26",
          clockInAt: new Date("2026-10-26T00:00:00Z"),
          clockOutAt: new Date("2026-10-26T09:00:00Z"),
          appliedBreakMinutes: 30,
          workedMinutes: 780,
          overtimeMinutes: 300,
          nightMinutes: 60,
          holidayMinutes: 0,
          workTypeKind: "fixed",
        },
        {
          workDate: "2026-10-27",
          clockInAt: new Date("2026-10-27T00:00:00Z"),
          clockOutAt: new Date("2026-10-27T14:00:00Z"),
          appliedBreakMinutes: 60,
          workedMinutes: 780,
          overtimeMinutes: 300,
          nightMinutes: 0,
          holidayMinutes: 0,
          workTypeKind: "fixed",
        },
        {
          workDate: "2026-10-28",
          clockInAt: new Date("2026-10-28T00:00:00Z"),
          clockOutAt: new Date("2026-10-28T14:00:00Z"),
          appliedBreakMinutes: 60,
          workedMinutes: 780,
          overtimeMinutes: 300,
          nightMinutes: 0,
          holidayMinutes: 0,
          workTypeKind: "fixed",
        },
        {
          workDate: "2026-10-29",
          clockInAt: new Date("2026-10-29T00:00:00Z"),
          clockOutAt: new Date("2026-10-29T14:00:00Z"),
          appliedBreakMinutes: 60,
          workedMinutes: 780,
          overtimeMinutes: 300,
          nightMinutes: 0,
          holidayMinutes: 0,
          workTypeKind: "fixed",
        },
        // 24시간 초과 미퇴근 기록
        {
          workDate: "2026-10-25",
          clockInAt: new Date("2026-10-25T00:00:00Z"),
          clockOutAt: null,
          appliedBreakMinutes: 0,
          workedMinutes: 0,
          overtimeMinutes: 0,
          nightMinutes: 0,
          holidayMinutes: 0,
          workTypeKind: "fixed",
        },
      ],
      grants: [], // 연차 미부여 상태
      annualRequests: [],
    });

    const rules = new Set(findings.map((f) => f.rule));
    expect(rules).toEqual(
      new Set([
        "weekly_52h",
        "statutory_break",
        "missing_clock_out",
        "overtime_night_holiday",
        "annual_leave_grant",
      ]),
    );
    expect(findings.find((f) => f.rule === "weekly_52h")?.severity).toBe("critical");
    expect(findings.find((f) => f.rule === "statutory_break")?.severity).toBe("warning");
    expect(findings.find((f) => f.rule === "missing_clock_out")?.severity).toBe("warning");
    expect(findings.find((f) => f.rule === "overtime_night_holiday")?.severity).toBe("info");
    expect(findings.find((f) => f.rule === "annual_leave_grant")?.severity).toBe("warning");
  });

  it("법정 기준을 충족하고 연차가 동기화된 정상 기록에서는 검토 필요 항목이 0건이다", () => {
    const findings = evaluateEmployeeCompliance({
      asOfDate: "2026-06-15",
      now: new Date("2026-06-15T10:00:00Z"),
      weekStartDay: 1,
      annualLeaveBasis: "hire_date",
      hireDate: "2026-06-01", // 입사 14일차 → 부여 대상 0건
      records: [
        {
          workDate: "2026-06-15",
          clockInAt: new Date("2026-06-15T00:00:00Z"),
          clockOutAt: new Date("2026-06-15T09:00:00Z"),
          appliedBreakMinutes: 60,
          workedMinutes: 480,
          overtimeMinutes: 0,
          nightMinutes: 0,
          holidayMinutes: 0,
          workTypeKind: "fixed",
        },
      ],
      grants: [],
      annualRequests: [],
    });
    expect(findings).toHaveLength(0);
  });

  it("48~52시간 미만 warning(선택적 근로시간제 안내), 4시간 30분 휴게 경계, 24시간 이내 미퇴근 미검출, 30일 내 소멸 예정(미부여 동시 포함)을 검증한다", () => {
    const findings = evaluateEmployeeCompliance({
      asOfDate: "2026-12-10",
      now: new Date("2026-12-10T06:00:00Z"),
      weekStartDay: 1,
      annualLeaveBasis: "fiscal_year",
      hireDate: "2025-01-01",
      records: [
        // 5일간 총 49시간(2940분) → 48h~52h 미만 warning + 선택적 근로시간제 안내
        ...["2026-12-07", "2026-12-08", "2026-12-09"].map((d) => ({
          workDate: d,
          clockInAt: new Date(`${d}T00:00:00Z`),
          clockOutAt: new Date(`${d}T11:00:00Z`),
          appliedBreakMinutes: 60,
          workedMinutes: 600,
          overtimeMinutes: 120,
          nightMinutes: 0,
          holidayMinutes: 0,
          workTypeKind: "flexible",
        })),
        // 12-10: 5시간 체류에 휴게 20분(4h 이상 30분 미달) + 19시간(1140분) 추가해 합 49h
        {
          workDate: "2026-12-10",
          clockInAt: new Date("2026-12-10T00:00:00Z"),
          clockOutAt: new Date("2026-12-10T05:00:00Z"),
          appliedBreakMinutes: 20,
          workedMinutes: 1140,
          overtimeMinutes: 0,
          nightMinutes: 0,
          holidayMinutes: 0,
          workTypeKind: "flexible",
        },
        // 24시간 이내 미퇴근(근무 중): missing_clock_out으로 검출되지 않아야 함
        {
          workDate: "2026-12-10",
          clockInAt: new Date("2026-12-10T02:00:00Z"),
          clockOutAt: null,
          appliedBreakMinutes: 0,
          workedMinutes: 0,
          overtimeMinutes: 0,
          nightMinutes: 0,
          holidayMinutes: 0,
          workTypeKind: "flexible",
        },
      ],
      // 2026-12-31 소멸 예정 유효 연차 5일 존재(월차 미부여와 독립적으로 동시 검출)
      grants: [
        {
          grantKey: "fiscal:2026",
          grantedTenths: 50,
          effectiveFrom: "2026-01-01",
          expiresOn: "2026-12-31",
        },
      ],
      annualRequests: [],
    });

    const weekly = findings.find((f) => f.rule === "weekly_52h");
    expect(weekly?.severity).toBe("warning");
    expect(weekly?.detail).toContain("선택적 근로시간제");
    expect(findings.some((f) => f.rule === "statutory_break")).toBe(true);
    expect(findings.some((f) => f.rule === "missing_clock_out")).toBe(false);
    const leaveFindings = findings.filter((f) => f.rule === "annual_leave_grant");
    expect(leaveFindings.some((f) => f.severity === "warning")).toBe(true);
    expect(
      leaveFindings.some((f) => f.severity === "info" && f.summary.includes("소멸 예정")),
    ).toBe(true);
  });
});
