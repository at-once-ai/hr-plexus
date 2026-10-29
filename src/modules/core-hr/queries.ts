import { asc, eq, sql } from "drizzle-orm";
import { listCodes } from "./codes";
import { changes, empFacts, employees } from "./schema";
import type { Tx } from "./tenant";

// 시점 조회의 기본 규칙(PRD 14.4-1, 14.4-9)
// - 확정된 이력(active)만 쓴다.
// - 항목(slot)마다 그 날짜에 효력이 있는 이력 중 가장 최근 것을 고른다.
//   효력이 있다 = 시작일 <= 날짜 이고, 종료일이 없거나 종료일 >= 날짜.
// - 그래서 발령을 취소하거나 휴직 종료일이 지나면 자동으로 직전 값이 다시 보인다.

type Row = Record<string, unknown>;

export type EmployeeStatus = "active" | "leave" | "terminated";

export type EmployeeState = {
  employeeId: string;
  empNo: string;
  name: string;
  hireDate: string;
  status: EmployeeStatus;
  primaryOrgId: string | null;
  dutyId: string | null;
  gradeId: string | null;
  positionId: string | null;
  employmentTypeId: string | null;
  concurrents: { orgId: string; dutyId: string | null }[];
};

export type OrgState = {
  orgId: string;
  isRoot: boolean;
  name: string;
  parentId: string | null;
  unitId: string | null;
  kind: "regular" | "temporary";
};

function idList(ids: string[]) {
  return sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
}

export async function loadOrgStates(tx: Tx, date: string): Promise<Map<string, OrgState>> {
  const result = await tx.execute(sql`
    select distinct on (f.org_id, f.dimension)
      f.org_id, f.dimension, f.text_value, f.ref_org_id, f.code_id, o.is_root
    from org_facts f
    join organizations o on o.id = f.org_id
    where f.active
      and f.effective_from <= ${date}
      and (f.effective_to is null or f.effective_to >= ${date})
    order by f.org_id, f.dimension, f.effective_from desc, f.created_at desc
  `);
  const byOrg = new Map<string, Row[]>();
  for (const row of result.rows as Row[]) {
    const id = row.org_id as string;
    byOrg.set(id, [...(byOrg.get(id) ?? []), row]);
  }
  const states = new Map<string, OrgState>();
  for (const [orgId, rows] of byOrg) {
    const get = (dimension: string) => rows.find((r) => r.dimension === dimension);
    if (get("existence")?.text_value !== "open") continue;
    states.set(orgId, {
      orgId,
      isRoot: rows[0].is_root as boolean,
      name: (get("name")?.text_value as string) ?? "",
      parentId: (get("parent")?.ref_org_id as string) ?? null,
      unitId: (get("unit")?.code_id as string) ?? null,
      kind: (get("kind")?.text_value as OrgState["kind"]) ?? "regular",
    });
  }
  return states;
}

// 그 날짜에 상태 이력이 있는(입사한) 사원의 상태. 퇴사자도 status='terminated'로 포함된다.
export async function loadEmployeeStates(
  tx: Tx,
  date: string,
  employeeIds?: string[],
): Promise<Map<string, EmployeeState>> {
  if (employeeIds?.length === 0) return new Map();
  const filter = employeeIds ? sql`and f.employee_id in (${idList(employeeIds)})` : sql``;
  const result = await tx.execute(sql`
    select s.*, e.emp_no, e.name, e.hire_date
    from (
      select distinct on (f.employee_id, f.slot)
        f.employee_id, f.dimension, f.text_value, f.org_id, f.code_id, f.ended
      from emp_facts f
      where f.active
        and f.effective_from <= ${date}
        and (f.effective_to is null or f.effective_to >= ${date})
        ${filter}
      order by f.employee_id, f.slot, f.effective_from desc, f.created_at desc
    ) s
    join employees e on e.id = s.employee_id
    where not s.ended
  `);
  const states = new Map<string, EmployeeState>();
  const rows = result.rows as Row[];
  for (const row of rows) {
    if (row.dimension !== "status") continue;
    const id = row.employee_id as string;
    states.set(id, {
      employeeId: id,
      empNo: row.emp_no as string,
      name: row.name as string,
      hireDate: row.hire_date as string,
      status: row.text_value as EmployeeStatus,
      primaryOrgId: null,
      dutyId: null,
      gradeId: null,
      positionId: null,
      employmentTypeId: null,
      concurrents: [],
    });
  }
  for (const row of rows) {
    const state = states.get(row.employee_id as string);
    if (!state) continue;
    const codeId = (row.code_id as string) ?? null;
    switch (row.dimension) {
      case "primary_org":
        state.primaryOrgId = row.org_id as string;
        break;
      case "duty":
        state.dutyId = codeId;
        break;
      case "grade":
        state.gradeId = codeId;
        break;
      case "position":
        state.positionId = codeId;
        break;
      case "employment_type":
        state.employmentTypeId = codeId;
        break;
      case "concurrent":
        state.concurrents.push({ orgId: row.org_id as string, dutyId: codeId });
        break;
    }
  }
  return states;
}

