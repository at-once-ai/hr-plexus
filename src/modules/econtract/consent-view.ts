// 동의 현황표(C7), 동의 철회 요청(C8), HR 철회 처리(C9)의 화면 공용 형식과 문구.

export type ConsentState = "withdrawal_requested" | "agreed" | "declined" | "pending" | "withdrawn";

export type ConsentWithdrawalStatus = "requested" | "stopped_deleted" | "retained_legal";
export type ConsentWithdrawalResolution = "stopped_deleted" | "retained_legal";
export type ConsentKindFilter = "privacy-consent" | "performance-db-consent";

export const CONSENT_STATE_NAMES: Record<ConsentState, string> = {
  withdrawal_requested: "철회 요청 (처리 필요)",
  agreed: "동의",
  declined: "미동의",
  pending: "응답 전",
  withdrawn: "철회 완료",
};

export const CONSENT_STATE_TONES: Record<ConsentState, string> = {
  withdrawal_requested: "danger",
  agreed: "success",
  declined: "warning",
  pending: "info",
  withdrawn: "",
};

export const WITHDRAWAL_STATUS_NAMES: Record<ConsentWithdrawalStatus, string> = {
  requested: "철회 요청 접수 (HR 확인 대기)",
  stopped_deleted: "수집 중지·파기 처리 완료",
  retained_legal: "법령상 이유로 계속 보관",
};

export const CONSENT_WITHDRAWAL_HR_NOTICE =
  "철회는 퇴사 의사가 아닙니다. 직원이 동의를 철회했다는 이유로 급여·인사 평가 등에 불이익을 줄 수 없습니다. 법령상 의무나 계약 이행에 필요한 정보는 계속 보관할 수 있으며, 그 사유를 직원에게 안내해야 합니다(개인정보 보호법 제37조).";

export const WITHDRAWAL_NOTE_MAX = 300;
export const WITHDRAWAL_REASON_MAX = 500;

export type ConsentStatusRow = {
  id: string;
  employeeName: string;
  empNo: string;
  template: string;
  state: ConsentState;
  withdrawalStatus: ConsentWithdrawalStatus | null;
  createdOn: string;
  dueOn: string | null;
  completedOn: string | null;
  requestedWithdrawalAt: Date | null;
  resolvedWithdrawalAt: Date | null;
};

export type ConsentCounts = {
  total: number;
  withdrawalRequested: number;
  agreed: number;
  declined: number;
  pending: number;
  withdrawn: number;
};

export type ConsentWithdrawalInfo = {
  id: string;
  status: ConsentWithdrawalStatus;
  requestedAt: Date;
  resolvedAt: Date | null;
  requestNote: string | null;
  // 법령상 이유로 계속 보관(retained_legal)할 때 직원에게 안내하는 사유(제37조 제4항)
  legalReason: string | null;
  // HR 내부 처리 메모(직원에게는 노출하지 않는다)
  hrNote: string | null;
  resolverEmail: string | null;
};
