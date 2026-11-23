import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { hasOption } from "@/lib/input";
import { asSystem, recordView, requireEmployeeInScope, requirePermission } from "@/modules/auth";
import { changeScope } from "./change-scope";
import { listCodes } from "./codes";
import { CoreHrError } from "./errors";
import { employeesAsOf, flattenOrgChart, loadOrgStates, orgChartAsOf } from "./queries";
import { changes, corrections, empFacts, employees, organizations, orgFacts } from "./schema";

// 인사 기본 화면용 조회·편집(PRD 4.1 v1.24, 14.7 1-2).
// 권한·범위는 기존 규칙을 그대로 쓴다: 조회는 RLS 범위 안, 발령은 HR 담당자, 조직 변경은 전사 HR.

const PAGE = 50;

export const CHANGE_KIND_LABELS: Record<string, string> = {
  hire: "입사",
  personnel: "인사 발령",
  org: "조직 변경",
  batch: "일괄 발령",
  migration: "데이터 이관",
  history: "과거 이력 이관",
  system: "시스템",
};

export const CHANGE_STATUS_LABELS: Record<string, string> = {
  pending: "승인대기",
  confirmed: "확정",
  rejected: "반려",
  cancelled: "취소",
};

type ChangeStatus = keyof typeof CHANGE_STATUS_LABELS;

// ---- 발령 목록·상세 ----

export async function listChanges(tx: Tx, filter: { status?: string; page?: number } = {}) {
  await requirePermission(tx, "hr", { action: "change.list" });
  const scope = await changeScope(tx);
  const page = Math.max(1, Math.floor(filter.page ?? 1));
  const status = hasOption(CHANGE_STATUS_LABELS, filter.status)
    ? (filter.status as "pending" | "confirmed" | "rejected" | "cancelled")
    : undefined;
  const rows = await tx
    .select({
      id: changes.id,
      kind: changes.kind,
      status: changes.status,
      effectiveDate: changes.effectiveDate,
      title: changes.title,
      createdAt: changes.createdAt,
      createdBy: changes.createdBy,
      decidedAt: changes.decidedAt,
    })
    .from(changes)
    .where(
      and(
        scope.allowed,
        ne(changes.kind, "system"),
        status ? eq(changes.status, status) : sql`true`,
      ),
    )
    .orderBy(desc(changes.createdAt))
    .limit(PAGE + 1)
    .offset((page - 1) * PAGE);
  const pendingCount = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(changes)
    .where(and(scope.allowed, eq(changes.status, "pending"), ne(changes.kind, "system")));
  const emails = await userEmails(
    tx,
    rows.map((r) => (scope.mixed.has(r.id) ? null : r.createdBy)),
  );
  // 건마다 사원 수·조직 수(범위 안에서 보이는 것만)
  const ids = rows.map((r) => r.id);
  const counts = new Map<string, { employees: number; orgs: number }>();
  if (ids.length > 0) {
    const emp = await tx
      .select({
        id: empFacts.changeId,
        n: sql<number>`count(distinct ${empFacts.employeeId})::int`,
      })
      .from(empFacts)
      .where(inArray(empFacts.changeId, ids))
      .groupBy(empFacts.changeId);
    const org = await tx
      .select({ id: orgFacts.changeId, n: sql<number>`count(distinct ${orgFacts.orgId})::int` })
      .from(orgFacts)
      .where(inArray(orgFacts.changeId, ids))
      .groupBy(orgFacts.changeId);
    for (const r of emp) counts.set(r.id, { employees: r.n, orgs: 0 });
    for (const r of org)
      counts.set(r.id, { employees: counts.get(r.id)?.employees ?? 0, orgs: r.n });
  }
  return {
    rows: rows.slice(0, PAGE).map((r) => ({
      ...r,
      title: scope.mixed.has(r.id) ? null : r.title,
      createdBy: scope.mixed.has(r.id) ? null : r.createdBy,
      employeeCount: counts.get(r.id)?.employees ?? 0,
      orgCount: scope.all ? (counts.get(r.id)?.orgs ?? 0) : 0,
      kindLabel: CHANGE_KIND_LABELS[r.kind] ?? r.kind,
      statusLabel: CHANGE_STATUS_LABELS[r.status] ?? r.status,
      createdByEmail:
        !scope.mixed.has(r.id) && r.createdBy ? (emails.get(r.createdBy) ?? null) : null,
    })),
    hasMore: rows.length > PAGE,
    page,
    pendingCount: pendingCount[0]?.n ?? 0,
  };
}

