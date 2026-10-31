import { getDb } from "@/db/client";
import { hasPermission, withSession } from "@/modules/auth";
import { migrationResult, type ResultOrg } from "@/modules/migration";
import { requireSession } from "../../session";

export const dynamic = "force-dynamic";
export const metadata = { title: "이관 결과 확인 · HR 플랫폼" };

// 이관 결과 확인 화면(PRD 14.4-12 v1.15). 날짜별 조직도와 인원을 보여준다(개인정보 없음).
// 이관 확인용 최소 화면이며 1단계 조직도 화면을 대신하지 않는다.

function OrgTree({ node }: { node: ResultOrg }) {
  return (
    <li>
      <span className="org-line">
        <code>{node.code}</code> <strong>{node.name}</strong>
        {node.unit && <span className="muted"> ({node.unit})</span>}
        {node.gone && <span className="tag">현재 없음</span>}{" "}
        <span className="muted">
          {node.headcount}명{node.leaveCount > 0 && ` · 휴직 ${node.leaveCount}`}
          {node.concurrentCount > 0 && ` · 겸직 ${node.concurrentCount}`}
        </span>
      </span>
      {node.children.length > 0 && (
        <ul className="org-tree">
          {node.children.map((child) => (
            <OrgTree key={child.code} node={child} />
          ))}
        </ul>
      )}
    </li>
  );
}

export default async function ResultPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  const session = await requireSession();
  const { date } = await searchParams;
  const data = await withSession(getDb(), session, async (tx) => {
    const admin = await hasPermission(tx, "admin");
    const hrAll = await hasPermission(tx, "hr.all");
    if (!admin && !hrAll) return null;
    return { admin, hrAll, view: await migrationResult(tx, date) };
  });
  return (
    <main className="card wide">
      <p className="muted">
        <a href="/">← 처음으로</a>
        {data?.admin && (
          <>
            {" "}
            · <a href="/migration">데이터 이관</a>
          </>
        )}
        {data?.hrAll && (
          <>
            {" "}
            · <a href="/migration/history">과거 이력 이관</a>
          </>
        )}{" "}
        · <a href="/migration/guide">이관 가이드</a>
      </p>
      <h1>이관 결과 확인</h1>
      {!data && <p>시스템 관리자와 전사 범위 HR 담당자만 볼 수 있습니다.</p>}
      {data && (
        <>
          <p>
            날짜를 고르면 그날의 조직도와 인원을 보여줍니다. 이관한 내용이 맞는지 확인하는
            화면입니다(사원 이름은 보여주지 않습니다).
            {data.view.baseDate && ` 이관 기준일은 ${data.view.baseDate}입니다.`}
            {data.view.dataFrom && ` ${data.view.dataFrom}부터 조회할 수 있습니다.`}
          </p>
          <form method="get" className="row">
            <label htmlFor="date">조회 날짜</label>
            <input id="date" name="date" type="date" defaultValue={data.view.date} />
            <button type="submit">조회</button>
          </form>
          {!data.view.dataFrom && <p className="notice">아직 이관한 데이터가 없습니다.</p>}
          {data.view.dataFrom && !data.view.root && (
            <p className="notice" role="status">
              {data.view.date}: 이관 전 데이터 없음
            </p>
          )}
          {data.view.root && data.view.totals && (
            <section aria-live="polite">
              <h2>
                {data.view.date} 기준: 재직 {data.view.totals.employees}명(그중 휴직{" "}
                {data.view.totals.onLeave}명), 조직 {data.view.totals.orgs}개
              </h2>
              <ul className="org-tree">
                <OrgTree node={data.view.root} />
              </ul>
            </section>
          )}
        </>
      )}
    </main>
  );
}
