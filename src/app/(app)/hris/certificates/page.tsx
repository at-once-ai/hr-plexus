import Link from "next/link";
import { CERTIFICATE_KINDS, certificateService } from "@/modules/hris/certificates";
import { formatAt, loadShell } from "../../shell";
import { cardView, UNAVAILABLE } from "../view";
import { CertificateForm } from "./forms";

export default async function CertificatesPage({
  searchParams,
}: {
  searchParams: Promise<{
    employee?: string;
    page?: string;
    scope?: string;
    kind?: string;
    status?: string;
    from?: string;
    to?: string;
  }>;
}) {
  const shell = await loadShell();
  const query = await searchParams;
  const people = shell.hr ? await cardView((tx) => certificateService.targets(tx)) : null;
  const employee = shell.hr ? (query.employee ?? shell.employeeId ?? "") : (shell.employeeId ?? "");
  const mine = query.scope === "mine" || !shell.hr;
  const data = await cardView((tx) =>
    certificateService.list(tx, {
      page: Number(query.page ?? 1),
      employee: mine
        ? (shell.employeeId ?? "00000000-0000-0000-0000-000000000000")
        : query.employee,
      kind: query.kind,
      status: query.status,
      from: query.from,
      to: query.to,
    }),
  );
  if (!data) return <p className="alert">{UNAVAILABLE}</p>;
  return (
    <>
      <section className="panel">
        <div className="workspace-section-head">
          <div>
            <h2>증명서 발급</h2>
            <p className="muted">
              내용을 미리 본 뒤 발급합니다. 퇴사자는 담당 HR이 본인 요청을 확인하고 경력 증명서를
              대신 발급합니다.
            </p>
          </div>
          {shell.hrAll && (
            <Link className="btn secondary" href="/hris/certificates/issuer">
              발급기관·직인 설정
            </Link>
          )}
        </div>
        <CertificateForm
          employee={employee}
          people={people?.rows ?? []}
          own={shell.employeeId}
          hr={shell.hr}
          more={people?.more ?? false}
        />
      </section>
      <section className="panel">
        <h2>{mine ? "내 발급 대장" : "담당 발급 대장"}</h2>
        <p className="inline-row">
          {shell.hr && (
            <Link href={mine ? "/hris/certificates" : "/hris/certificates?scope=mine"}>
              {mine ? "담당 발급 대장 보기" : "내 발급 대장 보기"}
            </Link>
          )}
          <Link href="/certificate-verify">증명서 진위 확인</Link>
        </p>
        <form className="filters">
          <input name="scope" type="hidden" value={mine ? "mine" : "all"} />
          {!mine && query.employee && (
            <input name="employee" type="hidden" value={query.employee} />
          )}
          <label>
            종류
            <select name="kind" defaultValue={query.kind ?? ""}>
              <option value="">전체</option>
              {Object.entries(CERTIFICATE_KINDS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            상태
            <select name="status" defaultValue={query.status ?? ""}>
              <option value="">전체</option>
              <option value="issued">유효</option>
              <option value="revoked">취소</option>
            </select>
          </label>
          <label>
            시작일
            <input type="date" name="from" defaultValue={query.from} />
          </label>
          <label>
            종료일
            <input type="date" name="to" defaultValue={query.to} />
          </label>
          <button type="submit">검색</button>
        </form>
        {data.rows.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>발급일시</th>
                  <th>사원</th>
                  <th>종류</th>
                  <th>상태</th>
                  <th>발급자</th>
                  <th>발급번호</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.id}>
                    <td className="nowrap">
                      {formatAt(row.issuedAt, shell.timezone).slice(0, 16)}
                    </td>
                    <td>{row.employeeName}</td>
                    <td className="nowrap">
                      <Link href={`/hris/certificates/${row.id}`}>
                        {CERTIFICATE_KINDS[row.kind]}
                      </Link>
                    </td>
                    <td>
                      <span className={row.status === "issued" ? "badge success" : "badge"}>
                        {row.status === "issued" ? "유효" : "취소"}
                      </span>
                    </td>
                    <td>{row.issuerName}</td>
                    <td className="detail">{row.id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">조건에 맞는 발급 내역이 없습니다.</p>
        )}
        <nav className="pager" aria-label="발급 대장 쪽">
          {data.page > 1 && (
            <Link
              href={`?${new URLSearchParams({ ...query, page: String(data.page - 1) } as Record<string, string>)}`}
            >
              이전
            </Link>
          )}
          {data.more && (
            <Link
              href={`?${new URLSearchParams({ ...query, page: String(data.page + 1) } as Record<string, string>)}`}
            >
              다음
            </Link>
          )}
        </nav>
      </section>
    </>
  );
}
