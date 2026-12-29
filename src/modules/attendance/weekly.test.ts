import { describe, expect, it } from "vitest";
import { weeklyLevel } from "./labels";
import { summarizeWeek, type WeeklyRecordInput, weekRange } from "./weekly";

const TZ = "Asia/Seoul";

function closed(workDate: string, worked: number, extra: Partial<WeeklyRecordInput> = {}) {
  const clockInAt = new Date(`${workDate}T00:00:00Z`);
  return {
    workDate,
    clockInAt,
    clockOutAt: new Date(clockInAt.getTime() + (worked + 60) * 60_000),
    manualBreakMinutes: 0,
    workedMinutes: worked,
    regularMinutes: Math.min(480, worked),
    overtimeMinutes: Math.max(0, worked - 480),
    nightMinutes: 0,
    holidayMinutes: 0,
    rule: null,
    ...extra,
  } satisfies WeeklyRecordInput;
}

describe("2-1b 주 52시간 순수 집계(A4)", () => {
  it("설정한 주 시작 요일 기준으로 휴일 포함 7일 주간 범위를 계산한다", () => {
    expect(weekRange("2026-10-30", 1)).toMatchObject({ start: "2026-10-26", end: "2026-11-01" });
    expect(weekRange("2026-10-26", 1)).toMatchObject({ start: "2026-10-26", end: "2026-11-01" });
    expect(weekRange("2026-11-01", 1)).toMatchObject({ start: "2026-10-26", end: "2026-11-01" });
    expect(weekRange("2026-10-30", 0)).toMatchObject({ start: "2026-10-25", end: "2026-10-31" });
    // 연말 넘김
    expect(weekRange("2027-01-01", 1)).toMatchObject({ start: "2026-12-28", end: "2027-01-03" });
    expect(weekRange("2026-10-30", 1).days).toHaveLength(7);
  });

  it("45/48/52시간 경계값을 정확히 판정한다", () => {
    expect(weeklyLevel(45 * 60 - 1)).toBe("ok");
    expect(weeklyLevel(45 * 60)).toBe("notice");
    expect(weeklyLevel(48 * 60 - 1)).toBe("notice");
    expect(weeklyLevel(48 * 60)).toBe("warning");
    expect(weeklyLevel(52 * 60 - 1)).toBe("warning");
    expect(weeklyLevel(52 * 60)).toBe("critical");
    expect(weeklyLevel(60 * 60)).toBe("critical");
  });

  it("근무 중 기록은 현재까지 법정 휴게를 빼고 실시간 포함하고, 24시간 넘은 미퇴근은 제외한다", () => {
    const now = new Date("2026-10-30T05:00:00Z"); // 14:00 KST
    const summary = summarizeWeek(
      [
        closed("2026-10-26", 600),
        closed("2026-10-27", 600),
        // 09:00 KST 출근, 5시간 경과 → 4시간 이상 30분 휴게 → 270분
        {
          ...closed("2026-10-30", 0),
          clockInAt: new Date("2026-10-30T00:00:00Z"),
          clockOutAt: null,
        },
        // 30시간 전 출근하고 퇴근 누락 → 집계 제외
        {
          ...closed("2026-10-28", 0),
          clockInAt: new Date("2026-10-28T23:00:00Z"),
          clockOutAt: null,
        },
      ],
      { now, timezone: TZ },
    );
    expect(summary.liveMinutes).toBe(270);
    expect(summary.workingNow).toBe(true);
    expect(summary.workedMinutes).toBe(1470);
    expect(summary.dailyOvertimeMinutes).toBe(240);
    expect(summary.staleOpenDays).toBe(1);
    expect(summary.recordedDays).toBe(4);
    expect(summary.level).toBe("ok");
  });

  it("휴일 근로를 포함한 주간 총 실근로로 40시간 초과분·52시간 잔여를 계산한다", () => {
    const now = new Date("2026-11-02T00:00:00Z");
    const summary = summarizeWeek(
      [
        closed("2026-10-26", 480),
        closed("2026-10-27", 480),
        closed("2026-10-28", 480),
        closed("2026-10-29", 480),
        closed("2026-10-30", 480),
        // 토요일 휴일 근로 10시간
        closed("2026-10-31", 600, { regularMinutes: 0, overtimeMinutes: 0, holidayMinutes: 600 }),
      ],
      { now, timezone: TZ },
    );
    expect(summary.workedMinutes).toBe(3000);
    expect(summary.holidayMinutes).toBe(600);
    expect(summary.dailyOvertimeMinutes).toBe(0);
    expect(summary.over40Minutes).toBe(600);
    expect(summary.remainingTo52Minutes).toBe(120);
    expect(summary.level).toBe("warning");
    expect(summary.workingNow).toBe(false);
  });
});
