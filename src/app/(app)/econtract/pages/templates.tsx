import { ContractTemplates } from "@/modules/econtract";
import { type Area, BASE } from "@/modules/econtract/client";
import { loadShell } from "../../shell";
import { mayEditTemplates, mayUse } from "../area";
import { TemplateList } from "../template-list";
import { contractView } from "../view";

export async function TemplatesView({ area }: { area: Area }) {
  const shell = await loadShell();
  if (!mayUse(shell, area)) return null;
  const editable = mayEditTemplates(shell, area);
  const { data, error } = await contractView(shell.session, (tx) =>
    new ContractTemplates().list(tx, area),
  );
  if (!data) return <p className="alert danger">{error}</p>;
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>계약 서식</h2>
          <p className="muted">
            {editable
              ? "기본 서식을 열어 문구를 고치면 우리 회사 서식으로 저장됩니다. 고쳐도 이미 만든 계약은 바뀌지 않습니다."
              : `서식은 ${area === "business" ? "업무 계약 관리자" : "전사 범위 HR 담당자"}가 고칩니다. 내용을 보고 계약에 쓸 수 있습니다.`}
          </p>
        </div>
      </div>
      <TemplateList
        area={area}
        rows={data}
        href={(ref) => `${BASE[area]}/templates/${ref}`}
        action={editable ? "열어서 고치기" : "내용 보기"}
      />
    </>
  );
}
