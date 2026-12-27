import { asc, eq, sql } from "drizzle-orm";
import {
  AccessDeniedError,
  asSystem,
  canSeeEmployee,
  currentActor,
  recordView,
  scopeOrgIds,
  setAsOf,
} from "@/modules/auth";
import { changeScope } from "./change-scope";
import { listCodes } from "./codes";
import { changes, empFacts, employees } from "./schema";
import type { Tx } from "./tenant";

// 시점 조회의 기본 규칙(PRD 14.4-1, 14.4-9)
// - 확정된 이력(active)만 쓴다.
// - 항목(slot)마다 그 날짜에 효력이 있는 이력 중 가장 최근 것을 고른다.
//   효력이 있다 = 시작일 <= 날짜 이고, 종료일이 없거나 종료일 >= 날짜.
// - 그래서 발령을 취소하거나 휴직 종료일이 지나면 자동으로 직전 값이 다시 보인다.
// 로그인 사용자 문맥에서는 RLS가 권한 범위 밖 사원을 걸러 내고, 다른 사람 정보를 본 기록을 남긴다
// (PRD 14.4-10).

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
  jobId: string | null;
  concurrents: { orgId: string; dutyId: string | null }[];
};

export type OrgState = {
  orgId: string;
  code: string;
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
      f.org_id, f.dimension, f.text_value, f.ref_org_id, f.code_id, o.is_root, o.code as org_code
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
      code: rows[0].org_code as string,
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
      jobId: null,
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
      case "job":
        state.jobId = codeId;
        break;
      case "concurrent":
        state.concurrents.push({ orgId: row.org_id as string, dutyId: codeId });
        break;
    }
  }
  return states;
}

const isEmployed = (s: EmployeeState) => s.status === "active" || s.status === "leave";

// ---- 권한 범위 ----

// 조회 기준일을 지정해 실행한다. 리더·지정 범위 HR은 이 날짜에 범위 조직 소속이던 사원을 본다.
async function withAsOf<T>(tx: Tx, date: string | null, fn: () => Promise<T>) {
  await setAsOf(tx, date);
  try {
    return await fn();
  } finally {
    await setAsOf(tx, null);
  }
}

// 범위 밖 사원을 조회하면, 아예 없는 사원(false)과 권한 밖 사원(거부 기록)을 구분한다.
async function guardView(tx: Tx, employeeId: string, action: string, asOf?: string) {
  if ((await currentActor(tx))?.kind !== "user") return true;
  if (await canSeeEmployee(tx, employeeId)) return true;
  const exists = await asSystem(tx, () =>
    tx.execute(sql`select 1 from employees where id = ${employeeId} and registered`),
  );
  if (exists.rows.length === 0) return false;
  throw new AccessDeniedError("권한 범위 밖의 사원입니다.", {
    action,
    targetType: "employee",
    targetId: employeeId,
    asOf,
  });
}

type DirectoryRow = {
  employee_id: string;
  name: string;
  primary_org_id: string | null;
  position_id: string | null;
  duty_id: string | null;
  concurrents: { orgId: string; dutyId: string | null }[];
};

// 조직도 전사 공개 정보: 재직자의 이름·소속·직위·직책(PRD 14.4-10). 꺼져 있으면 빈 목록
async function loadDirectory(tx: Tx, date: string) {
  const result = await tx.execute(sql`select * from app_directory(${date}::date)`);
  return result.rows as DirectoryRow[];
}

async function directoryPublic(tx: Tx) {
  const result = await tx.execute(sql`select directory_public from tenants`);
  return (result.rows[0] as { directory_public: boolean } | undefined)?.directory_public ?? false;
}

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
  job: Named | null;
  concurrents: { org: Named; duty: Named | null }[];
};

export type OrgMember = {
  employeeId: string;
  name: string;
  // 권한 범위 밖이라 조직도 전사 공개 정보(이름·소속·직위·직책)만 보이면 true. 이때 상태·직급은 null
  limited: boolean;
  status: EmployeeStatus | null;
  duty: Named | null;
  grade: Named | null;
  position: Named | null;
};

