import { ContractSigning } from "@/modules/econtract";
import { PARTY_NAMES, templateLabel } from "@/modules/econtract/client";
import { loadShell } from "../../shell";
import { VerifyPdf } from "../document-panel";
import { ReceivedBadge } from "../status";
import { contractView, PRIVATE_META } from "../view";

export const metadata = { title: "받은 계약 · HR 플랫폼", ...PRIVATE_META };

export default async function ReceivedPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; declined?: string }>;
}) {
  const shell = await loadShell();
  if (!shell.modules.includes("econtract")) return null;
  const params = await searchParams;
  const page = Math.max(1, Math.min(1000, Number.parseInt(String(params.page ?? "1"), 10) || 1));
  const { data, error } = await contractView(shell.session, async (tx) => ({
    ...(await new ContractSigning().list(tx, page)),
    batches: page === 1 ? await new ContractSigning().batches(tx) : [],
  }));
  if (!data) return <p className="alert danger">{error}</p>;
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>받은 계약</h2>
          <p className="muted">
            내가 서명할 계약과 완료된 내 계약을 모아 둔 문서함입니다. 거절하거나 취소된 요청은
            사라집니다.
          </p>
        </div>
      </div>
      {params.declined && (
        <p className="alert success" role="status">
          서명을 거절했습니다. 적은 사유는 HR 담당자가 확인합니다.
        </p>
      )}
      {data.batches.length > 0 && (
        <section className="alert" aria-labelledby="batches-title">
          <h3 id="batches-title">한 번에 서명할 계약 묶음</h3>
          <ul>
            {data.batches.map((batch) => (
              <li key={batch.id}>
                <a href={`/econtract/received/batch/${batch.id}`}>
                  {templateLabel(batch.template)} 묶음 확인하고 서명하기
                </a>{" "}
                · 서명 대기 {batch.waiting}건 · {batch.requestedOn} 요청 · 기한 {batch.dueOn}
              </li>
            ))}
          </ul>
          <p className="hint">아래 목록에서 하나씩 열어 서명하거나 거절할 수도 있습니다.</p>
        </section>
      )}
      <section
        className="table-wrap contract-list"
        aria-label="받은 계약"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 모바일 폭에서도 키보드로 가로 표를 스크롤할 수 있어야 한다.
        tabIndex={0}
      >
        <table>
          <caption>최근에 요청된 순서 · {data.page}쪽</caption>
          <thead>
            <tr>
              <th scope="col">계약</th>
              <th scope="col">계약 상대</th>
              <th scope="col">상태</th>
              <th scope="col">내 역할</th>
              <th scope="col">요청한 날</th>
              <th scope="col">서명 기한</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  받은 계약이 없습니다.
                </td>
              </tr>
            )}
            {data.rows.map((row) => (
              <tr key={row.id}>
                <td className="nowrap">
                  <a href={`/econtract/received/${row.id}`}>{templateLabel(row.template)}</a>
                </td>
                <td className="nowrap">
                  {row.employeeName}
                  {row.external && <span className="badge">외부</span>}
                </td>
                <td>
                  <ReceivedBadge contract={row} />
                </td>
                <td className="nowrap">{PARTY_NAMES[row.party]} 서명자</td>
                <td className="nowrap">{row.requestedOn}</td>
                <td className="nowrap">{row.dueOn}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <nav className="pager" aria-label="쪽 넘기기">
        {data.page > 1 && <a href={`/econtract/received?page=${data.page - 1}`}>← 이전</a>}
        {data.more && <a href={`/econtract/received?page=${data.page + 1}`}>다음 →</a>}
      </nav>
      <VerifyPdf />
    </>
  );
}
