// 2-1c 근로기준법 제60조 연차 자동 부여·소멸·차감 일수 순수 계산(PRD 5.3, v1.30.91 A5).
// 정수 0.1일 단위(tenths: 1일 = 10, 0.5일 = 5)로 계산해 부동소수점 오차를 없앤다.
// 규칙 기반 자동 계산이며 법률 판단은 하지 않는다.
import { dayOfWeekUtcDate } from "./calc";
import type { LeaveUnit } from "./labels";
import { addDays } from "./weekly";

export type LeaveGrantPlan = {
  grantKey: string;
  grantKind: "monthly_accrual" | "annual_grant";
  grantedTenths: number;
  effectiveFrom: string;
  expiresOn: string;
  basis: "hire_date" | "fiscal_year";
  note: string;
};

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

export function addMonthsClamped(ymd: string, months: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const totalMonths = y * 12 + (m - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const clampedDay = Math.min(d, daysInMonth(targetYear, targetMonth));
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

export function diffDaysUtc(startYmd: string, endYmd: string): number {
  const s = Date.parse(`${startYmd}T00:00:00Z`);
  const e = Date.parse(`${endYmd}T00:00:00Z`);
  return Math.round((e - s) / 86_400_000);
}

// 근로기준법 제60조 제1·2·4·7항 기준 연차 자동 부여 계획 산출
export function computeStatutoryLeaveGrants(input: {
  hireDate: string;
  asOfDate: string;
  basis: "hire_date" | "fiscal_year";
}): LeaveGrantPlan[] {
  const { hireDate, asOfDate, basis } = input;
  if (hireDate > asOfDate) return [];

  const plans: LeaveGrantPlan[] = [];
  const firstAnniversary = addMonthsClamped(hireDate, 12);
  const firstYearExpires = addDays(firstAnniversary, -1);

  // 1) 1년 미만 월차(제60조 제2항): 입사 후 매 1개월 개근 시 1일, 최대 11일, 입사 1주년 전날 소멸
  for (let m = 1; m <= 11; m++) {
    const eff = addMonthsClamped(hireDate, m);
    if (eff > asOfDate) break;
    plans.push({
      grantKey: `monthly:${m}`,
      grantKind: "monthly_accrual",
      grantedTenths: 10,
      effectiveFrom: eff,
      expiresOn: firstYearExpires,
      basis,
      note: `1년 미만 ${m}개월 개근 월차 (근로기준법 제60조 제2항)`,
    });
  }

  // 2) 1년 이상 정규 연차(제60조 제1항·제4항): 기본 15일 + 2년마다 1일 가산, 최대 25일
  if (basis === "hire_date") {
    for (let year = 1; year <= 50; year++) {
      const eff = addMonthsClamped(hireDate, year * 12);
      if (eff > asOfDate) break;
      const nextAnniv = addMonthsClamped(hireDate, (year + 1) * 12);
      const days = Math.min(25, 15 + Math.floor((year - 1) / 2));
      plans.push({
        grantKey: `annual:${year}`,
        grantKind: "annual_grant",
        grantedTenths: days * 10,
        effectiveFrom: eff,
        expiresOn: addDays(nextAnniv, -1),
        basis: "hire_date",
        note: `입사 ${year}년차 연차 ${days}일 (입사일 기준)`,
      });
    }
    return plans;
  }

  // 회계연도 기준(매년 1월 1일 부여, 12월 31일 소멸)
  const hireYear = Number(hireDate.slice(0, 4));
  const asOfYear = Number(asOfDate.slice(0, 4));
  const hiredOnJan1 = hireDate.endsWith("-01-01");
  for (let y = hireYear + 1; y <= asOfYear; y++) {
    const eff = `${String(y).padStart(4, "0")}-01-01`;
    if (eff > asOfDate) break;
    const expiresOn = `${String(y).padStart(4, "0")}-12-31`;
    if (y === hireYear + 1 && !hiredOnJan1) {
      // 입사 다음 해 1월 1일: 전년도 재직 일수 비례 부여(0.5일 올림, 최소 0.5일~최대 15일)
      const workedDays = diffDaysUtc(hireDate, `${String(hireYear).padStart(4, "0")}-12-31`) + 1;
      const totalDays = isLeapYear(hireYear) ? 366 : 365;
      const halfSteps = Math.ceil(((15 * workedDays) / totalDays) * 2);
      const grantedTenths = Math.max(5, Math.min(150, halfSteps * 5));
      plans.push({
        grantKey: `fiscal:${y}`,
        grantKind: "annual_grant",
        grantedTenths,
        effectiveFrom: eff,
        expiresOn,
        basis: "fiscal_year",
        note: `${y}년 회계연도 비례 연차 (${grantedTenths / 10}일)`,
      });
    } else {
      const serviceYears = hiredOnJan1 ? y - hireYear : y - hireYear - 1;
      const days = Math.min(25, 15 + Math.floor((serviceYears - 1) / 2));
      plans.push({
        grantKey: `fiscal:${y}`,
        grantKind: "annual_grant",
        grantedTenths: days * 10,
        effectiveFrom: eff,
        expiresOn,
        basis: "fiscal_year",
        note: `${y}년 회계연도 연차 ${days}일`,
      });
    }
  }
  return plans;
}

// 휴가 신청 기간의 실제 차감 일수(tenths) 계산: 반차는 소정근로일일 때 5(0.5일), 일 단위는 소정근로일 수 × 10
export function calculateLeaveDaysTenths(input: {
  startDate: string;
  endDate: string;
  unit: LeaveUnit;
  workDays: number[];
}): number {
  const { startDate, endDate, unit, workDays } = input;
  if (endDate < startDate) return 0;
  const activeDays = workDays.length > 0 ? workDays : [1, 2, 3, 4, 5];
  if (unit === "half_am" || unit === "half_pm") {
    if (startDate !== endDate) return 0;
    return activeDays.includes(dayOfWeekUtcDate(startDate)) ? 5 : 0;
  }
  const span = diffDaysUtc(startDate, endDate);
  if (span < 0 || span > 365) return 0;
  let count = 0;
  for (let i = 0; i <= span; i++) {
    const d = addDays(startDate, i);
    if (activeDays.includes(dayOfWeekUtcDate(d))) count++;
  }
  return count * 10;
}

export type LeaveBalanceSummary = {
  asOfDate: string;
  activeGrantedTenths: number;
  usedTenths: number;
  pendingTenths: number;
  remainingTenths: number;
  expiredTenths: number;
  nextExpiryDate: string | null;
};

// 기준일(asOfDate) 기준 유효 연차·사용·승인 대기·잔여·소멸 집계
export function summarizeLeaveBalance(input: {
  asOfDate: string;
  grants: Array<{ grantedTenths: number; effectiveFrom: string; expiresOn: string }>;
  annualRequests: Array<{
    startDate: string;
    daysTenths: number;
    status: "pending" | "approved" | "rejected" | "cancelled";
  }>;
}): LeaveBalanceSummary {
  const { asOfDate, grants, annualRequests } = input;
  let activeGranted = 0;
  let expired = 0;
  let earliestActiveFrom: string | null = null;
  let latestActiveExpiresOn: string | null = null;
  let nextExpiry: string | null = null;

  for (const g of grants) {
    if (g.effectiveFrom > asOfDate) continue;
    if (g.expiresOn < asOfDate) {
      if (g.grantedTenths > 0) expired += g.grantedTenths;
      continue;
    }
    activeGranted += g.grantedTenths;
    if (!earliestActiveFrom || g.effectiveFrom < earliestActiveFrom) {
      earliestActiveFrom = g.effectiveFrom;
    }
    if (!latestActiveExpiresOn || g.expiresOn > latestActiveExpiresOn) {
      latestActiveExpiresOn = g.expiresOn;
    }
    if (g.grantedTenths > 0 && (!nextExpiry || g.expiresOn < nextExpiry)) {
      nextExpiry = g.expiresOn;
    }
  }

  let used = 0;
  let pending = 0;
  if (earliestActiveFrom && latestActiveExpiresOn) {
    for (const r of annualRequests) {
      if (r.status !== "approved" && r.status !== "pending") continue;
      if (r.startDate < earliestActiveFrom || r.startDate > latestActiveExpiresOn) continue;
      if (r.status === "approved") used += r.daysTenths;
      else pending += r.daysTenths;
    }
  }

  return {
    asOfDate,
    activeGrantedTenths: Math.max(0, activeGranted),
    usedTenths: used,
    pendingTenths: pending,
    remainingTenths: Math.max(0, activeGranted - used - pending),
    expiredTenths: expired,
    nextExpiryDate: nextExpiry,
  };
}
