import type { Tx } from "@/db/client";
import { asSystem, hasPermission, recordAudit, requirePermission, todayOf } from "@/modules/auth";
import {
  dataStartDate,
  employeesAsOf,
  flattenOrgChart,
  migrationInfo,
  type OrgNode,
  orgChartAsOf,
} from "@/modules/core-hr";

// 이관 결과 확인(PRD 14.4-12 v1.15): 날짜를 고르면 그날의 조직도와 인원을 보여준다.
// 시스템 관리자와 전사 범위 HR이 본다. 사원 이름 등 개인정보는 담지 않고 조직별 인원 수만 담는다.
// 이관 확인용 최소 기능이며 1단계 조직도 화면을 대신하지 않는다.

export type ResultOrg = {
  code: string;
  name: string;
  unit: string | null;
  // 주 소속 재직 인원(휴직 포함), 그중 휴직, 겸직자 수
  headcount: number;
  leaveCount: number;
  concurrentCount: number;
  // 지금(오늘)은 없는 조직(PRD v1.16 "현재 없음" 표시)
  gone: boolean;
  children: ResultOrg[];
};

export type MigrationResultView = {
  date: string;
  baseDate: string | null;
  // 조회할 수 있는 데이터가 시작되는 날. 이 날 전은 "이관 전 데이터 없음"
  dataFrom: string | null;
  root: ResultOrg | null;
  totals: { employees: number; onLeave: number; orgs: number } | null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function toResult(node: OrgNode, openToday: Set<string>): ResultOrg {
  return {
    code: node.code,
    name: node.name,
    unit: node.unit?.name ?? null,
    headcount: node.headcount ?? 0,
    leaveCount: node.leaveCount ?? 0,
    concurrentCount: node.concurrentMembers.length,
    gone: !openToday.has(node.id),
    children: node.children.map((child) => toResult(child, openToday)),
  };
}

const countOrgs = (node: ResultOrg): number =>
  1 + node.children.reduce((n, c) => n + countOrgs(c), 0);

export async function migrationResult(tx: Tx, date?: string): Promise<MigrationResultView> {
  if (!(await hasPermission(tx, "admin"))) {
    await requirePermission(tx, "hr.all", { action: "migration.result" });
  }
  // 권한 확인 뒤 고객사 전체의 인원 수를 세야 하므로 시스템 문맥으로 계산한다(개인정보는 돌려주지 않음)
  const view = await asSystem(tx, async () => {
    const baseDate = (await migrationInfo(tx))?.baseDate ?? null;
    const dataFrom = await dataStartDate(tx);
    const day = date && DATE.test(date) ? date : (baseDate ?? (await todayOf(tx)));
    if (!dataFrom || day < dataFrom) {
      return { date: day, baseDate, dataFrom, root: null, totals: null };
    }
    const today = await todayOf(tx);
    const openToday = new Set(flattenOrgChart(await orgChartAsOf(tx, today)).map((o) => o.id));
    const root = toResult(await orgChartAsOf(tx, day), openToday);
    const people = await employeesAsOf(tx, day);
    return {
      date: day,
      baseDate,
      dataFrom,
      root,
      totals: {
        employees: people.length,
        onLeave: people.filter((p) => p.status === "leave").length,
        orgs: countOrgs(root) - 1,
      },
    };
  });
  await recordAudit(tx, {
    action: "migration.result.view",
    asOf: view.date,
    detail: {
      date: view.date,
      orgs: view.totals?.orgs ?? 0,
      employees: view.totals?.employees ?? 0,
    },
  });
  return view;
}
