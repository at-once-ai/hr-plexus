// 화면에서 쓰는 형식과 입력 규칙. DB·키를 다루는 코드는 넣지 않는다.
import { type ConsentChoice, isKind, KINDS } from "./content";
import type { Party } from "./signature";

export * from "./batch-view";
export * from "./body";
export * from "./consent-view";
export * from "./content";
export * from "./expiry-view";
export * from "./external-party";
export * from "./signature";
export { NOTICE, REQUEST_DAYS } from "./terms";
export * from "./upload";

export type StoredStatus =
  "draft" | "requested" | "company_signed" | "completed" | "declined" | "recalled" | "cancelled";
// 만료는 저장하지 않고 기한으로 판정한다.
export type ContractStatus = StoredStatus | "expired";
export const STATUS_NAMES: Record<ContractStatus, string> = {
  draft: "작성 중",
  requested: "회사 서명 대기",
  company_signed: "직원 서명 대기",
  completed: "서명 완료",
  declined: "거절됨",
  recalled: "요청 취소됨",
  expired: "기한 만료",
  cancelled: "초안 취소됨",
};
// 새 판으로 고쳐 다시 요청할 수 있는 상태(S7)
export const REOPENABLE: readonly ContractStatus[] = ["declined", "recalled", "expired"];
export const isEditable = (status: ContractStatus) =>
  status === "draft" || REOPENABLE.includes(status);
export const isWaiting = (status: ContractStatus) =>
  status === "requested" || status === "company_signed";
// 저장된 서식 표시(employment-v2)를 사람이 읽는 종류 이름으로 바꾼다.
export const templateLabel = (stored: string) => {
  if (stored === "employment-v1") return "근로계약서(예전 형식)";
  const kind = stored.replace(/-v\d$/, "");
  return isKind(kind) ? KINDS[kind] : "계약서";
};
export const isSoloTemplate = (stored: string) =>
  /^(nda-pledge|privacy-consent|performance-db-consent)-v\d$/.test(stored);
export const isConsentTemplate = (stored: string) =>
  /^(privacy-consent|performance-db-consent)-v\d$/.test(stored);
// 계약 상대를 부르는 말
export const counterpart = (external: boolean) => (external ? "상대방" : "직원");
export const statusName = (status: ContractStatus, external = false) =>
  external && status === "company_signed" ? "상대방 서명 대기" : STATUS_NAMES[status];
export const partyName = (party: Party, external = false) =>
  party === "company" ? "회사" : counterpart(external);
export type ContractSummary = {
  id: string;
  employeeName: string;
  // 외부인과의 계약이면 비어 있다.
  empNo: string | null;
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
  // 동의서 완료 시 직원의 선택(C4). 그 외에는 null
  consentChoice?: ConsentChoice | null;
};
// 서명자가 받은 계약. 임금 등 내용은 넣지 않는다.
export type ReceivedContract = {
  id: string;
  employeeName: string;
  template: string;
  status: ContractStatus;
  revision: number;
  party: Party;
  requestedOn: string;
  dueOn: string;
  // 지금 내가 서명할 차례인지
  turn: boolean;
  signersOk: boolean;
  // 상대방이 회사 계정이 없는 외부인인지
  external: boolean;
};
export type EmployeeOption = { id: string; name: string; empNo: string; userId: string | null };
// 사원과 연결되지 않은 계정은 이름과 사번이 없다.
export type SignerOption = { userId: string; name: string | null; empNo: string | null };
export const personLabel = (name: string | null, empNo: string | null) =>
  name ? (empNo ? `${name} (${empNo})` : name) : "";
