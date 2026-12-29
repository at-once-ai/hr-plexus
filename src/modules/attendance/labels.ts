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

// 2-1c 휴가·연차 표시 보조(정수 0.1일 단위 tenths: 10 = 1일, 5 = 0.5일)
export type LeaveUnit = "day" | "half_am" | "half_pm";
export type LeaveRequestStatus = "pending" | "approved" | "rejected" | "cancelled";

export const LEAVE_UNIT_LABELS: Record<LeaveUnit, string> = {
  day: "일 단위",
  half_am: "오전 반차",
  half_pm: "오후 반차",
};

export const LEAVE_STATUS_LABELS: Record<LeaveRequestStatus, string> = {
  pending: "승인 대기",
  approved: "승인",
  rejected: "반려",
  cancelled: "취소",
};

export const LEAVE_STATUS_BADGE: Record<LeaveRequestStatus, string> = {
  pending: "badge info",
  approved: "badge success",
  rejected: "badge danger",
  cancelled: "badge",
};

export function formatLeaveDays(tenths: number): string {
  const sign = tenths < 0 ? "-" : "";
  const abs = Math.abs(Math.round(tenths));
  const whole = Math.floor(abs / 10);
  const frac = abs % 10;
  return frac === 0 ? `${sign}${whole}일` : `${sign}${whole}.${frac}일`;
}

// 2-1d 5대 법정 기준 규칙 기반 "검토 필요" 점검(A6, 비자문)
export type ComplianceRuleCode =
  | "weekly_52h"
  | "statutory_break"
  | "missing_clock_out"
  | "overtime_night_holiday"
  | "annual_leave_grant";

export type ComplianceSeverity = "critical" | "warning" | "info";

export const COMPLIANCE_RULE_LABELS: Record<ComplianceRuleCode, string> = {
  weekly_52h: "주 52시간 한도",
  statutory_break: "법정 휴게시간",
  missing_clock_out: "퇴근 미체크·기록 누락",
  overtime_night_holiday: "연장·야간·휴일 가산 근로",
  annual_leave_grant: "연차 자동 부여·소멸",
};

export const COMPLIANCE_SEVERITY_LABELS: Record<ComplianceSeverity, string> = {
  critical: "즉시 검토",
  warning: "검토 필요",
  info: "참고 확인",
};

export const COMPLIANCE_SEVERITY_BADGE: Record<ComplianceSeverity, string> = {
  critical: "badge danger",
  warning: "badge warning",
  info: "badge info",
};

// 2-1e 체크 장소 규칙(L2)과 장소·확인 상태 이름
export type PlaceRule = "office" | "remote" | "hybrid";
export type CheckPlace = "office" | "home" | "field";

export const PLACE_RULE_LABELS: Record<PlaceRule, string> = {
  office: "출근 전용",
  remote: "원격",
  hybrid: "혼합",
};

export const PLACE_RULE_HELP: Record<PlaceRule, string> = {
  office: "사업장에서만 체크합니다. 확인되지 않으면 사유를 적고 승인받습니다.",
  remote: "어디서나 체크합니다. 장소를 확인하지 않습니다.",
  hybrid: "체크할 때 사무실·재택·외근 중 고릅니다. 사무실만 확인합니다.",
};

export const CHECK_PLACE_LABELS: Record<CheckPlace, string> = {
  office: "사무실",
  home: "재택",
  field: "외근",
};

export const PLACE_CHECK_STATUS_LABELS = {
  pending: "확인 필요",
  approved: "사유 승인",
  rejected: "사유 반려",
} as const;

// 위치 동의 안내(L6). 문구를 바꾸면 버전도 올린다. 운영에서 켜기 전에 법무 확인을 받아야 하는 초안이다.
export const LOCATION_NOTICE_VERSION = "2026-12-29";
export const LOCATION_NOTICE = [
  "목적: 출근·퇴근 체크 때 등록된 사업장 반경 안인지 확인",
  "항목: 단추를 누른 순간의 현재 위치(한 번). 계속 추적하지 않습니다.",
  "보관: 위치 좌표는 저장하지 않습니다. 확인한 일시·결과와 확인된 사업장 이름을 6개월 보관한 뒤 지웁니다.",
  "열람: 확인 기록은 본인만 봅니다. 출퇴근 기록에 남는 확인된 사업장 이름은 담당 HR·리더·경영진도 볼 수 있습니다.",
  "선택: 동의하지 않아도 불이익이 없으며 사유를 적어 체크할 수 있습니다. 언제든지 잠시 멈추거나 철회할 수 있고, 철회하면 확인 기록을 지웁니다.",
] as const;
