import {
  CONSENT_CHOICE_NAMES,
  type ContractStatus,
  type ContractSummary,
  isWaiting,
  type ReceivedContract,
  statusName,
} from "@/modules/econtract/client";

export const TONES: Record<ContractStatus, string> = {
  draft: "",
  requested: "info",
  company_signed: "info",
  completed: "success",
  declined: "danger",
  recalled: "",
  expired: "warning",
  cancelled: "",
};
export function StatusBadge({ contract }: { contract: ContractSummary }) {
  const { status } = contract;
  // 끝난 계약은 서명자 상태를 볼 필요가 없다.
  const blocked = (status === "draft" || isWaiting(status)) && !contract.partiesOk;
  return (
    <>
      <span className={`badge ${TONES[status]}`}>{statusName(status, !contract.empNo)}</span>
      {status === "completed" && contract.consentChoice && (
        <span className={`badge ${contract.consentChoice === "agreed" ? "success" : "warning"}`}>
          {CONSENT_CHOICE_NAMES[contract.consentChoice]}
        </span>
      )}
      {blocked && <span className="badge danger">서명자 확인 필요</span>}
    </>
  );
}
// 받은 사람에게는 내 차례인지를 먼저 알린다.
export function ReceivedBadge({ contract }: { contract: ReceivedContract }) {
  const { status, turn } = contract;
  return (
    <span className={`badge ${turn ? "warning" : TONES[status]}`}>
      {turn ? "내 서명 필요" : statusName(status, contract.external)}
    </span>
  );
}
