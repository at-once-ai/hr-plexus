export type WorkTypeKind = "fixed" | "staggered" | "flexible" | "shift";

export const WORK_TYPE_KIND_LABELS: Record<WorkTypeKind, string> = {
  fixed: "고정근무",
  staggered: "시차출퇴근",
  flexible: "선택적 근로시간제",
  shift: "교대근무",
};

export const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"] as const;

export function formatMinuteOfDay(minute: number): string {
  const nextDay = minute >= 1440;
  const norm = ((minute % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  const hhmm = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  return nextDay ? `익일 ${hhmm}` : hhmm;
}

export function formatDurationMinutes(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h === 0) return `${m}분`;
  if (m === 0) return `${h}시간`;
  return `${h}시간 ${m}분`;
}
