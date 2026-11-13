import { getDb } from "@/db/client";
import { BOX_W, type DiagramInput, fitText, layoutDiagram, trimDepth } from "@/lib/org-diagram";
import { recordAudit, todayOf, withSession } from "@/modules/auth";
import {
  BEGINNING,
  dataStartDate,
  flattenOrgChart,
  getTenant,
  type OrgNode,
  orgChartAsOf,
  orgPath,
} from "@/modules/core-hr";
import { requireSession } from "../session";
import { isPrintDate, PAPERS, printHeadcount, printPaper } from "./options";
import { PrintToolbar } from "./toolbar";

export const dynamic = "force-dynamic";
export const metadata = { title: "조직도 출력 · HR 플랫폼" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 단계별 색(인쇄·PNG에도 그대로 나오도록 SVG 속성으로 넣는다. 디자인 토큰 --brand 계열과 맞춤)
const LEVEL_STYLE = [
  { fill: "#1f5f99", stroke: "#1f5f99", text: "#ffffff", sub: "#dbe8f4" },
  { fill: "#e6eff7", stroke: "#1f5f99", text: "#17212b", sub: "#3d4b59" },
  { fill: "#ffffff", stroke: "#7b8a99", text: "#17212b", sub: "#546372" },
];
const FONT = "Pretendard, 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif";

type Search = {
  date?: string;
  root?: string;
  depth?: string;
  leader?: string;
  count?: string;
  paper?: string;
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
    const chart = await orgChartAsOf(tx, date);
    const all = flattenOrgChart(chart);
    const root = (q.root && UUID.test(q.root) && all.find((o) => o.id === q.root)) || chart;
    const tenant = await getTenant(tx);
    await recordAudit(tx, {
      action: "view.org_chart_print",
      targetType: "org",
      targetId: root.id,
      asOf: date,
      detail: { depth: depth === 99 ? "all" : depth, paper },
    });
    return {
      beforeData: false as const,
      date,
      tenantName: tenant.name,
      chart,
      root,
      orgs: all.map((o) => ({
        id: o.id,
        label: o.isRoot
          ? `${o.name}(전체)`
          : (orgPath(chart, o.id) ?? [o.name]).slice(1).join(" > "),
      })),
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

  const toInput = (n: OrgNode): DiagramInput => {
    const lines: string[] = [];
    if (showLeader) {
      lines.push(
        n.leaders.length
          ? `조직장 ${n.leaders.map((l) => l.name + (l.concurrent ? "(겸)" : "")).join(", ")}`
          : n.isRoot
            ? ""
            : "조직장 공석",
      );
    }
    if (showCount) {
      lines.push(printHeadcount(n.totalHeadcount, n.leaveCount, n.limited));
    }
    return {
      id: n.id,
      name: n.name,
      lines: lines.filter(Boolean),
      children: n.children.map(toInput),
    };
  };
  const diagram = layoutDiagram(trimDepth(toInput(data.root), depth));
  const units = Math.floor((BOX_W - 16) / 7);

  return (
    <main className={`print-page paper-${paper}`}>
      <form className="filters no-print" method="get">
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
          조직장
          <select name="leader" defaultValue={showLeader ? "on" : "off"}>
            <option value="on">표시</option>
            <option value="off">숨김</option>
          </select>
        </label>
        <label>
          인원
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
        <PrintToolbar fileName={`조직도-${data.tenantName}-${data.date}`} />
        <a className="btn secondary" href={`/hr/org?date=${data.date}`}>
          조직도로 돌아가기
        </a>
      </form>
      <p className="hint no-print">
        PDF로 저장: 인쇄 창에서 대상(프린터)을 "PDF로 저장"으로 고르세요. 인원은 내 권한 범위
        안에서만 보이고, 하위 조직까지 합친 인원입니다.
      </p>

      <header className="print-head">
        <strong>
          {data.tenantName} 조직도{data.root.isRoot ? "" : ` · ${data.root.name}`}
        </strong>
        <span>기준일 {data.date}</span>
      </header>
      <svg
        id="org-diagram"
        xmlns="http://www.w3.org/2000/svg"
        viewBox={`0 0 ${diagram.width} ${diagram.height}`}
        width={diagram.width}
        height={diagram.height}
        role="img"
        aria-label={`${data.tenantName} 조직도, 기준일 ${data.date}`}
        className="org-diagram"
        fontFamily={FONT}
      >
        <rect x={0} y={0} width={diagram.width} height={diagram.height} fill="#ffffff" />
        {diagram.edges.map((points) => (
          <polyline
            key={points.map((p) => p.join(",")).join(" ")}
            points={points.map((p) => p.join(",")).join(" ")}
            fill="none"
            stroke="#8a99a8"
            strokeWidth={1.2}
          />
        ))}
        {diagram.boxes.map((b) => {
          const s = LEVEL_STYLE[Math.min(b.level, LEVEL_STYLE.length - 1)];
          return (
            <g key={b.id}>
              <rect
                x={b.x}
                y={b.y}
                width={b.w}
                height={b.h}
                rx={6}
                fill={s.fill}
                stroke={s.stroke}
                strokeWidth={1.2}
              />
              <text
                x={b.x + b.w / 2}
                y={b.y + 24}
                textAnchor="middle"
                fontSize={13}
                fontWeight={700}
                fill={s.text}
              >
                {fitText(b.name, units)}
              </text>
              {b.lines.map((line, i) => (
                <text
                  key={line}
                  x={b.x + b.w / 2}
                  y={b.y + 24 + (i + 1) * 18}
                  textAnchor="middle"
                  fontSize={11}
                  fill={s.sub}
                >
                  {fitText(line, units + 2)}
                </text>
              ))}
            </g>
          );
        })}
      </svg>
      <p className="print-foot">
        출력 {session.email} · 이 문서에는 개인정보(조직장 이름)가 들어 있을 수 있으니 회사 안에서만
        쓰세요.
      </p>
    </main>
  );
}
