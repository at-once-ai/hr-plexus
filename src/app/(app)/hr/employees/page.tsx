import { getDb } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { todayOf, withSession } from "@/modules/auth";
import { employeeList } from "@/modules/core-hr";
import { loadShell } from "../../shell";
import { STATUS_LABELS, STATUS_TONES } from "../options";

export const dynamic = "force-dynamic";
export const metadata = { title: "사원 · HR 플랫폼" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Search = { date?: string; org?: string; status?: string; q?: string; page?: string };

// 사원 목록(1-2 E5): 날짜 기준, 조직(하위 포함)·상태·검색, 50명씩. 범위 밖 사원은 나오지 않는다.
export default async function EmployeesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const shell = await loadShell();
  const q = await searchParams;
  if (q.date && !isCalendarDate(q.date)) {
    return (
      <main className="page">
        <h1>조회 날짜 확인</h1>
        <p className="alert">달력에 있는 날짜를 입력하세요.</p>
      </main>
    );
  }
  const data = await withSession(getDb(), shell.session, async (tx) => {
    const today = await todayOf(tx);
    const date = q.date && isCalendarDate(q.date) ? q.date : today;
    const status = q.status === "active" || q.status === "leave" ? q.status : undefined;
    const org = q.org && UUID.test(q.org) ? q.org : undefined;
    const search = (q.q ?? "").slice(0, 100);
    const page = Math.max(1, Math.min(1000, Number.parseInt(q.page ?? "1", 10) || 1));
    const list = await employeeList(tx, { date, orgId: org, status, q: search, page });
    return { today, date, status, org, search, ...list };
  });
  const link = (page: number) => {
    const p = new URLSearchParams({ date: data.date, page: String(page) });
    if (data.org) p.set("org", data.org);
    if (data.status) p.set("status", data.status);
    if (data.search) p.set("q", data.search);
    return `/hr/employees?${p}`;
  };
  const resetLink = `/hr/employees?${new URLSearchParams({ date: data.date })}`;
  const filtered = Boolean(data.org || data.status || data.search);
  return (
    <main className="page wide">
      <div className="page-head">
        <div>
          <h1>사원</h1>
          <p className="muted">
            기준일에 재직(휴직 포함) 중인 사원입니다. 권한 범위 안의 사원만 보입니다.
          </p>
        </div>
        {shell.hr && (
          <a className="btn" href="/hr/changes/new?kind=hire">
            입사 등록
          </a>
        )}
      </div>
      <form className="filters" method="get">
        <label>
          기준일
          <input type="date" name="date" defaultValue={data.date} />
        </label>
        <label>
          조직(하위 포함)
          <select name="org" defaultValue={data.org ?? ""}>
            <option value="">전체</option>
            {data.orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          상태
          <select name="status" defaultValue={data.status ?? ""}>
            <option value="">재직·휴직</option>
            <option value="active">재직</option>
            <option value="leave">휴직</option>
          </select>
        </label>
        <label>
          이름·사번
          <input type="search" name="q" defaultValue={data.search} maxLength={100} />
        </label>
        <button type="submit">조회</button>
      </form>
      <div className="filter-summary">
        <ul className="filter-chips" aria-label="적용된 조회 조건">
          <li>기준일 {data.date}</li>
          {data.org && (
            <li>조직 {data.orgs.find((o) => o.id === data.org)?.label ?? "선택한 조직"}</li>
          )}
          {data.status && <li>상태 {STATUS_LABELS[data.status]}</li>}
          {data.search && <li>검색: {data.search}</li>}
        </ul>
        {filtered && <a href={resetLink}>조건 초기화</a>}
      </div>
      <p className="hint" id="employee-table-note">
        표가 화면보다 넓으면 표 영역을 좌우로 스크롤하세요.
      </p>
      <section
        className="table-wrap"
        aria-label="사원 조회 결과"
        aria-describedby="employee-table-note"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 모바일 폭에서도 키보드로 가로 표를 스크롤할 수 있어야 한다.
        tabIndex={0}
      >
        <table>
          <caption>
            {data.date} 기준 {data.total}명 · {data.page}쪽
          </caption>
          <thead>
            <tr>
              <th scope="col">사원</th>
              <th scope="col">소속</th>
              <th scope="col">직급</th>
              <th scope="col">직위</th>
              <th scope="col">직책</th>
              <th scope="col">입사일</th>
              <th scope="col">상태</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  조건에 맞는 사원이 없습니다.
                  <p>
                    {filtered
                      ? "검색어·조직·상태 조건을 줄이거나 초기화해 보세요."
                      : "기준일과 조회 가능한 조직 범위를 확인해 보세요."}
                  </p>
                  {filtered && <a href={resetLink}>기준일 유지하고 조건 초기화</a>}
                </td>
              </tr>
            )}
            {data.rows.map((r) => (
              <tr key={r.employeeId}>
                <td>
                  <a
                    className="workspace-person-link"
                    href={`/hr/employees/${r.employeeId}?date=${data.date}`}
                  >
                    <span className="workspace-person-initial" aria-hidden="true">
                      {r.name.slice(0, 1)}
                    </span>
                    <span>
                      <strong>{r.name}</strong>
                      <small>{r.empNo}</small>
                    </span>
                  </a>
                </td>
                <td>{r.orgPath || r.org}</td>
                <td>{r.grade}</td>
                <td>{r.position}</td>
                <td>{r.duty}</td>
                <td className="nowrap">{r.hireDate}</td>
                <td>
                  <span className={`badge ${STATUS_TONES[r.status]}`}>
                    {STATUS_LABELS[r.status]}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <nav className="pager" aria-label="쪽 넘기기">
        {data.page > 1 && <a href={link(data.page - 1)}>← 이전 50명</a>}
        {data.hasMore && <a href={link(data.page + 1)}>다음 50명 →</a>}
      </nav>
    </main>
  );
}
