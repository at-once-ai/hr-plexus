import { redirect } from "next/navigation";
import { SecondFactor } from "@/modules/auth";
import { ContractTemplates } from "@/modules/econtract";
import { type Area, areaOf, BASE } from "@/modules/econtract/client";
import { loadShell } from "../../shell";
import { mayEditTemplates, mayUse } from "../area";
import { ContractEditor } from "../editor";
import { SecondFactorGate } from "../second-factor";
import { TemplateList } from "../template-list";
import { contractView } from "../view";

export async function NewContractView({
  area,
  searchParams,
}: {
  area: Area;
  searchParams: Promise<{ template?: string }>;
}) {
  const shell = await loadShell();
  if (!mayUse(shell, area)) return null;
  const base = BASE[area];
  const { template: ref } = await searchParams;
  const { data, error } = await contractView(shell.session, async (tx) => {
    const templates = new ContractTemplates();
    const factor = await new SecondFactor().state(tx, shell.session);
    return ref
      ? { factor, template: await templates.read(tx, String(ref)), list: null }
      : { factor, template: null, list: await templates.list(tx, area) };
  });
  if (!data)
    return (
      <p className="alert danger">
        {error} <a href={`${base}/new`}>서식 고르기</a>
      </p>
    );
  // 다른 구역의 서식을 주소로 열면 그 구역의 화면으로 보낸다.
  if (data.template && areaOf(data.template.kind) !== area)
    redirect(`${BASE[areaOf(data.template.kind)]}/new?template=${encodeURIComponent(String(ref))}`);
  if (data.template && data.factor !== "ready")
    return <SecondFactorGate state={data.factor} purpose="계약을 쓰려면" />;
  if (data.template)
    return (
      <ContractEditor
        template={data.template}
        original={data.template.content}
        canSaveTemplate={mayEditTemplates(shell, area)}
        system={{ 회사명: shell.tenantName }}
      />
    );
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>어떤 서식으로 쓸까요?</h2>
          <p className="muted">본문은 서식에 들어 있습니다. 계약마다 바뀌는 칸만 채우면 됩니다.</p>
        </div>
        <a href={base}>계약 목록</a>
      </div>
      {area === "business" && (
        <p>
          <a className="btn secondary" href={`${base}/upload`}>
            가지고 있는 PDF 올려서 쓰기
          </a>
        </p>
      )}
      <TemplateList
        area={area}
        rows={data.list}
        href={(ref) => `${base}/new?template=${ref}`}
        action="이 서식으로 쓰기"
      />
    </>
  );
}
