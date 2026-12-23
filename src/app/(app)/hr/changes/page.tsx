import { getDb } from "@/db/client";
import { hasOption } from "@/lib/input";
import { AccessDeniedError, withSession } from "@/modules/auth";
import { CHANGE_STATUS_LABELS, listChanges } from "@/modules/core-hr";
import { formatAt, loadShell } from "../../shell";
import { STATUS_TONE } from "../options";

export const dynamic = "force-dynamic";
export const metadata = { title: "발령 · HR 플랫폼" };

// 발령 목록(1-2 E6·E7): 입사·인사 발령·조직 변경. HR 담당자만.
export default async function ChangesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string }>;
}) {
  const shell = await loadShell();
  const q = await searchParams;
  const status = hasOption(CHANGE_STATUS_LABELS, q.status) ? q.status : "pending";
  const page = Math.max(1, Math.min(1000, Number.parseInt(q.page ?? "1", 10) || 1));
  const data = await withSession(getDb(), shell.session, (tx) =>
    listChanges(tx, { status: status === "all" ? undefined : status, page }),
  ).catch((error: unknown) => {
    if (error instanceof AccessDeniedError) return null;
    throw error;
  });
  if (!data) {
    return (
      <main className="page">
        <h1>발령</h1>
        <p>HR 담당자만 볼 수 있는 화면입니다.</p>
      </main>
    );
  }
  const tabs = [
    ["pending", `승인대기 (${data.pendingCount})`],
    ["confirmed", "확정"],
    ["rejected", "반려"],
    ["cancelled", "취소"],
  ] as const;
  return (
    <main className="page wide">
      <div className="page-head">
        <div>
          <h1>발령</h1>
          <p className="muted">
            입사·인사 발령·조직 변경을 작성하고 확정합니다. 확정된 발령만 조회에 반영됩니다.
          </p>
        </div>
        <a className="btn" href="/hr/changes/new">
          새 발령
        </a>
      </div>
      {q.status && !hasOption(CHANGE_STATUS_LABELS, q.status) && (
        <p className="alert">발령 상태를 다시 선택하세요.</p>
      )}
      <nav className="workspace-tabs" aria-label="상태">
        {tabs.map(([key, label]) => (
          <a
            key={key}
            href={`/hr/changes?status=${key}`}
            aria-current={status === key ? "page" : undefined}
          >
            {label}
          </a>
        ))}
      </nav>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">효력일</th>
              <th scope="col">제목</th>
              <th scope="col">종류</th>
              <th scope="col" className="num">
                사원
              </th>
              <th scope="col" className="num">
                조직
              </th>
              <th scope="col">상태</th>
              <th scope="col">작성</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  해당하는 발령이 없습니다.
                </td>
              </tr>
            )}
            {data.rows.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">{r.effectiveDate}</td>
                <td>
                  <a href={`/hr/changes/${r.id}`}>{r.title || r.kindLabel}</a>
                </td>
                <td>{r.kindLabel}</td>
                <td className="num">{r.employeeCount}</td>
                <td className="num">{r.orgCount}</td>
                <td>
                  <span className={`badge ${STATUS_TONE[r.status] ?? ""}`}>{r.statusLabel}</span>
                </td>
                <td className="muted">
                  {r.createdByEmail ?? "시스템"} ·{" "}
                  {formatAt(r.createdAt, shell.timezone).slice(0, 10)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <nav className="pager" aria-label="쪽 넘기기">
        {data.page > 1 && <a href={`/hr/changes?status=${status}&page=${data.page - 1}`}>← 이전</a>}
        {data.hasMore && <a href={`/hr/changes?status=${status}&page=${data.page + 1}`}>다음 →</a>}
      </nav>
    </main>
  );
}
