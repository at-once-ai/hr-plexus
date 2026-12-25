import { ContractTemplates } from "@/modules/econtract";
import { loadShell } from "../../shell";
import { TemplateList } from "../template-list";
import { contractView, PRIVATE_META } from "../view";

export const metadata = { title: "계약 서식 · HR 플랫폼", ...PRIVATE_META };

export default async function TemplatesPage() {
  const shell = await loadShell();
  if (!shell.hr || !shell.modules.includes("econtract")) return null;
  const { data, error } = await contractView(shell.session, (tx) =>
    new ContractTemplates().list(tx),
  );
  if (!data) return <p className="alert danger">{error}</p>;
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>계약 서식</h2>
          <p className="muted">
            {shell.hrAll
              ? "기본 서식을 열어 문구를 고치면 우리 회사 서식으로 저장됩니다. 고쳐도 이미 만든 계약은 바뀌지 않습니다."
              : "서식은 전사 범위 HR 담당자가 고칩니다. 내용을 보고 계약에 쓸 수 있습니다."}
          </p>
        </div>
      </div>
      <TemplateList
        rows={data}
        href={(ref) => `/econtract/templates/${ref}`}
        action={shell.hrAll ? "열어서 고치기" : "내용 보기"}
      />
    </>
  );
}
