// 화면에서 쓰는 형식과 입력 규칙. DB·키를 다루는 코드는 넣지 않는다.
import { isKind, KINDS } from "./content";

export * from "./content";
export { NOTICE, REQUEST_DAYS } from "./terms";

export type ContractStatus = "draft" | "requested" | "cancelled";
export const STATUS_NAMES: Record<ContractStatus, string> = {
  draft: "작성 중",
  requested: "서명 요청됨",
  cancelled: "취소됨",
};
// 저장된 서식 표시(employment-v2)를 사람이 읽는 종류 이름으로 바꾼다.
export const templateLabel = (stored: string) => {
  if (stored === "employment-v1") return "근로계약서(예전 형식)";
  const kind = stored.replace(/-v\d$/, "");
  return isKind(kind) ? KINDS[kind] : "계약서";
};
export type ContractSummary = {
  id: string;
  employeeName: string;
  empNo: string;
  signerName: string | null;
  signerEmpNo: string | null;
  template: string;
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
// 사원과 연결되지 않은 계정은 이름과 사번이 없다.
export type SignerOption = { userId: string; name: string | null; empNo: string | null };
export const personLabel = (name: string | null, empNo: string | null) =>
  name ? (empNo ? `${name} (${empNo})` : name) : "";
