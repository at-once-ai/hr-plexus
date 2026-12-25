import { SecondFactor } from "@/modules/auth";
import { ContractTemplates } from "@/modules/econtract";
import { defaults } from "@/modules/econtract/client";
import { loadShell } from "../../../shell";
import { ContractPaper } from "../../paper";
import { SecondFactorGate } from "../../second-factor";
import { contractView, PRIVATE_META } from "../../view";
import { TemplateEditor } from "./editor";

export const metadata = { title: "계약 서식 보기 · HR 플랫폼", ...PRIVATE_META };

export default async function TemplatePage({
  params,
  searchParams,
}: {
  params: Promise<{ ref: string }>;
  searchParams: Promise<{ saved?: string }>;
}) {
  const shell = await loadShell();
  if (!shell.hr || !shell.modules.includes("econtract")) return null;
  const { ref } = await params;
  const { saved } = await searchParams;
  const { data: found, error } = await contractView(shell.session, async (tx) => ({
    template: await new ContractTemplates().read(tx, ref),
    factor: await new SecondFactor().state(tx, shell.session),
  }));
  if (!found)
    return (
      <p className="alert danger">
        {error} <a href="/econtract/templates">서식 목록</a>
      </p>
    );
  const { template: data, factor } = found;
  // 저장하면 판이 올라가므로 새 판의 내용으로 편집기를 다시 연다.
  if (shell.hrAll && factor === "ready")
    return (
      <TemplateEditor
        key={`${data.id}-${data.revision}`}
        template={data}
        saved={saved === String(data.revision)}
      />
    );
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>{data.name}</h2>
          <p className="muted">표시된 칸만 계약마다 바뀝니다.</p>
        </div>
        <a className="btn" href={`/econtract/new?template=${ref}`}>
          이 서식으로 쓰기
        </a>
      </div>
      {shell.hrAll && factor !== "ready" && (
        <SecondFactorGate state={factor} purpose="서식을 고치려면" />
      )}
      <ContractPaper
        title={data.name}
        content={data.content}
        values={defaults(data.content).values}
      />
    </>
  );
}
