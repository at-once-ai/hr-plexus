import { getDb } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { layoutDiagram } from "@/lib/org-diagram";
import { orgDisplayInput } from "@/lib/org-diagram-view";
import { todayOf, withSession } from "@/modules/auth";
import { BEGINNING, dataStartDate, type OrgDisplayNode, orgDisplayAsOf } from "@/modules/core-hr";
import { OrgCanvas } from "../../../org-canvas";
import { OrgViewSelect } from "../../../org-view-select";
import { loadShell } from "../../shell";

export const dynamic = "force-dynamic";
export const metadata = { title: "조직도 · HR 플랫폼" };

function Node({
  node,
  date,
  peopleOrgIds,
}: {
  node: OrgDisplayNode;
  date: string;
  peopleOrgIds: string[];
}) {
  return (
    <li>
      <div className="org-node">
        <span>
          <code>{node.code}</code> <strong>{node.name}</strong>
          {node.unit && <span className="muted"> · {node.unit}</span>}
          {node.kind === "temporary" && <span className="badge info">한시</span>}
        </span>
        <span className="org-count">
          {peopleOrgIds.includes(node.id) ? (
            <a href={`/hr/employees?${new URLSearchParams({ org: node.id, date })}`}>
              {node.headcount}명
            </a>
          ) : (
            `${node.headcount}명`
          )}
        </span>
      </div>
      {node.people && (
        <p className="org-people-list">
          {node.people.length
            ? node.people
                .map(
                  (person) =>
                    `${person.name} · ${person.duty ?? "직책 미지정"}${person.concurrent ? " (겸직)" : ""}`,
                )
                .join("\n")
            : "소속 구성원 없음"}
        </p>
      )}
      {node.children.length > 0 && (
        <ul className="org-tree">
          {node.children.map((child) => (
            <Node key={child.id} node={child} date={date} peopleOrgIds={peopleOrgIds} />
          ))}
        </ul>
      )}
    </li>
  );
}

export default async function OrgPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; view?: string }>;
}) {
  const shell = await loadShell();
  const q = await searchParams;
  if (q.date && !isCalendarDate(q.date))
    return (
      <main className="page">
        <h1>조회 날짜 확인</h1>
        <p className="alert">달력에 있는 날짜를 입력하세요.</p>
      </main>
    );
  const data = await withSession(getDb(), shell.session, async (tx) => {
    const today = await todayOf(tx);
    const date = q.date || today;
    const dataFrom = (await dataStartDate(tx)) ?? BEGINNING;
    const display = date < dataFrom ? null : await orgDisplayAsOf(tx, date, q.view === "people");
    return { today, date, dataFrom, display };
  });
  const display = data.display;
  const view = display?.showPeople ? "people" : "basic";
  const peopleOrgIds = shell.seesPeople ? (display?.peopleOrgIds ?? []) : [];
  return (
    <main className="page wide">
      <div className="page-head">
        <div>
          <h1>조직도</h1>
          <p className="muted">
            기본은 모든 직원에게 조직별 인원수를 표시합니다. 허용된 역할은 이름·직책이 포함된 상세
            버전을 선택할 수 있습니다.
          </p>
        </div>
      </div>
      <form className="filters" method="get">
        <label>
          기준일
          <input type="date" name="date" defaultValue={data.date} />
        </label>
        <OrgViewSelect
          canShowPeople={display?.canShowPeople ?? false}
          showPeople={view === "people"}
        />
        <button type="submit">보기</button>
        {data.date !== data.today && (
          <a className="btn secondary" href={`/hr/org?${new URLSearchParams({ view })}`}>
            오늘로
          </a>
        )}
        <a
          className="btn secondary"
          href={`/org-print?${new URLSearchParams({ date: data.date, view })}`}
        >
          도식 출력·PDF·PNG 저장
        </a>
      </form>
      {q.view === "people" && display && !display.canShowPeople && (
        <p className="notice" role="status">
          상세 조직도를 볼 권한이 없어 인원수가 표시된 기본 버전을 보여드립니다.
        </p>
      )}
      {data.date > data.today && (
        <p className="notice">
          미래 날짜입니다. 확정된 예정 발령만 반영하고 승인대기 건은 반영하지 않습니다.
        </p>
      )}
      {!display ? (
        <p className="alert warning">
          기준일에는 조회할 데이터가 없습니다. {data.dataFrom}부터 조회할 수 있습니다.
        </p>
      ) : (
        <>
          <OrgCanvas
            diagram={layoutDiagram(orgDisplayInput(display.chart))}
            rootId={display.chart.id}
            date={data.date}
            peopleOrgIds={peopleOrgIds}
            view={view}
          />
          <details className="workspace-help org-hierarchy-view">
            <summary>계층 목록으로 보기</summary>
            <p className="muted">
              전체 {display.chart.totalHeadcount}명 ·{" "}
              {view === "people" ? "이름·직책 포함" : "기본 조직도"}
            </p>
            <ul className="org-tree root">
              <Node node={display.chart} date={data.date} peopleOrgIds={peopleOrgIds} />
            </ul>
          </details>
        </>
      )}
    </main>
  );
}
