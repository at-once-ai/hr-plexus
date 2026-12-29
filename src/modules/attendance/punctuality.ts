// 2-1e 시간 유형별 지각·조퇴와 선택적 근로시간제 정산 기간 총시간(PRD 5.3 L5). 표시만 하고 급여·징계에 쓰지 않는다.
import { and, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { dayOfWeekUtcDate, localDateTimeToUtc } from "./calc";
import type { WorkTypeKind } from "./labels";
import {
  attendanceLeaveRequests,
  attendanceRecords,
  attendanceWorkAssignments,
  attendanceWorkTypes,
} from "./schema";
import { addDays, weekRange } from "./weekly";

export type Punctuality = { lateMinutes: number; earlyMinutes: number };

function atMinute(workDate: string, minute: number, timezone: string): Date | null {
  const rest = minute % 1440;
  const hhmm = `${String(Math.floor(rest / 60)).padStart(2, "0")}:${String(rest % 60).padStart(2, "0")}`;
  return localDateTimeToUtc(addDays(workDate, Math.floor(minute / 1440)), hhmm, timezone);
}

export function punctualityOf(input: {
  workDate: string;
  clockInAt: Date | null;
  clockOutAt: Date | null;
  timezone: string;
  workType: { kind: WorkTypeKind; workDays: number[]; startMinute: number; endMinute: number };
  assignedStartMinute: number | null;
  leaveUnits: Array<"day" | "half_am" | "half_pm">;
}): Punctuality | null {
  const { workType, workDate, timezone, leaveUnits } = input;
  if (workType.kind === "flexible" || !input.clockInAt) return null;
  if (!workType.workDays.includes(dayOfWeekUtcDate(workDate))) return null;
  if (leaveUnits.includes("day")) return null;
  const start =
    workType.kind === "staggered"
      ? (input.assignedStartMinute ?? workType.startMinute)
      : workType.startMinute;
  const startAt = atMinute(workDate, start, timezone);
  const endAt = atMinute(workDate, start + workType.endMinute - workType.startMinute, timezone);
  if (!startAt || !endAt) return null;
  // 자정 앞뒤로 출근해 근무일이 하루 밀린 교대처럼, 기준 구간과 겹치지 않으면 판정하지 않는다.
  if (input.clockInAt >= endAt || (input.clockOutAt && input.clockOutAt <= startAt)) return null;
  const minutes = (ms: number) => Math.max(0, Math.floor(ms / 60_000));
  return {
    lateMinutes: leaveUnits.includes("half_am")
      ? 0
      : minutes(input.clockInAt.getTime() - startAt.getTime()),
    earlyMinutes:
      leaveUnits.includes("half_pm") || !input.clockOutAt
        ? 0
        : minutes(endAt.getTime() - input.clockOutAt.getTime()),
  };
}

type Row = Pick<
  typeof attendanceRecords.$inferSelect,
  "id" | "employeeId" | "workDate" | "workTypeId" | "clockInAt" | "clockOutAt"
>;

export async function loadPunctuality(tx: Tx, rows: Row[], timezone: string) {
  const result = new Map<string, Punctuality>();
  const typeIds = [...new Set(rows.flatMap((r) => (r.workTypeId ? [r.workTypeId] : [])))];
  if (typeIds.length === 0) return result;
  const employeeIds = [...new Set(rows.map((r) => r.employeeId))];
  const dates = rows.map((r) => r.workDate).sort();
  const [from, to] = [dates[0], dates[dates.length - 1]];
  const types = new Map(
    (
      await tx.select().from(attendanceWorkTypes).where(inArray(attendanceWorkTypes.id, typeIds))
    ).map((t) => [t.id, t]),
  );
  const group = <T extends { employeeId: string }>(items: T[]) => {
    const map = new Map<string, T[]>();
    for (const item of items) map.set(item.employeeId, [...(map.get(item.employeeId) ?? []), item]);
    return map;
  };
  const assignments = group(
    await tx
      .select()
      .from(attendanceWorkAssignments)
      .where(
        and(
          inArray(attendanceWorkAssignments.employeeId, employeeIds),
          lte(attendanceWorkAssignments.effectiveFrom, to),
          or(
            isNull(attendanceWorkAssignments.effectiveTo),
            gte(attendanceWorkAssignments.effectiveTo, from),
          ),
        ),
      ),
  );
  const leaves = group(
    await tx
      .select({
        employeeId: attendanceLeaveRequests.employeeId,
        startDate: attendanceLeaveRequests.startDate,
        endDate: attendanceLeaveRequests.endDate,
        unit: attendanceLeaveRequests.unit,
      })
      .from(attendanceLeaveRequests)
      .where(
        and(
          inArray(attendanceLeaveRequests.employeeId, employeeIds),
          eq(attendanceLeaveRequests.status, "approved"),
          lte(attendanceLeaveRequests.startDate, to),
          gte(attendanceLeaveRequests.endDate, from),
        ),
      ),
  );
  for (const row of rows) {
    const workType = row.workTypeId ? types.get(row.workTypeId) : undefined;
    if (!workType) continue;
    const assigned = (assignments.get(row.employeeId) ?? []).find(
      (a) =>
        a.workTypeId === row.workTypeId &&
        a.effectiveFrom <= row.workDate &&
        (!a.effectiveTo || a.effectiveTo >= row.workDate),
    );
    const value = punctualityOf({
      ...row,
      timezone,
      workType,
      assignedStartMinute: assigned?.startMinute ?? null,
      leaveUnits: (leaves.get(row.employeeId) ?? [])
        .filter((l) => l.startDate <= row.workDate && l.endDate >= row.workDate)
        .map((l) => l.unit),
    });
    if (value) result.set(row.id, value);
  }
  return result;
}

// 배정 시작일이 속한 주부터 정산 주 수만큼 끊은 기간 중 기준일이 들어 있는 구간
export function settlementWindow(
  effectiveFrom: string,
  weeks: number,
  date: string,
  weekStartDay: number,
) {
  const first = weekRange(effectiveFrom, weekStartDay).start;
  const days = Math.floor((Date.parse(date) - Date.parse(first)) / 86_400_000);
  const start = addDays(first, Math.floor(days / (weeks * 7)) * weeks * 7);
  return { start, end: addDays(start, weeks * 7 - 1) };
}

export async function settlementSummary(
  tx: Tx,
  assigned: {
    assignment: typeof attendanceWorkAssignments.$inferSelect;
    workType: typeof attendanceWorkTypes.$inferSelect;
  },
  date: string,
  weekStartDay: number,
) {
  if (assigned.workType.kind !== "flexible") return null;
  const weeks = assigned.workType.settlementWeeks ?? 4;
  const { effectiveFrom, employeeId } = assigned.assignment;
  const window = settlementWindow(effectiveFrom, weeks, date, weekStartDay);
  const [row] = await tx
    .select({ total: sql<number>`coalesce(sum(${attendanceRecords.workedMinutes}), 0)::int` })
    .from(attendanceRecords)
    .where(
      and(
        eq(attendanceRecords.employeeId, employeeId),
        eq(attendanceRecords.workTypeId, assigned.workType.id),
        gte(attendanceRecords.workDate, window.start),
        lte(attendanceRecords.workDate, window.end),
      ),
    );
  return { ...window, weeks, workedMinutes: Number(row.total) };
}
