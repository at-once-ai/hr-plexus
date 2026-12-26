import { SecondFactor } from "@/modules/auth";
import { loadShell } from "../../shell";
import { SecondFactorSettings } from "../second-factor";
import { contractView, PRIVATE_META } from "../view";

export const metadata = { title: "2단계 인증 · HR 플랫폼", ...PRIVATE_META };

export default async function SecurityPage() {
  const shell = await loadShell();
  if (!shell.modules.includes("econtract")) return null;
  const { data, error } = await contractView(shell.session, (tx) =>
    new SecondFactor().state(tx, shell.session),
  );
  if (!data) return <p className="alert danger">{error}</p>;
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>2단계 인증</h2>
          <p className="muted">
            계약을 쓰거나 서식을 고치는 HR 담당자와 회사를 대표해 서명하는 사람에게 필요합니다. 본인
            계약에 서명하는 직원은 등록하지 않아도 됩니다.
          </p>
        </div>
      </div>
      <SecondFactorSettings state={data} account={shell.session.email} />
    </>
  );
}