const isEmployed = (s: EmployeeState) => s.status === "active" || s.status === "leave";

// ---- 화면·다른 모듈용 조회 ----

type Named = { id: string; name: string };

export type EmployeeView = {
  id: string;
  empNo: string;
  name: string;
  hireDate: string;
  status: EmployeeStatus;
  org: Named | null;
  duty: Named | null;
  grade: Named | null;
  position: Named | null;
  employmentType: Named | null;
  concurrents: { org: Named; duty: Named | null }[];
};

export type OrgMember = {
  employeeId: string;
  name: string;
  status: EmployeeStatus;
  duty: Named | null;
  grade: Named | null;
};

export type OrgNode = {
  id: string;
  name: string;
  isRoot: boolean;
  unit: Named | null;
  kind: "regular" | "temporary";
  parentId: string | null;
  leaders: { employeeId: string; name: string; concurrent: boolean }[];
  // 조직장 공석(PRD 14.4-9)
  leaderVacant: boolean;
  // 주 소속 재직 인원(휴직 포함)과 그중 휴직 인원(PRD 14.4-9)
  headcount: number;
  leaveCount: number;
  // 하위 조직까지 합친 인원
  totalHeadcount: number;
  members: OrgMember[];
  // 겸직자는 인원에 포함하지 않고 따로 표시한다
  concurrentMembers: { employeeId: string; name: string; duty: Named | null }[];
  children: OrgNode[];
};

async function codeLookup(tx: Tx) {
  const all = await listCodes(tx);
  const byId = new Map(all.map((c) => [c.id, c]));
  const named = (id: string | null): Named | null => {
    const c = id ? byId.get(id) : undefined;
    return c ? { id: c.id, name: c.name } : null;
  };
  const isLeader = (id: string | null) => (id ? (byId.get(id)?.isLeader ?? false) : false);
  return { named, isLeader };
}

// 특정 날짜의 조직도와 인원(PRD 4.1 시점 조회)
export async function orgChartAsOf(tx: Tx, date: string): Promise<OrgNode> {
  // 한 트랜잭션 안의 쿼리는 차례로 실행한다.
  const orgs = await loadOrgStates(tx, date);
  const people = await loadEmployeeStates(tx, date);
  const codes = await codeLookup(tx);

  const nodes = new Map<string, OrgNode>();
  for (const org of orgs.values()) {
    nodes.set(org.orgId, {
      id: org.orgId,
      name: org.name,
      isRoot: org.isRoot,
      unit: codes.named(org.unitId),
      kind: org.kind,
      parentId: org.parentId,
      leaders: [],
      leaderVacant: true,
      headcount: 0,
      leaveCount: 0,
      totalHeadcount: 0,
      members: [],
      concurrentMembers: [],
      children: [],
    });
  }

  for (const person of people.values()) {
    if (!isEmployed(person)) continue;
    const home = person.primaryOrgId ? nodes.get(person.primaryOrgId) : undefined;
    if (home) {
      home.members.push({
        employeeId: person.employeeId,
        name: person.name,
        status: person.status,
        duty: codes.named(person.dutyId),
        grade: codes.named(person.gradeId),
      });
      home.headcount += 1;
      if (person.status === "leave") home.leaveCount += 1;
      if (codes.isLeader(person.dutyId)) {
        home.leaders.push({ employeeId: person.employeeId, name: person.name, concurrent: false });
      }
    }
    for (const c of person.concurrents) {
      // 폐지·종료된 조직의 겸직은 함께 끝난다(PRD 14.4-1)
      const org = nodes.get(c.orgId);
      if (!org) continue;
      org.concurrentMembers.push({
        employeeId: person.employeeId,
        name: person.name,
        duty: codes.named(c.dutyId),
      });
      if (codes.isLeader(c.dutyId)) {
        org.leaders.push({ employeeId: person.employeeId, name: person.name, concurrent: true });
      }
    }
  }

  let root: OrgNode | undefined;
  for (const node of nodes.values()) {
    node.leaderVacant = node.leaders.length === 0;
    node.members.sort((a, b) => a.name.localeCompare(b.name, "ko"));
    if (node.isRoot) root = node;
    else nodes.get(node.parentId ?? "")?.children.push(node);
  }
  if (!root) throw new Error("최상위 조직이 없습니다");

  const sum = (node: OrgNode): number => {
    node.children.sort((a, b) => a.name.localeCompare(b.name, "ko"));
    node.totalHeadcount = node.headcount + node.children.reduce((n, c) => n + sum(c), 0);
    return node.totalHeadcount;
  };
  sum(root);
  return root;
}

