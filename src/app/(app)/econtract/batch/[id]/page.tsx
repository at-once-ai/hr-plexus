import { SecondFactor } from "@/modules/auth";
import { contractBatchViews } from "@/modules/econtract";
import {
  type ContractStatus,
  isSoloTemplate,
  isWaiting,
  personLabel,
  STATUS_NAMES,
  templateLabel,
} from "@/modules/econtract/client";
import { formatAt, loadShell } from "../../../shell";
import { ContractHeading } from "../../[id]/heading";
import { MAIL_RESULTS } from "../../mail-results";
import { SecondFactorGate } from "../../second-factor";
import { TONES } from "../../status";
import { contractView, PRIVATE_META } from "../../view";
import { RecallBatch, ResendMail } from "./actions";

export const metadata = { title: "계약 묶음 · HR 플랫폼", ...PRIVATE_META };

export default async function BatchPage({ params }: { params: Promise<{ id: string }> }) {
  const shell = await loadShell();
  if (!shell.hr || !shell.modules.includes("econtract")) return null;
  const { id } = await params;
  const { data, error } = await contractView(shell.session, async (tx) => ({
    ...(await contractBatchViews.get(tx, id)),
    factor: await new SecondFactor().state(tx, shell.session),
  }));
  if (!data)
    return (
      <p className="alert danger">
        {error} <a href="/econtract/bulk">일괄 등록</a>
      </p>
    );
  const { rows, companyMail } = data;
  const solo = isSoloTemplate(data.template);
  const counts = new Map<ContractStatus, number>();
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
  // 고쳐서 다시 요청한 계약(2판부터)은 묶음 처리에서 빠진다.
  const inside = rows.filter((row) => row.revision === 1);
  const requested = inside.filter((row) => row.status === "requested");
  const waiting = inside.filter((row) => isWaiting(row.status));
  const blocked = waiting.filter((row) => !row.partiesOk);
  const unsent = inside.filter(
    (row) =>
      row.status === "company_signed" &&
      row.partiesOk &&
      (!row.mail || row.mail === "failed" || row.mail === "pending"),
  );
  const ready = data.factor === "ready";
  const summary = [...counts].map(([status, n]) => `${STATUS_NAMES[status]} ${n}명`).join(" · ");
  return (
    <>
      <div className="workspace-section-head">
        <ContractHeading title={`${templateLabel(data.template)} ${data.size}명`} status={summary}>
          {summary}
        </ContractHeading>
        <a href="/econtract/bulk">일괄 등록</a>
      </div>
      <p className="muted">
        {data.createdOn} 등록 · 서명 기한 {data.dueOn} ·{" "}
        {solo
          ? "직원 단독 서명 (회사 서명자 없음)"
          : `회사 서명자 ${rows[0]?.signerName ?? "확인 필요"}`}
      </p>
      {rows.length < data.size && (
        <p className="alert">
          {data.size}명 중 내 권한 범위에 있는 {rows.length}명만 보입니다.
        </p>
      )}
      {blocked.length > 0 && (
        <p className="alert danger">
          서명자의 계정을 쓸 수 없는 계약이 {blocked.length}건 있습니다. 그 계약은 서명할 수 없으니
          열어서 취소하고 새로 작성하세요.
        </p>
      )}
      <section className="panel" aria-labelledby="next-title">
        <h3 id="next-title">진행과 안내 메일</h3>
        {!solo && requested.length > 0 && (
          <p>
            회사 서명자가 {requested.length}건을 한 번에 서명할 차례입니다. 지금은 시험용 메일이라
            실제로 발송되지 않으니 직접 알려 주세요.
          </p>
        )}
        {!solo && (
          <p>
            회사 서명자 안내:{" "}
            {companyMail
              ? `${MAIL_RESULTS[companyMail.status]} · ${formatAt(companyMail.at, shell.timezone)}`
              : "보낸 기록 없음"}
          </p>
        )}
        {!solo && ready && requested.length > 0 && (
          <ResendMail id={data.id} party="company" label="회사 서명자에게 다시 안내" />
        )}
        {solo && waiting.length > 0 && (
          <p>
            직원 {waiting.length}명이 각자 서명할 차례입니다. 지금은 시험용 메일이라 실제로 발송되지
            않으니 직접 알려 주세요.
          </p>
        )}
        {unsent.length > 0 && (
          <p>
            <strong>직원 {unsent.length}명에게 안내를 보내지 못했거나 결과를 모릅니다.</strong>
          </p>
        )}
        {ready && unsent.length > 0 && (
          <ResendMail id={data.id} party="employee" label={`${unsent.length}명에게 다시 보내기`} />
        )}
      </section>
      <section
        className="table-wrap contract-list"
        aria-label="묶음의 계약"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 모바일 폭에서도 키보드로 가로 표를 스크롤할 수 있어야 한다.
        tabIndex={0}
      >
        <table>
          <caption>사번 순서 · {rows.length}명</caption>
          <thead>
            <tr>
              <th scope="col">직원</th>
              <th scope="col">상태</th>
              <th scope="col">직원 안내 메일</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td className="nowrap">
                  <a href={`/econtract/${row.id}`}>{personLabel(row.employeeName, row.empNo)}</a>
                </td>
                <td>
                  <span className={`badge ${TONES[row.status]}`}>{STATUS_NAMES[row.status]}</span>
                  {isWaiting(row.status) && !row.partiesOk && (
                    <span className="badge danger">서명자 확인 필요</span>
                  )}
                  {row.revision > 1 && <span className="badge">따로 진행</span>}
                </td>
                <td>{row.mail ? MAIL_RESULTS[row.mail] : "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {waiting.length > 0 && !ready && (
        <SecondFactorGate state={data.factor} purpose="메일을 다시 보내거나 요청을 취소하려면" />
      )}
      {waiting.length > 0 && ready && (
        <RecallBatch id={data.id} count={waiting.length} solo={solo} />
      )}
    </>
  );
}
