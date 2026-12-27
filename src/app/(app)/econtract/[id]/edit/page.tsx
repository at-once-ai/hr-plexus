import { SecondFactor } from "@/modules/auth";
import { ContractDrafts } from "@/modules/econtract";
import { externalListName, isEditable, personLabel, unpackBase } from "@/modules/econtract/client";
import { loadShell } from "../../../shell";
import { ContractEditor } from "../../editor";
import { SecondFactorGate } from "../../second-factor";
import { contractView, PRIVATE_META } from "../../view";

export const metadata = { title: "계약 고치기 · HR 플랫폼", ...PRIVATE_META };

export default async function EditContractPage({ params }: { params: Promise<{ id: string }> }) {
  const shell = await loadShell();
  if (!shell.hr || !shell.modules.includes("econtract")) return null;
  const { id } = await params;
  const { data, error } = await contractView(shell.session, async (tx) => ({
    ...(await new ContractDrafts().get(tx, id)),
    factor: await new SecondFactor().state(tx, shell.session),
  }));
  if (!data) return <p className="alert danger">{error}</p>;
  const { snapshot, summary } = data;
  const signer = personLabel(
    snapshot.system["회사 서명자"] || summary.signerName,
    summary.signerEmpNo,
  );
  if (!isEditable(data.status) || !summary.partiesOk || !signer)
    return (
      <p className="alert">
        지금은 고칠 수 없는 계약입니다. <a href={`/econtract/${data.id}`}>계약 상태 보기</a>
      </p>
    );
  if (data.factor !== "ready")
    return <SecondFactorGate state={data.factor} purpose="계약을 고치려면" />;
  return (
    <ContractEditor
      template={{ ...snapshot.template, kind: snapshot.kind, content: snapshot.content }}
      original={unpackBase(snapshot.content, snapshot.base)}
      canSaveTemplate={shell.hrAll}
      system={snapshot.system}
      saved={{
        id: data.id,
        revision: data.currentRevision,
        filled: { values: snapshot.values, confirmed: snapshot.confirmed },
        employee: snapshot.external
          ? externalListName(snapshot.external)
          : personLabel(snapshot.system["직원 이름"], snapshot.system.사번),
        external: snapshot.external,
        signer,
        legacy: snapshot.legacy,
      }}
    />
  );
}
