import { redirect } from "next/navigation";
import { SecondFactor } from "@/modules/auth";
import { ContractTemplates } from "@/modules/econtract";
import {
  type Area,
  areaOf,
  BASE,
  CONSENT_HR_NOTICE,
  defaults,
  isConsentKind,
  isPerformanceDbKind,
  PERFORMANCE_DB_NOTICE,
} from "@/modules/econtract/client";
import { loadShell } from "../../shell";
import { mayEditTemplates, mayUse } from "../area";
import { ContractPaper } from "../paper";
import { SecondFactorGate } from "../second-factor";
import { TemplateEditor } from "../templates/[ref]/editor";
import { contractView } from "../view";

export async function TemplateView({
  area,
  params,
  searchParams,
}: {
  area: Area;
  params: Promise<{ ref: string }>;
  searchParams: Promise<{ saved?: string }>;
}) {
  const shell = await loadShell();
  if (!mayUse(shell, area)) return null;
  const base = BASE[area];
  const editable = mayEditTemplates(shell, area);
  const { ref } = await params;
  const { saved } = await searchParams;
  const { data: found, error } = await contractView(shell.session, async (tx) => ({
    template: await new ContractTemplates().read(tx, ref),
    factor: await new SecondFactor().state(tx, shell.session),
  }));
  if (!found)
    return (
      <p className="alert danger">
        {error} <a href={`${base}/templates`}>서식 목록</a>
      </p>
    );
  const { template: data, factor } = found;
  const own = areaOf(data.kind);
  if (own !== area) redirect(`${BASE[own]}/templates/${encodeURIComponent(ref)}`);
  // 저장하면 판이 올라가므로 새 판의 내용으로 편집기를 다시 연다.
  if (editable && factor === "ready")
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
        <a className="btn" href={`${base}/new?template=${ref}`}>
          이 서식으로 쓰기
        </a>
      </div>
      {editable && factor !== "ready" && (
        <SecondFactorGate state={factor} purpose="서식을 고치려면" />
      )}
      {isConsentKind(data.kind) && <p className="alert">{CONSENT_HR_NOTICE}</p>}
      {isPerformanceDbKind(data.kind) && <p className="alert warning">{PERFORMANCE_DB_NOTICE}</p>}
      <ContractPaper
        title={data.name}
        content={data.content}
        kind={data.kind}
        values={defaults(data.content, data.kind).values}
      />
    </>
  );
}
