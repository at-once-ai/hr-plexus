import { getDb } from "@/db/client";
import { layoutDiagram, trimDepth } from "@/lib/org-diagram";
import { orgDisplayInput } from "@/lib/org-diagram-view";
import { recordAudit, todayOf, withSession } from "@/modules/auth";
import {
  BEGINNING,
  dataStartDate,
  flattenOrgDisplay,
  getTenant,
  type OrgDisplayNode,
  orgDisplayAsOf,
} from "@/modules/core-hr";
import { OrgDiagramSvg } from "../org-diagram-svg";
import { OrgViewSelect } from "../org-view-select";
import { requireSession } from "../session";
import { isPrintDate, PAPERS, printPaper } from "./options";
import { PrintToolbar } from "./toolbar";

export const dynamic = "force-dynamic";
export const metadata = { title: "조직도 출력 · HR 플랫폼" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Search = {
  date?: string;
  root?: string;
  depth?: string;
  leader?: string;
  count?: string;
  paper?: string;
  view?: string;
};

// 조직도 도식 출력(PRD 14.7 1-2b): 위→아래 상자·선 도식, PDF(브라우저 인쇄)·PNG 저장.
// 보는 사람의 권한 범위 그대로(범위 밖 인원은 비공개), 출력 화면을 연 기록을 감사 로그에 남긴다.
export default async function OrgPrintPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await requireSession();
  const q = await searchParams;
  if (q.date !== undefined && !isPrintDate(q.date)) {
    return (
      <main className="print-page">
        <p className="alert error" role="alert">
          기준일은 실제 존재하는 날짜를 YYYY-MM-DD 형식으로 입력하세요.
        </p>
        <a className="btn secondary" href="/org-print">
          기준일 다시 선택
        </a>
      </main>
    );
  }
  const showLeader = q.leader !== "off";
  const showCount = q.count !== "off";
  const paper = printPaper(q.paper);
  const depth =
    q.depth === "all" || !q.depth ? 99 : Math.max(1, Math.min(9, Number(q.depth) || 99));

  const data = await withSession(getDb(), session, async (tx) => {
    const today = await todayOf(tx);
    const date = q.date ?? today;
    const dataFrom = (await dataStartDate(tx)) ?? BEGINNING;
    if (date < dataFrom) return { beforeData: true as const, date, dataFrom };
    const display = await orgDisplayAsOf(tx, date, q.view === "people");
    const chart = display.chart;
    const all = flattenOrgDisplay(chart);
    const root = (q.root && UUID.test(q.root) && all.find((o) => o.id === q.root)) || chart;
    const tenant = await getTenant(tx);
    await recordAudit(tx, {
      action: "view.org_chart_print",
      targetType: "org",
      targetId: root.id,
      asOf: date,
      detail: {
        depth: depth === 99 ? "all" : depth,
        paper,
        view: display.showPeople ? "people" : "basic",
      },
    });
    return {
      beforeData: false as const,
      date,
      tenantName: tenant.name,
      canShowPeople: display.canShowPeople,
      showPeople: display.showPeople,
      root,
      orgs: displayOptions(chart),
    };
  });

  if (data.beforeData) {
    return (
      <main className="print-page">
        <p className="alert warning" role="alert">
          기준일 {data.date}에는 조회할 데이터가 없습니다. {data.dataFrom}부터 조회할 수 있습니다.
        </p>
        <a className="btn secondary" href="/org-print">
          기준일 다시 선택
        </a>
      </main>
    );
  }

  const diagram = layoutDiagram(
    trimDepth(orgDisplayInput(data.root, showLeader, showCount), depth),
  );

  return (
    <main className={`print-page paper-${paper}`}>
      <form className="filters no-print" method="get">
        <OrgViewSelect canShowPeople={data.canShowPeople} showPeople={data.showPeople} />
        <label>
          기준일
          <input type="date" name="date" defaultValue={data.date} />
        </label>
        <label>
          시작 조직
          <select name="root" defaultValue={data.root.id}>
            {data.orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          표시 깊이
          <select name="depth" defaultValue={depth === 99 ? "all" : String(depth)}>
            <option value="all">전체</option>
            {[1, 2, 3, 4].map((d) => (
              <option key={d} value={d}>
                {d}단계
              </option>
            ))}
          </select>
        </label>
        <label>
          조직장 구분
          <select name="leader" defaultValue={showLeader ? "on" : "off"}>
            <option value="on">표시</option>
            <option value="off">숨김</option>
          </select>
        </label>
        <label>
          인원수
          <select name="count" defaultValue={showCount ? "on" : "off"}>
            <option value="on">표시</option>
            <option value="off">숨김</option>
          </select>
        </label>
        <label>
          용지
          <select name="paper" defaultValue={paper}>
            {Object.entries(PAPERS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="secondary">
          다시 그리기
        </button>
        <PrintToolbar
          fileName={`조직도-${data.tenantName}-${data.date}-${data.showPeople ? "상세" : "기본"}`}
        />
        <a
          className="btn secondary"
          href={`/hr/org?${new URLSearchParams({ date: data.date, view: data.showPeople ? "people" : "basic" })}`}
        >
          조직도로 돌아가기
        </a>
      </form>
      {q.view === "people" && !data.canShowPeople && (
        <p className="notice no-print" role="status">
          상세 조직도를 볼 권한이 없어 인원수가 표시된 기본 버전을 보여드립니다.
        </p>
      )}
      <p className="hint no-print">
        PDF로 저장: 인쇄 창에서 대상(프린터)을 "PDF로 저장"으로 고르세요. 인원수는 모든 직원에게
        공개되며 겸직자는 중복 계산하지 않습니다. 이름·직책은 허용된 역할의 상세 버전에만
        표시됩니다.
      </p>

      <header className="print-head">
        <strong>
          {data.tenantName} 조직도{data.root.isRoot ? "" : ` · ${data.root.name}`} ·{" "}
          {data.showPeople ? "상세" : "기본"}
        </strong>
        <span>기준일 {data.date}</span>
      </header>
      <OrgDiagramSvg
        id="org-diagram"
        diagram={diagram}
        label={`${data.tenantName} 조직도, 기준일 ${data.date}`}
      />
      <p className="print-foot">
        출력 {session.email} ·{" "}
        {data.showPeople
          ? "구성원 이름·직책이 포함된 문서입니다. 회사 안에서만 사용하세요."
          : "회사 내부 확인용 조직도입니다."}
      </p>
    </main>
  );
}

function displayOptions(root: OrgDisplayNode) {
  const options: { id: string; label: string }[] = [];
  const visit = (node: OrgDisplayNode, path: string[]) => {
    const names = [...path, node.name];
    options.push({
      id: node.id,
      label: node.isRoot ? `${node.name}(전체)` : names.slice(1).join(" > "),
    });
    for (const child of node.children) visit(child, names);
  };
  visit(root, []);
  return options;
}
