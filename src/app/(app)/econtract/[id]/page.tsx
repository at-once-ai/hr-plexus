import { todayOf } from "@/modules/auth";
import { ContractDrafts } from "@/modules/econtract";
import { TEXT, type TextKey } from "@/modules/econtract/client";
import { loadShell } from "../../shell";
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
  const { terms, employee } = snapshot;
  const row = (label: string, value: string) => (
    <div key={label}>
      <dt>{label}</dt>
      <dd className="helpdesk-text">{value || <span className="error">비어 있음</span>}</dd>
    </div>
  );
  const texts = (...keys: TextKey[]) => keys.map((key) => row(TEXT[key][0], terms[key]));
  const signer = summary.signerName ? `${summary.signerName} (${summary.signerEmpNo})` : "";
  return (
    <>
      <div className="workspace-section-head">
        <ContractHeading title={`${employee.name} 근로계약서`} status={data.status}>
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
      {data.status !== "cancelled" && !summary.partiesOk && (
        <p className="alert danger">
          직원이나 회사 서명자가 퇴사했거나, 계정을 쓸 수 없거나, 사원과 연결되지 않은 계정입니다.
          {data.status === "draft" && " 이 초안을 취소하고 새로 작성하세요."}
        </p>
      )}
      {data.status === "draft" && summary.partiesOk && missing.length > 0 && (
        <section className="alert warning" aria-labelledby="missing-title">
          <h3 id="missing-title">빠진 항목 {missing.length}개</h3>
          <p>모두 채워야 서명을 요청할 수 있습니다. 이름을 누르면 바로 고칠 수 있습니다.</p>
          <ul className="contract-missing">
            {missing.map((item) => (
              <li key={item.key}>
                <a href={`/econtract/${data.id}/edit#term-${item.key}`}>{item.label}</a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="panel">
        <h3>당사자</h3>
        <dl className="workspace-facts">
          {row("회사", snapshot.company)}
          {texts("employerRepresentative", "employerAddress")}
          {row("회사 서명자 (먼저 서명)", signer)}
          {row(
            "직원 (나중에 서명)",
            `${employee.name} (${employee.empNo})${employee.org ? ` · ${employee.org}` : ""}`,
          )}
          {texts("employeeAddress")}
        </dl>
        <p className="hint">
          회사명과 직원의 이름·소속은 초안을 만든 {snapshot.capturedOn} 기준입니다.
        </p>
      </section>
      <section className="panel">
        <h3>근무 조건</h3>
        <dl className="workspace-facts">
          {row("계약 시작일", terms.startDate)}
          {row("계약 종료일", terms.endDate === null ? "기간의 정함 없음" : terms.endDate)}
          {texts("workplace", "duties", "workingHours", "restHours", "holidays", "annualLeave")}
        </dl>
      </section>
      <section className="panel">
        <h3>임금</h3>
        <dl className="workspace-facts">
          {row(
            "월 임금",
            terms.monthlyWage === null ? "" : `${terms.monthlyWage.toLocaleString("ko-KR")}원`,
          )}
          {texts("wageBreakdown", "paymentTerms")}
          {row("임금 조건 확인", terms.wageConfirmed ? "HR이 확인함" : "")}
        </dl>
      </section>

      {data.status === "draft" && (
        <DraftActions
          id={data.id}
          revision={data.currentRevision}
          editable={summary.partiesOk}
          ready={summary.partiesOk && missing.length === 0}
          employee={`${employee.name} (${employee.empNo})`}
          signer={signer}
          today={data.today}
        />
      )}
    </>
  );
}