// 메뉴에 보이는 승인대기 건 수(HR 담당자만, 범위 안에서 보이는 건)
export async function pendingChangeCount(tx: Tx) {
  await requirePermission(tx, "hr", { action: "change.list" });
  const scope = await changeScope(tx);
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(changes)
    .where(and(scope.allowed, eq(changes.status, "pending"), ne(changes.kind, "system")));
  return row?.n ?? 0;
}

// 작성자·확정자 이메일(계정 표는 auth 모듈 것이라 이름으로만 참조). HR 담당자 권한 확인 뒤에만 부른다.
async function userEmails(tx: Tx, ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  if (wanted.length === 0) return new Map<string, string>();
  const result = await asSystem(tx, () =>
    tx.execute(
      sql`select id, email from users where id in (${sql.join(
        wanted.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    ),
  );
  return new Map((result.rows as { id: string; email: string }[]).map((r) => [r.id, r.email]));
}

export type ChangeLine = { label: string; value: string };

// 건 상세: 사원별·조직별로 항목을 사람이 읽는 글로 정리한다.
export async function changeDetail(tx: Tx, changeId: string) {
  await requirePermission(tx, "hr", { action: "change.view" });
  const scope = await changeScope(tx, changeId);
  const [change] = await tx
    .select()
    .from(changes)
    .where(and(scope.allowed, eq(changes.id, changeId)));
  if (!change) throw new CoreHrError("CHANGE_NOT_FOUND", "발령을 찾을 수 없습니다.");

  const codes = new Map((await listCodes(tx)).map((c) => [c.id, c.name]));
  const date = change.effectiveDate;
  // 조직 이름: 그날 확정된 조직 + 이 건에서 새로 만드는 조직
  const orgNames = new Map(
    [...(await loadOrgStates(tx, date)).values()].map((o) => [o.orgId, o.name]),
  );
  const own = scope.all
    ? await tx.select().from(orgFacts).where(eq(orgFacts.changeId, changeId))
    : [];
  for (const f of own)
    if (f.dimension === "name" && f.textValue) orgNames.set(f.orgId, f.textValue);
  const ownOrgIds = [...new Set(own.map((f) => f.orgId))];
  const orgCodes = new Map(
    ownOrgIds.length === 0
      ? []
      : (
          await tx
            .select({ id: organizations.id, code: organizations.code })
            .from(organizations)
            .where(inArray(organizations.id, ownOrgIds))
        ).map((o) => [o.id, o.code] as const),
  );
  const orgName = (id: string | null) => (id ? (orgNames.get(id) ?? "알 수 없는 조직") : "");
  const codeName = (id: string | null) => (id ? (codes.get(id) ?? "알 수 없는 코드") : "");

  // 사원 항목(RLS로 범위 밖 사원은 보이지 않음)
  const facts = await tx
    .select({
      fact: empFacts,
      empNo: employees.empNo,
      name: employees.name,
      hireDate: employees.hireDate,
      registered: employees.registered,
    })
    .from(empFacts)
    .innerJoin(employees, eq(employees.id, empFacts.employeeId))
    .where(eq(empFacts.changeId, changeId))
    .orderBy(asc(employees.empNo), asc(empFacts.dimension));
  const hidden = await asSystem(tx, () =>
    tx.execute(
      sql`select count(distinct employee_id)::int as n from emp_facts where change_id = ${changeId}`,
    ),
  );
  const people = new Map<
    string,
    { employeeId: string; empNo: string; name: string; isHire: boolean; lines: ChangeLine[] }
  >();
  const DIM: Record<string, string> = {
    primary_org: "소속",
    grade: "직급",
    position: "직위",
    duty: "직책",
    employment_type: "고용형태",
    job: "직무",
  };
  for (const r of facts) {
    const f = r.fact;
    const p = people.get(f.employeeId) ?? {
      employeeId: f.employeeId,
      empNo: r.empNo,
      name: r.name,
      isHire: false,
      lines: [],
    };
    if (f.dimension === "status") {
      if (f.textValue === "active" && r.hireDate === f.effectiveFrom) {
        p.isHire = true;
        p.lines.push({ label: "입사", value: f.effectiveFrom });
      } else if (f.textValue === "active") {
        p.lines.push({ label: "복직", value: f.effectiveFrom });
      } else if (f.textValue === "leave") {
        p.lines.push({
          label: "휴직",
          value: f.effectiveTo ? `${f.effectiveFrom} ~ ${f.effectiveTo}` : `${f.effectiveFrom}부터`,
        });
      } else if (f.textValue === "terminated") {
        p.lines.push({ label: "퇴사", value: `${f.effectiveFrom}부터 퇴사(전날이 마지막 근무일)` });
      }
    } else if (f.dimension === "concurrent") {
      p.lines.push(
        f.ended
          ? { label: "겸직 끝", value: orgName(f.orgId) }
          : {
              label: "겸직",
              value: `${orgName(f.orgId)}${f.codeId ? ` · ${codeName(f.codeId)}` : ""}${f.effectiveTo ? ` (~${f.effectiveTo})` : ""}`,
            },
      );
    } else if (f.dimension === "primary_org") {
      p.lines.push({ label: DIM[f.dimension], value: orgName(f.orgId) });
    } else {
      p.lines.push({
        label: DIM[f.dimension] ?? f.dimension,
        value: f.ended ? "해제" : codeName(f.codeId),
      });
    }
    people.set(f.employeeId, p);
  }

  // 조직 항목
  const orgs = new Map<
    string,
    { orgId: string; code: string; name: string; lines: ChangeLine[] }
  >();
  for (const f of own) {
    const o = orgs.get(f.orgId) ?? {
      orgId: f.orgId,
      code: orgCodes.get(f.orgId) ?? "",
      name: orgName(f.orgId),
      lines: [],
    };
    switch (f.dimension) {
      case "existence":
        o.lines.push({ label: f.textValue === "closed" ? "폐지" : "신설", value: f.effectiveFrom });
        break;
      case "name":
        o.lines.push({ label: "이름", value: f.textValue ?? "" });
        break;
      case "parent":
        o.lines.push({ label: "상위 조직", value: orgName(f.refOrgId) });
        break;
      case "unit":
        o.lines.push({ label: "조직 단위", value: codeName(f.codeId) });
        break;
      case "kind":
        o.lines.push({ label: "구분", value: f.textValue === "temporary" ? "한시 조직" : "상설" });
        break;
    }
    orgs.set(f.orgId, o);
  }

  for (const targetId of people.keys()) {
    await recordView(tx, {
      action: "view.change",
      targetType: "employee",
      targetId,
      detail: { changeId },
    });
  }
  if (scope.mixed.has(changeId)) {
    change.title = null;
    change.createdBy = null;
    change.decidedBy = null;
  }
  const emails = await userEmails(tx, [change.createdBy, change.decidedBy]);
  return {
    change: {
      ...change,
      kindLabel: CHANGE_KIND_LABELS[change.kind] ?? change.kind,
      statusLabel: CHANGE_STATUS_LABELS[change.status as ChangeStatus] ?? change.status,
      createdByEmail: change.createdBy ? (emails.get(change.createdBy) ?? null) : null,
      decidedByEmail: change.decidedBy ? (emails.get(change.decidedBy) ?? null) : null,
    },
    people: [...people.values()],
    orgs: [...orgs.values()],
    hiddenCount: (hidden.rows[0] as { n: number }).n - people.size,
  };
}

// ---- 승인대기 건에서 줄 빼기 ----

async function pendingOf(tx: Tx, changeId: string) {
  const [change] = await tx.select().from(changes).where(eq(changes.id, changeId));
  if (!change) throw new CoreHrError("CHANGE_NOT_FOUND", "발령을 찾을 수 없습니다.");
  if (change.status !== "pending") {
    throw new CoreHrError("CHANGE_NOT_PENDING", "승인대기 상태인 발령만 바꿀 수 있습니다.");
  }
  return change;
}

// 사원 한 명의 항목을 건에서 뺀다. 이 건으로 입사하려던 사원(아직 등록 전)은 함께 지운다.
export async function removeChangeEmployee(tx: Tx, changeId: string, employeeId: string) {
  await lockTimeline(tx);
  await requirePermission(tx, "hr", { action: "change.edit" });
  await pendingOf(tx, changeId);
  await requireEmployeeInScope(tx, employeeId, { action: "change.edit" });
  await tx
    .delete(empFacts)
    .where(and(eq(empFacts.changeId, changeId), eq(empFacts.employeeId, employeeId)));
  const left = await tx
    .select({ id: empFacts.id })
    .from(empFacts)
    .where(eq(empFacts.employeeId, employeeId))
    .limit(1);
  if (left.length === 0) {
    await tx
      .delete(employees)
      .where(and(eq(employees.id, employeeId), eq(employees.registered, false)));
  }
}

// 조직 하나의 항목을 건에서 뺀다. 이 건으로 신설하려던 조직은 함께 지운다.
export async function removeChangeOrg(tx: Tx, changeId: string, orgId: string) {
  await lockTimeline(tx);
  await requirePermission(tx, "hr.all", { action: "change.edit" });
  await pendingOf(tx, changeId);
  const used = await tx
    .select({ id: empFacts.id })
    .from(empFacts)
    .where(and(eq(empFacts.changeId, changeId), eq(empFacts.orgId, orgId)))
    .limit(1);
  if (used.length > 0) {
    throw new CoreHrError(
      "ORG_IN_USE",
      "이 발령 안에서 이 조직으로 발령한 사원이 있습니다. 그 사원 내용을 먼저 빼세요.",
    );
  }
  await tx.delete(orgFacts).where(and(eq(orgFacts.changeId, changeId), eq(orgFacts.orgId, orgId)));
  const left = await tx
    .select({ id: orgFacts.id })
    .from(orgFacts)
    .where(eq(orgFacts.orgId, orgId))
    .limit(1);
  if (left.length === 0) {
    await tx.delete(organizations).where(eq(organizations.id, orgId));
  }
}

// ---- 사원 목록 ----

export type EmployeeRow = {
  employeeId: string;
  empNo: string;
  name: string;
  hireDate: string;
  status: "active" | "leave" | "terminated";
  org: string;
  orgPath: string;
  grade: string;
  position: string;
  duty: string;
};

// 날짜 기준 재직자(휴직 포함) 목록. 조직(하위 포함)·상태·이름/사번으로 거르고 50명씩.
export async function employeeList(
  tx: Tx,
  filter: { date: string; orgId?: string; status?: "active" | "leave"; q?: string; page?: number },
) {
  const people = await employeesAsOf(tx, filter.date);
  const chart = await orgChartAsOf(tx, filter.date);
  const all = flattenOrgChart(chart);
  const byId = new Map(all.map((o) => [o.id, o]));
  const pathOf = (id: string | null): string => {
    const names: string[] = [];
    let cur = id ? byId.get(id) : undefined;
    while (cur && !cur.isRoot) {
      names.unshift(cur.name);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return names.join(" > ");
  };
  let allowed: Set<string> | null = null;
  if (filter.orgId && byId.has(filter.orgId)) {
    const root = byId.get(filter.orgId);
    if (root) allowed = new Set(flattenOrgChart(root).map((o) => o.id));
  }
  const codes = new Map((await listCodes(tx)).map((c) => [c.id, c.name]));
  const q = filter.q?.trim().toLowerCase();
  const rows: EmployeeRow[] = people
    .filter((p) => !allowed || (p.primaryOrgId && allowed.has(p.primaryOrgId)))
    .filter((p) => !filter.status || p.status === filter.status)
    .filter((p) => !q || p.name.toLowerCase().includes(q) || p.empNo.toLowerCase().includes(q))
    .sort((a, b) => a.empNo.localeCompare(b.empNo))
    .map((p) => ({
      employeeId: p.employeeId,
      empNo: p.empNo,
      name: p.name,
      hireDate: p.hireDate,
      status: p.status,
      org: p.primaryOrgId ? (byId.get(p.primaryOrgId)?.name ?? "") : "",
      orgPath: pathOf(p.primaryOrgId),
      grade: p.gradeId ? (codes.get(p.gradeId) ?? "") : "",
      position: p.positionId ? (codes.get(p.positionId) ?? "") : "",
      duty: p.dutyId ? (codes.get(p.dutyId) ?? "") : "",
    }));
  const page = Math.max(1, Math.floor(filter.page ?? 1));
  return {
    total: rows.length,
    rows: rows.slice((page - 1) * PAGE, page * PAGE),
    page,
    hasMore: rows.length > page * PAGE,
    orgs: all.map((o) => ({ id: o.id, label: pathOf(o.id) || o.name })),
  };
}

// ---- 사원 상세 보조 ----

// 조직 ID → 가장 최근 확정 이름(이력 표시용. 승인대기 이름은 쓰지 않음)
export async function loadOrgNames(tx: Tx) {
  const rows = await tx
    .select({ orgId: orgFacts.orgId, name: orgFacts.textValue })
    .from(orgFacts)
    .where(and(eq(orgFacts.dimension, "name"), eq(orgFacts.active, true)))
    .orderBy(asc(orgFacts.effectiveFrom));
  const names = new Map<string, string>();
  for (const r of rows) if (r.name) names.set(r.orgId, r.name);
  return names;
}

const FIELD_LABELS: Record<string, string> = {
  name: "이름",
  empNo: "사번",
  orgId: "조직",
  codeId: "값",
  effectiveFrom: "효력일",
  effectiveTo: "종료일",
};

// 사원 한 명의 정정 이력(사원 자체 + 그 사원의 이력 항목). HR 담당자만(PRD 14.4-3).
export async function employeeCorrections(tx: Tx, employeeId: string) {
  await requirePermission(tx, "hr", { action: "correction.list" });
  await requireEmployeeInScope(tx, employeeId, { action: "correction.list" });
  const factIds = (
    await tx.select({ id: empFacts.id }).from(empFacts).where(eq(empFacts.employeeId, employeeId))
  ).map((f) => f.id);
  const rows = await tx
    .select()
    .from(corrections)
    .where(inArray(corrections.targetId, [employeeId, ...factIds]))
    .orderBy(desc(corrections.createdAt));
  const emails = await userEmails(
    tx,
    rows.map((r) => r.correctedBy),
  );
  return rows.map((r) => ({
    id: r.id,
    at: r.createdAt,
    field: FIELD_LABELS[r.field] ?? r.field,
    before: r.beforeValue,
    after: r.afterValue,
    reason: r.reason,
    by: r.correctedBy ? (emails.get(r.correctedBy) ?? null) : null,
  }));
}
