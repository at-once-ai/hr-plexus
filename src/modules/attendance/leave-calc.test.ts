import { describe, expect, it } from "vitest";
import {
  addMonthsClamped,
  calculateLeaveDaysTenths,
  computeStatutoryLeaveGrants,
  summarizeLeaveBalance,
} from "./leave-calc";

describe("2-1c 근로기준법 제60조 연차 자동 부여·소멸·차감 순수 로직(A5)", () => {
  it("월 가산 시 말일 보정(1/31 + 1개월 = 2/28·윤년 2/29)이 정확하다", () => {
    expect(addMonthsClamped("2025-01-31", 1)).toBe("2025-02-28");
    expect(addMonthsClamped("2024-01-31", 1)).toBe("2024-02-29");
    expect(addMonthsClamped("2024-02-29", 12)).toBe("2025-02-28");
  });

  it("입사일 기준: 1년 미만 월차 최대 11일, 1년 15일, 3년 16일, 21년 이상 25일 상한을 정확히 계산한다", () => {
    // 5개월 재직자 → 월차 5일, 모두 입사 1주년 전날(2027-02-28) 소멸
    const underOne = computeStatutoryLeaveGrants({
      hireDate: "2026-03-01",
      asOfDate: "2026-08-15",
      basis: "hire_date",
    });
    expect(underOne).toHaveLength(5);
    expect(underOne.every((g) => g.grantKind === "monthly_accrual" && g.grantedTenths === 10)).toBe(
      true,
    );
    expect(underOne[0]?.expiresOn).toBe("2027-02-28");

    // 25년 장기 재직자 → 월차 11 + 연차 25건, 1년차 15일, 3년차 16일, 21년차 25일, 25년차 25일(상한)
    const veteran = computeStatutoryLeaveGrants({
      hireDate: "2001-01-01",
      asOfDate: "2026-06-01",
      basis: "hire_date",
    });
    const byKey = new Map(veteran.map((g) => [g.grantKey, g]));
    expect(byKey.get("annual:1")?.grantedTenths).toBe(150);
    expect(byKey.get("annual:2")?.grantedTenths).toBe(150);
    expect(byKey.get("annual:3")?.grantedTenths).toBe(160);
    expect(byKey.get("annual:21")?.grantedTenths).toBe(250);
    expect(byKey.get("annual:25")?.grantedTenths).toBe(250);
  });

  it("회계연도 기준: 입사 다음 해 1월 1일 비례 부여(0.5일 올림) 후 매년 1월 1일 정규 부여·12월 31일 소멸", () => {
    // 2025-07-01 입사(184/365일 → 15 * 184 / 365 = 7.56 → 0.5일 올림 = 8.0일 = 80 tenths)
    const fiscal = computeStatutoryLeaveGrants({
      hireDate: "2025-07-01",
      asOfDate: "2028-02-01",
      basis: "fiscal_year",
    });
    const byKey = new Map(fiscal.map((g) => [g.grantKey, g]));
    expect(byKey.get("fiscal:2026")).toMatchObject({
      grantedTenths: 80,
      effectiveFrom: "2026-01-01",
      expiresOn: "2026-12-31",
    });
    expect(byKey.get("fiscal:2027")).toMatchObject({
      grantedTenths: 150,
      effectiveFrom: "2027-01-01",
      expiresOn: "2027-12-31",
    });
    expect(byKey.get("fiscal:2028")?.grantedTenths).toBe(150);
  });

  it("소정근로일 기준 휴가 차감 일수와 소멸/승인/대기 잔여 연차를 정확히 계산한다", () => {
    // 2026-10-30(금)~2026-11-02(월): 주말(토·일) 제외 2일 = 20 tenths
    expect(
      calculateLeaveDaysTenths({
        startDate: "2026-10-30",
        endDate: "2026-11-02",
        unit: "day",
        workDays: [1, 2, 3, 4, 5],
      }),
    ).toBe(20);
    // 반차는 동일 날짜 + 소정근로일일 때만 5 tenths, 주말(2026-10-31 토)은 0
    expect(
      calculateLeaveDaysTenths({
        startDate: "2026-10-30",
        endDate: "2026-10-30",
        unit: "half_am",
        workDays: [1, 2, 3, 4, 5],
      }),
    ).toBe(5);
    expect(
      calculateLeaveDaysTenths({
        startDate: "2026-10-31",
        endDate: "2026-10-31",
        unit: "half_am",
        workDays: [1, 2, 3, 4, 5],
      }),
    ).toBe(0);

    // 유효 부여가 0건이면 과거 사용/대기 이력이 합산되지 않는다
    const emptyBal = summarizeLeaveBalance({
      asOfDate: "2026-10-30",
      grants: [{ grantedTenths: 110, effectiveFrom: "2025-01-01", expiresOn: "2025-12-31" }],
      annualRequests: [{ startDate: "2025-06-01", daysTenths: 50, status: "approved" }],
    });
    expect(emptyBal).toMatchObject({
      activeGrantedTenths: 0,
      usedTenths: 0,
      pendingTenths: 0,
      remainingTenths: 0,
      expiredTenths: 110,
    });

    const bal = summarizeLeaveBalance({
      asOfDate: "2026-10-30",
      grants: [
        { grantedTenths: 110, effectiveFrom: "2025-01-01", expiresOn: "2025-12-31" }, // 소멸
        { grantedTenths: 150, effectiveFrom: "2026-01-01", expiresOn: "2026-12-31" }, // 유효
      ],
      annualRequests: [
        { startDate: "2025-06-01", daysTenths: 50, status: "approved" }, // 이전 구간(제외)
        { startDate: "2026-05-01", daysTenths: 30, status: "approved" }, // 사용 3일
        { startDate: "2026-11-02", daysTenths: 15, status: "pending" }, // 대기 1.5일
        { startDate: "2026-08-01", daysTenths: 20, status: "rejected" }, // 반려(무시)
      ],
    });
    expect(bal).toEqual({
      asOfDate: "2026-10-30",
      activeGrantedTenths: 150,
      usedTenths: 30,
      pendingTenths: 15,
      remainingTenths: 105,
      expiredTenths: 110,
      nextExpiryDate: "2026-12-31",
    });
  });
});
