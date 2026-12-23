import { getDb } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { layoutDiagram } from "@/lib/org-diagram";
import { orgDiagramInput } from "@/lib/org-diagram-view";
import { todayOf, withSession } from "@/modules/auth";
import { flattenOrgChart, migrationInfo, type OrgNode, orgChartAsOf } from "@/modules/core-hr";
import { OrgCanvas } from "../../../org-canvas";
import { loadShell } from "../../shell";

export const dynamic = "force-dynamic";
export const metadata = { title: "조직도 · HR 플랫폼" };

function Node({ node, date }: { node: OrgNode; date: string }) {
  const people = `/hr/employees?org=${node.id}&date=${date}`;
  return (
    <li>
      <div className="org-node">
        <span>
          <code>{node.code}</code> <strong>{node.name}</strong>
          {node.unit && <span className="muted"> · {node.unit.name}</span>}
          {node.kind === "temporary" && <span className="badge info">한시</span>}
        </span>
        <span className="muted">
          {node.leaders.length > 0
            ? `조직장 ${node.leaders.map((l) => l.name + (l.concurrent ? "(겸직)" : "")).join(", ")}`
            : node.leaderVacant && !node.isRoot
              ? "조직장 공석"
              : ""}
        </span>
        <span className="org-count">
          {node.headcount === null ? (
            <span className="muted">인원 비공개</span>
          ) : (
            <a href={people}>
              {node.headcount}명{node.leaveCount ? ` · 휴직 ${node.leaveCount}` : ""}
            </a>
          )}
        </span>
      </div>
      {node.children.length > 0 && (
        <ul className="org-tree">
          {node.children.map((child) => (
            <Node key={child.id} node={child} date={date} />
          ))}
        </ul>
      )}
    </li>
  );
}

// 날짜별 조직도·인원(1-2 E4). 권한·공개 범위는 0-3 규칙 그대로(범위 밖 인원은 숨김).
export default async function OrgPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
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
    const migrated = await migrationInfo(tx);
    const chart = await orgChartAsOf(tx, date);
    return { today, date, chart, baseDate: migrated?.baseDate ?? null };
  });
  const beforeData = data.baseDate && data.date < data.baseDate;
  return (
    <main className="page wide">
      <div className="page-head">
        <div>
          <h1>조직도</h1>
          <p className="muted">
            날짜를 고르면 그날의 조직과 인원을 봅니다. 미래 날짜는 확정된 예정 발령까지 반영합니다.
          </p>
        </div>
      </div>
      <form className="filters" method="get">
        <label>
          기준일
          <input type="date" name="date" defaultValue={data.date} />
        </label>
        <button type="submit">보기</button>
        {data.date !== data.today && (
          <a className="btn secondary" href="/hr/org">
            오늘로
          </a>
        )}
        <a className="btn secondary" href={`/org-print?date=${data.date}`}>
          도식 출력·PDF·PNG 저장
        </a>
      </form>
      {data.date > data.today && (
        <p className="notice">
          미래 날짜입니다. 확정된 예정 발령만 반영하고 승인대기 건은 반영하지 않습니다.
        </p>
      )}
      {beforeData && (
        <p className="alert warning">
          이관 기준일({data.baseDate}) 이전입니다. 이관 전 데이터는 없습니다(과거 이력을 올리면
          보입니다).
        </p>
      )}
      {!beforeData && (
        <OrgCanvas
          diagram={layoutDiagram(orgDiagramInput(data.chart))}
          rootId={data.chart.id}
          date={data.date}
          peopleOrgIds={flattenOrgChart(data.chart)
            .filter((node) => node.headcount !== null)
            .map((node) => node.id)}
        />
      )}
      <details className="workspace-help org-hierarchy-view" open={Boolean(beforeData)}>
        <summary>계층 목록으로 보기</summary>
        <p className="muted">
          전체{" "}
          {data.chart.totalHeadcount === null
            ? "인원 일부 비공개"
            : `${data.chart.totalHeadcount}명`}
        </p>
        <ul className="org-tree root">
          <Node node={data.chart} date={data.date} />
        </ul>
      </details>
    </main>
  );
}
