// 화면에서 쓰는 형식과 입력 규칙. DB·키를 다루는 코드는 넣지 않는다.
export {
  type DraftTerms,
  missingTerms,
  NOTICE,
  REQUEST_DAYS,
  TEXT,
  type TextKey,
} from "./terms";

export type ContractStatus = "draft" | "requested" | "cancelled";
export const STATUS_NAMES: Record<ContractStatus, string> = {
  draft: "작성 중",
  requested: "서명 요청됨",
  cancelled: "취소됨",
};
export type ContractSummary = {
  id: string;
  employeeName: string;
  empNo: string;
  signerName: string | null;
  signerEmpNo: string | null;
  status: ContractStatus;
  revision: number;
  createdOn: string;
  requestedOn: string | null;
  dueOn: string | null;
  overdue: boolean;
  // 두 서명자가 지금도 서명할 수 있는 상태인지
  partiesOk: boolean;
};
export type EmployeeOption = { id: string; name: string; empNo: string; userId: string | null };
export type SignerOption = { userId: string; name: string; empNo: string };
