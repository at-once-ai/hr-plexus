import { SecondFactor } from "@/modules/auth";
import { ContractTemplates, contractBatchViews } from "@/modules/econtract";
import { areaOf, isExternalKind, templateLabel } from "@/modules/econtract/client";
import { loadShell } from "../../shell";
import { SecondFactorGate } from "../second-factor";
import { TemplateList } from "../template-list";
import { contractView, PRIVATE_META } from "../view";
import { BulkForm } from "./form";

export const metadata = { title: "일괄 등록 · HR 플랫폼", ...PRIVATE_META };

export default async function BulkPage({
  searchParams,
}: {
  searchParams: Promise<{ template?: string }>;
}) {
  const shell = await loadShell();
  if (!shell.hr || !shell.modules.includes("econtract")) return null;
  const { template: ref } = await searchParams;
  const { data, error } = await contractView(shell.session, async (tx) => {
    const templates = new ContractTemplates();
    return {
      factor: await new SecondFactor().state(tx, shell.session),
      template: ref ? await templates.read(tx, String(ref)) : null,
      list: ref ? [] : await templates.list(tx),
      recent: ref ? [] : await contractBatchViews.recent(tx),
    };
  });
  if (!data)
    return (
      <p className="alert danger">
        {error} <a href="/econtract/bulk">서식 고르기</a>
      </p>
    );
  if (data.template && areaOf(data.template.kind) === "business")
    return <p className="alert">업무 계약은 일괄 등록할 수 없습니다.</p>;
  if (data.template && isExternalKind(data.template.kind))
    return (
      <p className="alert">
        외부인과의 계약은 한 건씩 씁니다.{" "}
        <a href={`/econtract/new?template=${ref}`}>이 서식으로 한 건 쓰기</a>
      </p>
    );
  if (data.template && data.factor !== "ready")
    return <SecondFactorGate state={data.factor} purpose="여러 명의 계약을 등록하려면" />;
  if (data.template)
    return <BulkForm key={`${ref}:${data.template.revision}`} template={data.template} />;
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>여러 명을 한 번에 등록</h2>
          <p className="muted">
            같은 서식으로 200명까지 엑셀로 올립니다. 먼저 쓸 서식을 고르세요. 본문을 고쳐 써야 하면
            서식 탭에서 회사 서식으로 저장한 뒤 고르세요.
          </p>
        </div>
        <a href="/econtract">계약 목록</a>
      </div>
      {data.recent.length > 0 && (
        <section aria-labelledby="recent-title">
          <h3 id="recent-title">최근에 등록한 묶음</h3>
          <ul>
            {data.recent.map((batch) => (
              <li key={batch.id}>
                <a href={`/econtract/batch/${batch.id}`}>
                  {batch.createdOn} · {templateLabel(batch.template)} · {batch.size}명
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      <TemplateList
        rows={data.list}
        href={(ref) => `/econtract/bulk?template=${ref}`}
        action="이 서식으로 등록"
        internal
      />
    </>
  );
}