export type OrgNode = {
  id: string;
  // 조직 코드(PRD 14.4-6)
  code: string;
  name: string;
  isRoot: boolean;
  unit: Named | null;
  kind: "regular" | "temporary";
  parentId: string | null;
  leaders: { employeeId: string; name: string; concurrent: boolean }[];
  // 조직장 공석(PRD 14.4-9)
  leaderVacant: boolean;
  // 로그인 사용자의 권한 범위 밖 조직이면 true. 휴직 인원은 보여주지 않고(null),
  // 조직도 전사 공개가 꺼져 있으면 인원도 보여주지 않는다(null)
  limited: boolean;
  // 주 소속 재직 인원(휴직 포함)과 그중 휴직 인원(PRD 14.4-9)
  headcount: number | null;
  leaveCount: number | null;
  // 하위 조직까지 합친 인원. 하위에 인원을 볼 수 없는 조직이 있으면 null
  totalHeadcount: number | null;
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

type ChartPerson = {
  employeeId: string;
  name: string;
  limited: boolean;
  status: EmployeeStatus | null;
  primaryOrgId: string | null;
  dutyId: string | null;
  gradeId: string | null;
  positionId: string | null;
  concurrents: { orgId: string; dutyId: string | null }[];
};

// 특정 날짜의 조직도와 인원(PRD 4.1 시점 조회)
export async function orgChartAsOf(tx: Tx, date: string): Promise<OrgNode> {
  return withAsOf(tx, date, async () => {
    // 한 트랜잭션 안의 쿼리는 차례로 실행한다.
    const orgs = await loadOrgStates(tx, date);
    const people = await loadEmployeeStates(tx, date);
    const codes = await codeLookup(tx);
    const isUser = (await currentActor(tx))?.kind === "user";
    // null이면 전사 범위(시스템 처리, 경영진, 전사 범위 HR)
    const scope = isUser ? await scopeOrgIds(tx) : null;
    const inScope = (orgId: string) => scope === null || scope.includes(orgId);
    const directoryOn = scope !== null && (await directoryPublic(tx));

    // 범위 안 사원은 전체 정보, 범위 밖 사원은 조직도 전사 공개 정보만
    const everyone: ChartPerson[] = [];
    for (const p of people.values()) {
      if (isEmployed(p)) everyone.push({ ...p, limited: false });
    }
    for (const d of directoryOn ? await loadDirectory(tx, date) : []) {
      if (people.has(d.employee_id)) continue;
      everyone.push({
        employeeId: d.employee_id,
        name: d.name,
        limited: true,
        status: null,
        primaryOrgId: d.primary_org_id,
        dutyId: d.duty_id,
        gradeId: null,
        positionId: d.position_id,
        concurrents: d.concurrents,
      });
    }

    const nodes = new Map<string, OrgNode>();
    for (const org of orgs.values()) {
      const limited = !inScope(org.orgId);
      nodes.set(org.orgId, {
        id: org.orgId,
        code: org.code,
        name: org.name,
        isRoot: org.isRoot,
        unit: codes.named(org.unitId),
        kind: org.kind,
        parentId: org.parentId,
        leaders: [],
        leaderVacant: true,
        limited,
        headcount: limited && !directoryOn ? null : 0,
        leaveCount: limited ? null : 0,
        totalHeadcount: 0,
        members: [],
        concurrentMembers: [],
        children: [],
      });
    }

    for (const person of everyone) {
      const home = person.primaryOrgId ? nodes.get(person.primaryOrgId) : undefined;
      if (home) {
        home.members.push({
          employeeId: person.employeeId,
          name: person.name,
          limited: person.limited,
          status: person.status,
          duty: codes.named(person.dutyId),
          grade: codes.named(person.gradeId),
          position: codes.named(person.positionId),
        });
        if (home.headcount !== null) home.headcount += 1;
        if (home.leaveCount !== null && person.status === "leave") home.leaveCount += 1;
        if (codes.isLeader(person.dutyId)) {
          home.leaders.push({
            employeeId: person.employeeId,
            name: person.name,
            concurrent: false,
          });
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

    const sum = (node: OrgNode): number | null => {
      node.children.sort((a, b) => a.name.localeCompare(b.name, "ko"));
      let total = node.headcount;
      for (const child of node.children) {
        const sub = sum(child);
        total = total === null || sub === null ? null : total + sub;
      }
      node.totalHeadcount = total;
      return total;
    };
    sum(root);

    await recordView(tx, {
      action: "view.org_chart",
      asOf: date,
      detail: { memberCount: everyone.length },
    });
    return root;
  });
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

// 특정 날짜의 사원 정보. 그 날짜에 입사 전이거나 확정되지 않았으면 null.
// 로그인 사용자의 권한 범위 밖 사원이면 거부한다(거부 기록이 남는다).
export async function employeeAsOf(
  tx: Tx,
  employeeId: string,
  date: string,
): Promise<EmployeeView | null> {
  return withAsOf(tx, date, async () => {
    if (!(await guardView(tx, employeeId, "view.employee", date))) return null;
    const view = await loadEmployeeView(tx, employeeId, date);
    if (view) {
      await recordView(tx, {
        action: "view.employee",
        targetType: "employee",
        targetId: employeeId,
        asOf: date,
      });
    }
    return view;
  });
}

async function loadEmployeeView(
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
    job: codes.named(p.jobId),
    concurrents: p.concurrents.flatMap((c) => {
      const o = org(c.orgId);
      return o ? [{ org: o, duty: codes.named(c.dutyId) }] : [];
    }),
  };
}

// 특정 날짜의 재직자(휴직 포함) 목록. 로그인 사용자는 권한 범위 안 사원만 나온다.
export async function employeesAsOf(tx: Tx, date: string): Promise<EmployeeState[]> {
  return withAsOf(tx, date, async () => {
    const people = [...(await loadEmployeeStates(tx, date)).values()].filter(isEmployed);
    await recordView(tx, {
      action: "view.employee_list",
      asOf: date,
      detail: { count: people.length },
    });
    return people;
  });
}

// 고른 사원들의 그 날짜 정보. 권한 범위 밖 사원은 RLS가 걸러 결과에 없다.
export async function employeesByIds(tx: Tx, ids: string[], date: string) {
  return withAsOf(tx, date, async () => {
    const people = [...(await loadEmployeeStates(tx, date, ids)).values()].filter(isEmployed);
    const orgs = await loadOrgStates(tx, date);
    await recordView(tx, {
      action: "view.employee_list",
      asOf: date,
      detail: { count: people.length },
    });
    return new Map(
      people.map((p) => [
        p.employeeId,
        {
          name: p.name,
          empNo: p.empNo,
          hireDate: p.hireDate,
          org: (p.primaryOrgId && orgs.get(p.primaryOrgId)?.name) || null,
        },
      ]),
    );
  });
}

// 사원의 확정된 이력 전체(정정 대상을 찾을 때 쓴다). 범위는 오늘 기준이다.
export async function employeeHistory(tx: Tx, employeeId: string) {
  if (!(await guardView(tx, employeeId, "view.employee_history"))) return [];
  const scope = await changeScope(tx);
  const rows = await tx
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
  await recordView(tx, {
    action: "view.employee_history",
    targetType: "employee",
    targetId: employeeId,
  });
  return rows.map((row) => ({
    ...row,
    changeTitle: scope.mixed.has(row.changeId) ? null : row.changeTitle,
  }));
}

export async function findEmployeeByEmpNo(tx: Tx, empNo: string) {
  const [row] = await tx
    .select()
    .from(employees)
    .where(sql`${employees.empNo} = ${empNo} and ${employees.registered}`);
  if (row) {
    await recordView(tx, { action: "view.employee", targetType: "employee", targetId: row.id });
  }
  return row ?? null;
}

// 사원이나 조직(회사 최상위 조직 제외)이 하나라도 있는지. 승인대기 건으로 만든 것도 센다.
// 데이터 이관은 비어 있는 고객사에만 할 수 있다(PRD 14.4-12).
export async function hasCoreHrData(tx: Tx) {
  const result = await asSystem(tx, () =>
    tx.execute(sql`
      select exists (select 1 from employees)
        or exists (select 1 from organizations where not is_root) as has
    `),
  );
  return (result.rows[0] as { has: boolean }).has;
}

// 그 날짜의 재직 인원 수(휴직 포함). 사람 정보 없이 숫자만 돌려준다(운영사 고객사 목록, PRD 14.4-15).
export async function headcountAsOf(tx: Tx, date: string) {
  const states = await asSystem(tx, () => loadEmployeeStates(tx, date));
  let count = 0;
  for (const s of states.values()) if (isEmployed(s)) count += 1;
  return count;
}

// 데이터 이관 건(확정). 이관 기준일 이전 조회는 "이관 전 데이터 없음"으로 표시한다(PRD 14.4-12).
export async function migrationInfo(tx: Tx) {
  const [row] = await tx
    .select({ changeId: changes.id, baseDate: changes.effectiveDate })
    .from(changes)
    .where(sql`${changes.kind} = 'migration' and ${changes.status} = 'confirmed'`);
  return row ?? null;
}
