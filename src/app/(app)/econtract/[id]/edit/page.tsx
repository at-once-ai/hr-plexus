import { ContractDrafts } from "@/modules/econtract";
import { loadShell } from "../../../shell";
import { ContractEditor } from "../../editor";
import { contractView, PRIVATE_META } from "../../view";

export const metadata = { title: "계약 고치기 · HR 플랫폼", ...PRIVATE_META };

export default async function EditContractPage({ params }: { params: Promise<{ id: string }> }) {
  const shell = await loadShell();
  if (!shell.hr || !shell.modules.includes("econtract")) return null;
  const { id } = await params;
  const { data, error } = await contractView(shell.session, (tx) =>
    new ContractDrafts().get(tx, id),
  );
  if (!data) return <p className="alert danger">{error}</p>;
  if (data.status !== "draft" || !data.summary.partiesOk)
    return (
      <p className="alert">
        지금은 고칠 수 없는 계약입니다. <a href={`/econtract/${data.id}`}>계약 상태 보기</a>
      </p>
    );
  return (
    <ContractEditor
      saved={{
        id: data.id,
        revision: data.currentRevision,
        terms: data.snapshot.terms,
        employee: `${data.snapshot.employee.name} (${data.snapshot.employee.empNo})`,
        signer: `${data.summary.signerName} (${data.summary.signerEmpNo})`,
      }}
    />
  );
}
