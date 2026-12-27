import { SecondFactor } from "@/modules/auth";
import { ContractSigning, companyTime, identityAvailable } from "@/modules/econtract";
import { displayValue, PERSON_FIELDS, STATUS_NAMES, splitCommon } from "@/modules/econtract/client";
import { loadShell } from "../../../../shell";
import { ContractHeading } from "../../../[id]/heading";
import { ContractPaper } from "../../../paper";
import { SecondFactorGate } from "../../../second-factor";
import { contractView, PRIVATE_META } from "../../../view";
import { SignForm } from "../../[id]/sign-form";

export const metadata = { title: "여러 계약에 한 번에 서명 · HR 플랫폼", ...PRIVATE_META };

export default async function ReceivedBatchPage({ params }: { params: Promise<{ id: string }> }) {
  const shell = await loadShell();
  if (!shell.modules.includes("econtract")) return null;
  const { id } = await params;
  const { data, error } = await contractView(shell.session, async (tx) => ({
    ...(await new ContractSigning().batch(tx, id)),
    factor: await new SecondFactor().state(tx, shell.session),
    recent: await new SecondFactor().recentUntil(tx, shell.session),
    at: await companyTime(tx),
  }));
  if (!data)
    return (
      <p className="alert danger">
        {error} <a href="/econtract/received">받은 계약</a>
      </p>
    );
  const turn = data.waiting > 0;
  const signing = data.rows.filter((row) => row.status === "requested" && row.signersOk);
  // 서명할 것이 남아 있으면 그 계약만, 모두 끝났으면 묶음 전체를 보여 준다.
  const rows = turn ? signing : data.rows;
  const blocked = data.rows.filter((row) => row.status === "requested" && !row.signersOk);
  const gone = data.size - data.rows.length;
  const { shared, varying } = splitCommon(data.content, rows);
  const identity = identityAvailable();
  const needsSetup = data.factor === "setup";
  const viewer = `${shell.session.email} · ${data.at}`;
  return (
    <>
      <div className="workspace-section-head">
        <ContractHeading
          title={
            turn ? `${data.template.name} ${data.waiting}건에 서명해 주세요` : data.template.name
          }
          status={turn ? "requested" : "signed"}
        >
          <span className={`badge ${turn || blocked.length ? "warning" : "success"}`}>
            {turn
              ? "내 서명 필요"
              : blocked.length
                ? "서명할 수 없는 계약 있음"
                : "서명할 계약 없음"}
          </span>{" "}
          <span className="muted">
            {data.requestedOn} 요청 · 기한 {data.dueOn}
          </span>
        </ContractHeading>
        <a href="/econtract/received">받은 계약</a>
      </div>
      {turn ? (
        <p>
          본문이 같은 계약 {data.waiting}건입니다. <strong>① 공통 본문</strong>과{" "}
          <strong>② 사람마다 다른 내용</strong>을 모두 확인하면 한 번 인증으로 함께 서명합니다. 한
          사람의 내용만 문제가 있으면 표에서 그 계약을 열어 거절하세요. 나머지는 그대로 서명할 수
          있습니다.
        </p>
      ) : (
        <p className={`alert ${blocked.length ? "warning" : "success"}`}>
          이 묶음에서 지금 서명할 수 있는 계약이 없습니다. 이미 서명한 계약은 직원이 이어서
          서명합니다.
        </p>
      )}
      {gone > 0 && (
        <p className="alert">
          처음 요청한 {data.size}건 중 {gone}건은 거절·취소됐거나 고쳐서 따로 진행해 여기서
          빠졌습니다.
        </p>
      )}
      {blocked.length > 0 && (
        <p className="alert warning">
          계정을 쓸 수 없는 직원 {blocked.length}명(
          {blocked
            .slice(0, 5)
            .map((row) => row.system["직원 이름"])
            .join(", ")}
          {blocked.length > 5 && " 등"})의 계약은 함께 서명하지 않습니다. 계약 담당자에게 알려
          주세요.
        </p>
      )}

      <h3>① 공통 본문</h3>
      <p className="muted">
        〔사람마다 다름〕으로 표시된 칸은 아래 표에 있습니다. 모두 같은 내용은 본문에 채워져
        있습니다.
      </p>
      <p>
        회사 서명자: <strong>{shared["회사 서명자 직함"]}</strong> {data.name}
      </p>
      <ContractPaper
        title={data.template.name}
        content={data.content}
        values={shared}
        marks={false}
        viewer={viewer}
      />

      <h3>② 사람마다 다른 내용 {rows.length}명</h3>
      <section
        className="table-wrap contract-list batch-values"
        aria-label="사람마다 다른 내용"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 넓은 표를 키보드로 가로 스크롤할 수 있어야 한다.
        tabIndex={0}
      >
        <table>
          <caption>사번 순서 · 열람 {viewer}</caption>
          <thead>
            <tr>
              {PERSON_FIELDS.map((name) => (
                <th key={name} scope="col">
                  {name}
                </th>
              ))}
              {varying.map((field) => (
                <th key={field.name} scope="col">
                  {field.name}
                </th>
              ))}
              {!turn && <th scope="col">상태</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row" className="nowrap">
                  <a href={`/econtract/received/${row.id}`}>{row.system["직원 이름"]}</a>
                </th>
                {PERSON_FIELDS.slice(1).map((name) => (
                  <td key={name} className="nowrap">
                    {displayValue(name === "입사일" ? "date" : "text", row.system[name])}
                  </td>
                ))}
                {varying.map((field) => (
                  <td
                    key={field.name}
                    className={field.type === "money" ? "nowrap num" : "helpdesk-text"}
                  >
                    {displayValue(field.type, row.values[field.name] ?? "") || "해당 없음"}
                  </td>
                ))}
                {!turn && <td className="nowrap">{STATUS_NAMES[row.status]}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {turn && !identity && (
        <p className="alert warning">휴대폰 본인인증이 연결되지 않아 지금은 서명할 수 없습니다.</p>
      )}
      {turn && identity && needsSetup && (
        <SecondFactorGate state="setup" purpose="회사를 대표해 서명하려면" />
      )}
      {turn && (
        <SignForm
          key={data.digest}
          id={data.id}
          revision={1}
          party="company"
          name={data.name}
          recentFor={data.recent ? data.recent.getTime() - Date.now() : null}
          signable={identity && !needsSetup}
          batch={{ digest: data.digest, count: data.waiting }}
        />
      )}
    </>
  );
}
