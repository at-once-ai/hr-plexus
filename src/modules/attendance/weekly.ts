// 2-1b 주 52시간 관리(PRD 5.3, v1.30.91 A4): 주간 분 단위 집계·실시간(근무 중) 포함·45/48/52시간 단계 판정.
// 근로기준법 제2조 제1항 제7호(1주 = 휴일 포함 7일)·제50조(주 40시간)·제53조(연장 주 12시간)에 따라
// 주간 총 실근로(휴일 근로 포함)가 52시간에 이르는지 규칙 기반으로만 계산한다(법률 판단 아님).
import { calculateWorkBreakdown, type WorkTypeRule } from "./calc";
import { WEEKLY_LIMITS, type WeeklyLevel, weeklyLevel } from "./labels";

const DAY_MS = 24 * 60 * 60_000;

export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// 기준일이 속한 주(설정 주 시작 요일 0=일~6=토)의 시작일·종료일(포함)과 7일 목록
export function weekRange(refDate: string, weekStartDay: number) {
  const [y, m, d] = refDate.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const startDay =
    Number.isInteger(weekStartDay) && weekStartDay >= 0 && weekStartDay <= 6 ? weekStartDay : 1;
  const offset = (dow - startDay + 7) % 7;
  const start = addDays(refDate, -offset);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return { start, end: days[6], days };
}

export type WeeklyRecordInput = {
  workDate: string;
  clockInAt: Date | null;
  clockOutAt: Date | null;
  manualBreakMinutes: number;
  workedMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  nightMinutes: number;
  holidayMinutes: number;
  rule: WorkTypeRule | null;
};

export type WeeklySummary = {
  workedMinutes: number;
  regularMinutes: number;
  dailyOvertimeMinutes: number;
  nightMinutes: number;
  holidayMinutes: number;
  // 주 40시간 초과분(연장 한도 12시간 산정 대상)
  over40Minutes: number;
  // 52시간까지 남은 분(0이면 도달·초과)
  remainingTo52Minutes: number;
  // 근무 중(미퇴근) 기록의 현재까지 실근로(법정 휴게 차감)
  liveMinutes: number;
  workingNow: boolean;
  recordedDays: number;
  // 24시간이 지나도록 퇴근하지 않은 기록(정정 필요, 집계 제외)
  staleOpenDays: number;
  level: WeeklyLevel;
};

export function summarizeWeek(
  records: WeeklyRecordInput[],
  opts: { now: Date; timezone: string },
): WeeklySummary {
  let worked = 0;
  let regular = 0;
  let overtime = 0;
  let night = 0;
  let holiday = 0;
  let live = 0;
  let workingNow = false;
  let recordedDays = 0;
  let staleOpenDays = 0;
  const nowMs = opts.now.getTime();

  for (const r of records) {
    if (!r.clockInAt) continue;
    recordedDays++;
    if (r.clockOutAt) {
      worked += r.workedMinutes;
      regular += r.regularMinutes;
      overtime += r.overtimeMinutes;
      night += r.nightMinutes;
      holiday += r.holidayMinutes;
      continue;
    }
    const elapsed = nowMs - r.clockInAt.getTime();
    if (elapsed <= 0) continue;
    if (elapsed > DAY_MS) {
      staleOpenDays++;
      continue;
    }
    const b = calculateWorkBreakdown({
      clockInAt: r.clockInAt,
      clockOutAt: opts.now,
      workDate: r.workDate,
      timezone: opts.timezone,
      rule: r.rule,
      manualBreakMinutes: r.manualBreakMinutes,
    });
    workingNow = true;
    live += b.workedMinutes;
    worked += b.workedMinutes;
    regular += b.regularMinutes;
    overtime += b.overtimeMinutes;
    night += b.nightMinutes;
    holiday += b.holidayMinutes;
  }

  return {
    workedMinutes: worked,
    regularMinutes: regular,
    dailyOvertimeMinutes: overtime,
    nightMinutes: night,
    holidayMinutes: holiday,
    over40Minutes: Math.max(0, worked - WEEKLY_LIMITS.standardMinutes),
    remainingTo52Minutes: Math.max(0, WEEKLY_LIMITS.limitMinutes - worked),
    liveMinutes: live,
    workingNow,
    recordedDays,
    staleOpenDays,
    level: weeklyLevel(worked),
  };
}
