import { todayOf } from "@/modules/auth";
import { ContractDrafts } from "@/modules/econtract";
import { personLabel } from "@/modules/econtract/client";
import { loadShell } from "../../shell";
import { fieldId } from "../field-id";
import { ContractPaper } from "../paper";
import { StatusBadge } from "../status";
import { contractView, PRIVATE_META } from "../view";
import { DraftActions } from "./actions";
import { ContractHeading } from "./heading";

export const metadata = { title: "계약 보기 · HR 플랫폼", ...PRIVATE_META };

export default async function ContractPage({ params }: { params: Promise<{ id: string }> }) {
  const shell = await loadShell();
  if (!shell.hr || !shell.modules.includes("econtract")) return null;
  const { id } = await params;
  const { data, error } = await contractView(shell.session, async (tx) => ({
    ...(await new ContractDrafts().get(tx, id)),
    today: await todayOf(tx),
  }));
  if (!data)
    return (
      <p className="alert danger">
        {error} <a href="/econtract">계약 목록</a>
      </p>
    );
  const { summary, snapshot, missing } = data;
  const { system, content, values, template } = snapshot;
  const employee = personLabel(system["직원 이름"], system.사번);
  // 계약서 본문과 같은 이름을 보여 준다. 예전 형식에는 이름이 없어 현재 이름을 쓴다.
  const signer = personLabel(system["회사 서명자"] || summary.signerName, summary.signerEmpNo);
  const signable = summary.partiesOk && Boolean(signer);
  const title = values["회사 서명자 직함"];
  return (
    <>
      <div className="workspace-section-head">
        <ContractHeading title={`${system["직원 이름"]} ${template.name}`} status={data.status}>
          <StatusBadge contract={summary} /> <span className="muted">{data.revision}판</span>
        </ContractHeading>
        <a href="/econtract">계약 목록</a>
      </div>

      {data.status === "requested" && (
        <section className="alert" aria-label="서명 요청 상태">
          <p>
            <strong>
              {summary.requestedOn}에 서명을 요청했습니다. 기한은 {summary.dueOn} 밤 12시(24:00,
              회사 시간)까지입니다.
            </strong>
          </p>
          <p>
            회사 서명자, 직원 순서로 서명합니다. 내용은 더 이상 바뀌지 않습니다. 서명과 요청 취소는
            다음 단계에서 열립니다.
          </p>
        </section>
      )}
      {data.status !== "cancelled" && !signable && (
        <p className="alert danger">
          {signer
            ? "직원이나 회사 서명자가 퇴사했거나 계정을 쓸 수 없습니다."
            : "회사 서명자의 이름이 없는 예전 계약입니다."}
          {data.status === "draft" && " 이 초안을 취소하고 새로 작성하세요."}
        </p>
      )}
      {data.status === "draft" && signable && missing.length > 0 && (
        <section className="alert warning" aria-labelledby="missing-title">
          <h3 id="missing-title">빠진 항목 {missing.length}개</h3>
          <p>모두 채워야 서명을 요청할 수 있습니다. 이름을 누르면 바로 고칠 수 있습니다.</p>
          <ul className="contract-missing">
            {missing.map((name) => (
              <li key={name}>
                <a href={`/econtract/${data.id}/edit#${fieldId(content, name)}`}>{name}</a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="panel">
        <h3>서명자</h3>
        <dl className="workspace-facts">
          <div>
            <dt>회사 (먼저 서명)</dt>
            <dd>
              {signer || "확인 필요"}
              {title && ` · ${title}`}
            </dd>
          </div>
          <div>
            <dt>직원 (나중에 서명)</dt>
            <dd>
              {employee} · {system.소속}
            </dd>
          </div>
        </dl>
        <p className="hint">
          회사명과 직원의 이름·소속은 초안을 만든 {snapshot.capturedOn} 기준입니다. 서식을 고쳐도 이
          계약의 본문은 바뀌지 않습니다.
        </p>
      </section>
      <ContractPaper
        title={template.name}
        content={content}
        values={{ ...system, ...values }}
        marks={data.status === "draft"}
        numbered={!snapshot.legacy}
      />

      {data.status === "draft" && (
        <DraftActions
          id={data.id}
          revision={data.currentRevision}
          editable={signable}
          ready={signable && missing.length === 0}
          employee={employee}
          signer={signer}
          today={data.today}
        />
      )}
    </>
  );
}
