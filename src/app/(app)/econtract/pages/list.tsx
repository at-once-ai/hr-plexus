import { redirect } from "next/navigation";
import { hasOption } from "@/lib/input";
import { contractViews } from "@/modules/econtract";
import {
  type Area,
  BASE,
  isSoloTemplate,
  personLabel,
  STATUS_NAMES,
  statusName,
  templateLabel,
} from "@/modules/econtract/client";
import { loadShell } from "../../shell";
import { mayUse } from "../area";
import { VerifyPdf } from "../document-panel";
import { StatusBadge } from "../status";
import { contractView } from "../view";

export async function ContractsView({
  area,
  searchParams,
}: {
  area: Area;
  searchParams: Promise<{ q?: string; status?: string; page?: string }>;
}) {
  const shell = await loadShell();
  if (!shell.modules.includes("econtract")) return null;
  if (!mayUse(shell, area)) redirect("/econtract/received");
  const base = BASE[area];
  const business = area === "business";
  const params = await searchParams;
  const status = hasOption(STATUS_NAMES, params.status) ? params.status : undefined;
  const query = String(params.q ?? "").slice(0, 100);
  const page = Math.max(1, Math.min(1000, Number.parseInt(String(params.page ?? "1"), 10) || 1));
  const { data, error } = await contractView(shell.session, (tx) =>
    contractViews.list(tx, { area, status, query, page }),
  );
  if (!data) return <p className="alert danger">{error}</p>;
  const link = (number: number) => {
    const p = new URLSearchParams({ page: String(number) });
    if (status) p.set("status", status);
    if (query) p.set("q", query);
    return `${base}?${p}`;
  };
  return (
    <>
      <div className="workspace-section-head">
        <div>
          <h2>계약 목록</h2>
          <p className="muted">
            {!business
              ? "현재 권한 범위 안의 직원 계약과, 전사 HR이거나 내가 쓴 외부인 계약이 보입니다."
              : shell.business === "manager"
                ? "업무 계약 전체가 보입니다. HR 계약은 여기에 나오지 않습니다."
                : "내가 쓴 업무 계약만 보입니다."}
          </p>
        </div>
        <div className="workspace-actions">
          {!business && (
            <a className="btn secondary" href="/econtract/bulk">
              여러 명 한 번에 등록
            </a>
          )}
          <a className="btn" href={`${base}/new`}>
            새 계약 쓰기
          </a>
        </div>
      </div>
      <form className="filters" method="get">
        <label>
          {business ? "상대방 이름" : "상대방 이름·사번"}
          <input type="search" name="q" defaultValue={query} maxLength={100} />
        </label>
        <label>
          상태
          <select name="status" defaultValue={status ?? ""}>
            <option value="">전체</option>
            {(Object.keys(STATUS_NAMES) as (keyof typeof STATUS_NAMES)[]).map((value) => (
              <option key={value} value={value}>
                {statusName(value, business)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">조회</button>
      </form>
      <section
        className="table-wrap contract-list"
        aria-label="계약 목록"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 모바일 폭에서도 키보드로 가로 표를 스크롤할 수 있어야 한다.
        tabIndex={0}
      >
        <table>
          <caption>최근에 만든 순서 · {data.page}쪽</caption>
          <thead>
            <tr>
              <th scope="col">계약 상대</th>
              <th scope="col">종류</th>
              <th scope="col">상태</th>
              <th scope="col">회사 서명자</th>
              <th scope="col">만든 날</th>
              <th scope="col">서명 기한</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  {status || query ? "조건에 맞는 계약이 없습니다." : "아직 만든 계약이 없습니다."}
                </td>
              </tr>
            )}
            {data.rows.map((row) => (
              <tr key={row.id}>
                <td className="nowrap">
                  <a href={`${base}/${row.id}`}>{personLabel(row.employeeName, row.empNo)}</a>
                  {!business && !row.empNo && <span className="badge">외부</span>}
                </td>
                <td className="nowrap">{templateLabel(row.template)}</td>
                <td>
                  <StatusBadge contract={row} />
                </td>
                <td className="nowrap">
                  {isSoloTemplate(row.template)
                    ? "직원 단독"
                    : personLabel(row.signerName, row.signerEmpNo) || "확인 필요"}
                </td>
                <td className="nowrap">{row.createdOn}</td>
                <td className="nowrap">{row.dueOn ?? "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <nav className="pager" aria-label="쪽 넘기기">
        {data.page > 1 && <a href={link(data.page - 1)}>← 이전</a>}
        {data.more && <a href={link(data.page + 1)}>다음 →</a>}
      </nav>
      <VerifyPdf />
    </>
  );
}
