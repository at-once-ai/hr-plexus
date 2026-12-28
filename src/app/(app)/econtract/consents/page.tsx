import { redirect } from "next/navigation";
import { hasOption } from "@/lib/input";
import { contractConsents } from "@/modules/econtract";
import {
  CONSENT_STATE_NAMES,
  CONSENT_STATE_TONES,
  CONSENT_WITHDRAWAL_HR_NOTICE,
  type ConsentKindFilter,
  type ConsentState,
  personLabel,
  templateLabel,
  WITHDRAWAL_STATUS_NAMES,
} from "@/modules/econtract/client";
import { formatAt, loadShell } from "../../shell";
import { contractView, PRIVATE_META } from "../view";

export const metadata = { title: "동의 현황 · HR 플랫폼", ...PRIVATE_META };

const KIND_OPTIONS: Record<ConsentKindFilter, string> = {
  "privacy-consent": "개인정보 수집·이용 동의서",
  "performance-db-consent": "성과 DB 수집 동의서",
};

export default async function ConsentsPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; state?: string; q?: string; page?: string }>;
}) {
  const shell = await loadShell();
  if (!shell.modules.includes("econtract")) return null;
  if (!shell.hr) redirect("/econtract/received");
  const params = await searchParams;
  const kind = hasOption(KIND_OPTIONS, params.kind) ? params.kind : undefined;
  const state = hasOption(CONSENT_STATE_NAMES, params.state) ? params.state : undefined;
  const query = String(params.q ?? "").slice(0, 100);
  const page = Math.max(1, Math.min(1000, Number.parseInt(String(params.page ?? "1"), 10) || 1));

  const { data, error } = await contractView(shell.session, async (tx) => ({
    counts: await contractConsents.counts(tx),
    list: await contractConsents.list(tx, { kind, state, query, page }),
  }));
  if (!data) return <p className="alert danger">{error}</p>;

  const { counts, list } = data;
  const summaryLink = (targetState: ConsentState | "") =>
    targetState ? `/econtract/consents?state=${targetState}` : "/econtract/consents";
  const pageLink = (nextPage: number) => {
    const p = new URLSearchParams();
    if (kind) p.set("kind", kind);
    if (state) p.set("state", state);
    if (query) p.set("q", query);
    if (nextPage > 1) p.set("page", String(nextPage));
    const qs = p.toString();
    return qs ? `/econtract/consents?${qs}` : "/econtract/consents";
  };

  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>동의 현황</h2>
          <p className="muted">
            권한 범위 안 직원의 개인정보 수집·이용 동의서와 성과 DB 수집 동의서 현황입니다.
          </p>
        </div>
        <div className="workspace-actions">
          <a className="btn secondary" href="/econtract/bulk">
            일괄 등록
          </a>
          <a className="btn" href="/econtract/new">
            새 동의서 쓰기
          </a>
        </div>
      </div>

      <p className="alert">{CONSENT_WITHDRAWAL_HR_NOTICE}</p>

      {counts.withdrawalRequested > 0 && (
        <p className="alert danger">
          <strong>처리가 필요한 동의 철회 요청이 {counts.withdrawalRequested}건 있습니다.</strong>{" "}
          아래 목록에서 문서를 열어 수집 중지·파기 또는 법령 보관 처리를 완료하세요.
        </p>
      )}

      <section className="panel" aria-label="동의 현황 요약">
        <dl className="workspace-facts">
          <div>
            <dt>전체</dt>
            <dd>
              <a href={summaryLink("")}>{counts.total}건</a>
            </dd>
          </div>
          <div>
            <dt>철회 요청 (처리 필요)</dt>
            <dd>
              <a href={summaryLink("withdrawal_requested")}>
                <strong>{counts.withdrawalRequested}건</strong>
              </a>
            </dd>
          </div>
          <div>
            <dt>동의</dt>
            <dd>
              <a href={summaryLink("agreed")}>{counts.agreed}건</a>
            </dd>
          </div>
          <div>
            <dt>미동의</dt>
            <dd>
              <a href={summaryLink("declined")}>{counts.declined}건</a>
            </dd>
          </div>
          <div>
            <dt>응답 전</dt>
            <dd>
              <a href={summaryLink("pending")}>{counts.pending}건</a>
            </dd>
          </div>
          <div>
            <dt>철회 완료</dt>
            <dd>
              <a href={summaryLink("withdrawn")}>{counts.withdrawn}건</a>
            </dd>
          </div>
        </dl>
      </section>

      <form className="filters" method="get">
        <label>
          동의서 종류
          <select name="kind" defaultValue={kind ?? ""}>
            <option value="">전체</option>
            {(Object.keys(KIND_OPTIONS) as ConsentKindFilter[]).map((value) => (
              <option key={value} value={value}>
                {KIND_OPTIONS[value]}
              </option>
            ))}
          </select>
        </label>
        <label>
          상태
          <select name="state" defaultValue={state ?? ""}>
            <option value="">전체</option>
            {(Object.keys(CONSENT_STATE_NAMES) as ConsentState[]).map((value) => (
              <option key={value} value={value}>
                {CONSENT_STATE_NAMES[value]}
              </option>
            ))}
          </select>
        </label>
        <label>
          직원 이름·사번
          <input type="search" name="q" defaultValue={query} maxLength={100} />
        </label>
        <button type="submit">조회</button>
      </form>

      <section
        className="table-wrap contract-list"
        aria-label="동의 현황 목록"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 모바일 폭에서도 키보드로 가로 표를 스크롤할 수 있어야 한다.
        tabIndex={0}
      >
        <table>
          <caption>처리 필요 우선 · 최근 순 · {list.page}쪽</caption>
          <thead>
            <tr>
              <th scope="col">직원</th>
              <th scope="col">동의서</th>
              <th scope="col">상태</th>
              <th scope="col">작성·완료일</th>
              <th scope="col">철회 요청·처리</th>
            </tr>
          </thead>
          <tbody>
            {list.rows.length === 0 && (
              <tr>
                <td colSpan={5} className="empty">
                  {kind || state || query
                    ? "조건에 맞는 동의서가 없습니다."
                    : "아직 작성된 동의서가 없습니다."}
                </td>
              </tr>
            )}
            {list.rows.map((row) => (
              <tr key={row.id}>
                <td className="nowrap">
                  <a href={`/econtract/${row.id}`}>{personLabel(row.employeeName, row.empNo)}</a>
                </td>
                <td className="nowrap">{templateLabel(row.template)}</td>
                <td>
                  <span className={`badge ${CONSENT_STATE_TONES[row.state]}`}>
                    {CONSENT_STATE_NAMES[row.state]}
                  </span>
                  {row.withdrawalStatus && row.withdrawalStatus !== "requested" && (
                    <>
                      {" "}
                      <span className="muted">{WITHDRAWAL_STATUS_NAMES[row.withdrawalStatus]}</span>
                    </>
                  )}
                </td>
                <td className="nowrap">
                  {row.completedOn
                    ? `${row.completedOn} 완료`
                    : row.dueOn
                      ? `${row.createdOn} 작성 (기한 ${row.dueOn})`
                      : `${row.createdOn} 작성`}
                </td>
                <td className="nowrap">
                  {row.resolvedWithdrawalAt
                    ? `처리 ${formatAt(row.resolvedWithdrawalAt, shell.timezone)}`
                    : row.requestedWithdrawalAt
                      ? `요청 ${formatAt(row.requestedWithdrawalAt, shell.timezone)}`
                      : "-"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <nav className="pager" aria-label="쪽 넘기기">
        {list.page > 1 && <a href={pageLink(list.page - 1)}>← 이전</a>}
        {list.more && <a href={pageLink(list.page + 1)}>다음 →</a>}
      </nav>
    </>
  );
}
