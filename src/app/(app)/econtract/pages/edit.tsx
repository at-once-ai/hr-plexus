import { redirect } from "next/navigation";
import { SecondFactor } from "@/modules/auth";
import { ContractDrafts } from "@/modules/econtract";
import {
  type Area,
  areaOf,
  BASE,
  externalListName,
  isEditable,
  isSoloKind,
  personLabel,
  SIGNER_TITLE,
  unpackBase,
} from "@/modules/econtract/client";
import { loadShell } from "../../shell";
import { mayEditTemplates, mayUse } from "../area";
import { ContractEditor } from "../editor";
import { SecondFactorGate } from "../second-factor";
import { UploadEditor } from "../upload-editor";
import { contractView } from "../view";

export async function EditContractView({
  area,
  params,
}: {
  area: Area;
  params: Promise<{ id: string }>;
}) {
  const shell = await loadShell();
  if (!mayUse(shell, area)) return null;
  const { id } = await params;
  const { data, error } = await contractView(shell.session, async (tx) => ({
    ...(await new ContractDrafts().get(tx, id)),
    factor: await new SecondFactor().state(tx, shell.session),
  }));
  if (!data) return <p className="alert danger">{error}</p>;
  const { snapshot, summary } = data;
  const own = areaOf(snapshot.kind);
  if (own !== area) redirect(`${BASE[own]}/${data.id}/edit`);
  const solo = isSoloKind(snapshot.kind);
  const signer = solo
    ? ""
    : personLabel(snapshot.system["회사 서명자"] || summary.signerName, summary.signerEmpNo);
  if (!isEditable(data.status) || !summary.partiesOk || (!solo && !signer))
    return (
      <p className="alert">
        지금은 고칠 수 없는 계약입니다. <a href={`${BASE[area]}/${data.id}`}>계약 상태 보기</a>
      </p>
    );
  if (data.factor !== "ready")
    return <SecondFactorGate state={data.factor} purpose="계약을 고치려면" />;
  if (snapshot.upload && snapshot.external)
    return (
      <UploadEditor
        key={data.currentRevision}
        id={data.id}
        revision={data.currentRevision}
        title={snapshot.template.name}
        signerTitle={snapshot.values[SIGNER_TITLE] ?? ""}
        signer={signer}
        external={snapshot.external}
        upload={snapshot.upload}
        confirmed={snapshot.confirmed}
      />
    );
  return (
    <ContractEditor
      template={{ ...snapshot.template, kind: snapshot.kind, content: snapshot.content }}
      original={unpackBase(snapshot.content, snapshot.base)}
      canSaveTemplate={mayEditTemplates(shell, area)}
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