export function flattenOrgChart(root: OrgNode): OrgNode[] {
  return [root, ...root.children.flatMap(flattenOrgChart)];
}

// 최상위부터 해당 조직까지의 이름 경로. 예: ["회사", "영업본부", "영업1팀"]
export function orgPath(root: OrgNode, orgId: string): string[] | null {
  if (root.id === orgId) return [root.name];
  for (const child of root.children) {
    const path = orgPath(child, orgId);
    if (path) return [root.name, ...path];
  }
  return null;
}

// 특정 날짜의 사원 정보. 그 날짜에 입사 전이거나 확정되지 않았으면 null
export async function employeeAsOf(
  tx: Tx,
  employeeId: string,
  date: string,
): Promise<EmployeeView | null> {
  const people = await loadEmployeeStates(tx, date, [employeeId]);
  const orgs = await loadOrgStates(tx, date);
  const codes = await codeLookup(tx);
  const p = people.get(employeeId);
  if (!p) return null;
  const org = (id: string | null) => {
    const o = id ? orgs.get(id) : undefined;
    return o ? { id: o.orgId, name: o.name } : null;
  };
  return {
    id: p.employeeId,
    empNo: p.empNo,
    name: p.name,
    hireDate: p.hireDate,
    status: p.status,
    org: org(p.primaryOrgId),
    duty: codes.named(p.dutyId),
    grade: codes.named(p.gradeId),
    position: codes.named(p.positionId),
    employmentType: codes.named(p.employmentTypeId),
    concurrents: p.concurrents.flatMap((c) => {
      const o = org(c.orgId);
      return o ? [{ org: o, duty: codes.named(c.dutyId) }] : [];
    }),
  };
}

// 특정 날짜의 재직자(휴직 포함) 목록
export async function employeesAsOf(tx: Tx, date: string): Promise<EmployeeState[]> {
  const people = await loadEmployeeStates(tx, date);
  return [...people.values()].filter(isEmployed);
}

// 사원의 확정된 이력 전체(정정 대상을 찾을 때 쓴다)
export async function employeeHistory(tx: Tx, employeeId: string) {
  return tx
    .select({
      factId: empFacts.id,
      changeId: empFacts.changeId,
      changeTitle: changes.title,
      dimension: empFacts.dimension,
      textValue: empFacts.textValue,
      orgId: empFacts.orgId,
      codeId: empFacts.codeId,
      ended: empFacts.ended,
      effectiveFrom: empFacts.effectiveFrom,
      effectiveTo: empFacts.effectiveTo,
      active: empFacts.active,
    })
    .from(empFacts)
    .innerJoin(changes, eq(changes.id, empFacts.changeId))
    .where(eq(empFacts.employeeId, employeeId))
    .orderBy(asc(empFacts.effectiveFrom), asc(empFacts.createdAt));
}

export async function findEmployeeByEmpNo(tx: Tx, empNo: string) {
  const [row] = await tx
    .select()
    .from(employees)
    .where(sql`${employees.empNo} = ${empNo} and ${employees.registered}`);
  return row ?? null;
}
