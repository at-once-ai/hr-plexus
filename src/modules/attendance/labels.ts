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

// 2-1b 주 52시간 관리(A4): 45/48/52시간 단계 알림 기준(분)
export const WEEKLY_LIMITS = {
  standardMinutes: 40 * 60,
  noticeMinutes: 45 * 60,
  warningMinutes: 48 * 60,
  limitMinutes: 52 * 60,
} as const;

export type WeeklyLevel = "ok" | "notice" | "warning" | "critical";

export function weeklyLevel(workedMinutes: number): WeeklyLevel {
  if (workedMinutes >= WEEKLY_LIMITS.limitMinutes) return "critical";
  if (workedMinutes >= WEEKLY_LIMITS.warningMinutes) return "warning";
  if (workedMinutes >= WEEKLY_LIMITS.noticeMinutes) return "notice";
  return "ok";
}

export const WEEKLY_LEVEL_LABELS: Record<WeeklyLevel, string> = {
  ok: "정상",
  notice: "45시간 이상",
  warning: "48시간 이상",
  critical: "52시간 도달",
};

// 디자인 배지 클래스(globals.css .badge.info/.warning/.danger)
export const WEEKLY_LEVEL_BADGE: Record<WeeklyLevel, string> = {
  ok: "badge success",
  notice: "badge info",
  warning: "badge warning",
  critical: "badge danger",
};

export function formatDurationMinutes(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h === 0) return `${m}분`;
  if (m === 0) return `${h}시간`;
  return `${h}시간 ${m}분`;
}
