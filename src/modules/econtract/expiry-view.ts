import type { Area } from "./content";

export const EXPIRY_DAYS_WINDOW = 60;
export const EXPIRY_NOTE_MAX = 500;
// 기간제법 제4조 안내 문구(E7). 앱은 법 위반 여부를 자동 판정하지 않는다.
export const FIXED_TERM_NOTICE =
  "2년을 넘겨 쓰면 기간의 정함이 없는 근로자로 볼 수 있으니 확인하세요.";

export type ExpiryActionKind = "renewed" | "ended" | "snoozed";
export const EXPIRY_ACTION_NAMES: Record<ExpiryActionKind, string> = {
  renewed: "갱신 초안 생성",
  ended: "종료",
  snoozed: "나중에 다시 알림",
};

export type ExpiringContract = {
  id: string;
  area: Area;
  employeeName: string;
  empNo: string | null;
  template: string;
  expiresOn: string;
  daysLeft: number;
  snoozedCount: number;
  lastRemindOn: string | null;
  partiesOk: boolean;
};

export type ExpiringCounts = {
  hrCount: number;
  businessCount: number;
  hrUrgent: number;
  businessUrgent: number;
};

export type ExpiryHistoryRow = {
  id: string;
  action: ExpiryActionKind;
  remindOn: string | null;
  renewedDocumentId: string | null;
  note: string | null;
  actorEmail: string | null;
  actedAt: Date;
};

export const isFixedTermTemplate = (template: string) => template.startsWith("fixed-term");

// E3: 60일 전부터 표시, 30일 전과 7일 전에 더 강하게 표시, 지난 계약은 처리할 때까지 유지.
export function expiryUrgency(daysLeft: number): {
  level: "overdue" | "urgent" | "warning" | "upcoming";
  label: string;
  tone: "danger" | "warning" | "";
} {
  if (daysLeft < 0)
    return { level: "overdue", label: `만료 지남 (${Math.abs(daysLeft)}일 경과)`, tone: "danger" };
  if (daysLeft === 0) return { level: "urgent", label: "오늘 만료", tone: "danger" };
  if (daysLeft <= 7) return { level: "urgent", label: `긴급 · ${daysLeft}일 남음`, tone: "danger" };
  if (daysLeft <= 30)
    return { level: "warning", label: `주의 · ${daysLeft}일 남음`, tone: "warning" };
  return { level: "upcoming", label: `${daysLeft}일 남음`, tone: "" };
}
