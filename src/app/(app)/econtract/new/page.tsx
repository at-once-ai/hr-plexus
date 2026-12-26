import { SecondFactor } from "@/modules/auth";
import { ContractTemplates } from "@/modules/econtract";
import { loadShell } from "../../shell";
import { ContractEditor } from "../editor";
import { SecondFactorGate } from "../second-factor";
import { TemplateList } from "../template-list";
import { contractView, PRIVATE_META } from "../view";

export const metadata = { title: "새 계약 쓰기 · HR 플랫폼", ...PRIVATE_META };

export default async function NewContractPage({
  searchParams,
}: {
  searchParams: Promise<{ template?: string }>;
}) {
  const shell = await loadShell();
  if (!shell.hr || !shell.modules.includes("econtract")) return null;
  const { template: ref } = await searchParams;
  const { data, error } = await contractView(shell.session, async (tx) => {
    const templates = new ContractTemplates();
    const factor = await new SecondFactor().state(tx, shell.session);
    return ref
      ? { factor, template: await templates.read(tx, String(ref)), list: null }
      : { factor, template: null, list: await templates.list(tx) };
  });
  if (!data)
    return (
      <p className="alert danger">
        {error} <a href="/econtract/new">서식 고르기</a>
      </p>
    );
  if (data.template && data.factor !== "ready")
    return <SecondFactorGate state={data.factor} purpose="계약을 쓰려면" />;
  if (data.template)
    return (
      <ContractEditor
        template={data.template}
        original={data.template.content}
        canSaveTemplate={shell.hrAll}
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
        <a href="/econtract">계약 목록</a>
      </div>
      <TemplateList
        rows={data.list}
        href={(ref) => `/econtract/new?template=${ref}`}
        action="이 서식으로 쓰기"
      />
    </>
  );
}
