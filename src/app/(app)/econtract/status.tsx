import { type ContractSummary, STATUS_NAMES } from "@/modules/econtract/client";

const TONES = { draft: "", requested: "info", cancelled: "" };
export function StatusBadge({ contract }: { contract: ContractSummary }) {
  // 취소된 계약은 서명자 상태를 볼 필요가 없다.
  const blocked = contract.status !== "cancelled" && !contract.partiesOk;
  return (
    <>
      <span className={`badge ${TONES[contract.status]}`}>{STATUS_NAMES[contract.status]}</span>
      {contract.overdue && <span className="badge danger">기한 지남</span>}
      {blocked && <span className="badge danger">서명자 확인 필요</span>}
    </>
  );
}
