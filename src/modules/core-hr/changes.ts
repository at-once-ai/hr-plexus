import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { lockTimeline } from "@/db/timeline-lock";
import { LIMITS } from "@/lib/input";
import {
  AccessDeniedError,
  asSystem,
  currentActor,
  requireEmployeeInScope,
  requireOrgInScope,
  requirePermission,
  todayOf,
} from "@/modules/auth";
import { recordCancelEvents, recordConfirmEvents } from "./change-events";
import { validateFactCodes } from "./codes";
import { addDays } from "./dates";
import { CoreHrError, checkLengths } from "./errors";
import { assignOrgCodes, autoEmpNosByDate, existingEmpNos } from "./org-codes";
import { type EmployeeState, loadEmployeeStates, loadOrgStates, type OrgState } from "./queries";
import { changes, codes, empFacts, employees, organizations, orgFacts } from "./schema";
import type { Tx } from "./tenant";

// 승인 절차(PRD 14.4-4): 건을 만들고(승인대기) 항목을 담은 뒤 확정·반려·취소한다.
// 한 건의 모든 항목은 건의 효력일에 함께 반영된다(일괄 건, PRD 14.4-9).
// 권한(PRD 14.4-10): 발령은 HR 담당자(지정 범위 HR은 범위 안 사원만), 조직 변경은 전사 범위 HR.

type Change = typeof changes.$inferSelect;
// 항목의 효력일은 건의 효력일이다. 예외: 데이터 이관의 휴직자 복직(복직 예정일부터 재직, PRD 14.4-12)
type NewEmpFact = Omit<typeof empFacts.$inferInsert, "changeId" | "effectiveFrom"> & {
  effectiveFrom?: string;
};
type NewOrgFact = Omit<typeof orgFacts.$inferInsert, "changeId" | "effectiveFrom">;

export async function createChange(
  tx: Tx,
  input: {
    kind: "hire" | "personnel" | "org" | "batch" | "migration";
    effectiveDate: string;
    title?: string;
  },
) {
  await lockTimeline(tx);
  checkLengths([["발령 제목", input.title, LIMITS.name]]);
  const all = input.kind === "org" || input.kind === "migration";
  await requirePermission(tx, all ? "hr.all" : "hr", { action: "change.create" });
  const [row] = await tx.insert(changes).values(input).returning({ id: changes.id });
  return row.id;
}

async function getChange(tx: Tx, changeId: string): Promise<Change> {
  const [change] = await tx.select().from(changes).where(eq(changes.id, changeId));
  if (!change) throw new CoreHrError("CHANGE_NOT_FOUND", "발령을 찾을 수 없습니다.");
  return change;
}

async function pendingChange(tx: Tx, changeId: string) {
  await lockTimeline(tx);
  const change = await getChange(tx, changeId);
  if (change.status !== "pending") {
    throw new CoreHrError("CHANGE_NOT_PENDING", "승인대기 상태인 발령만 바꿀 수 있습니다.");
  }
  return change;
}

async function getRootOrgId(tx: Tx) {
  const [root] = await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.isRoot, true));
  return root.id;
}

// 한 건 안에 같은 대상의 같은 항목이 두 번 들어가지 않게 한다.
async function insertEmpFacts(tx: Tx, change: Change, facts: NewEmpFact[]) {
  if (facts.length === 0) return;
  await validateTenantRefs(tx, facts);
  const keys = new Set<string>();
  const keyOf = (f: { employeeId: string; slot: string; effectiveFrom?: string }) =>
    `${f.employeeId}|${f.slot}|${f.effectiveFrom ?? change.effectiveDate}`;
  for (const f of facts) {
    const key = keyOf(f);
    if (keys.has(key)) throw duplicateInChange();
    keys.add(key);
  }
  const ids = [...new Set(facts.map((f) => f.employeeId))];
  const existing = await tx
    .select({
      employeeId: empFacts.employeeId,
      slot: empFacts.slot,
      effectiveFrom: empFacts.effectiveFrom,
    })
    .from(empFacts)
    .where(and(eq(empFacts.changeId, change.id), inArray(empFacts.employeeId, ids)));
  if (existing.some((e) => keys.has(keyOf(e)))) throw duplicateInChange();

  const rows = facts.map((f) => ({
    ...f,
    changeId: change.id,
    effectiveFrom: f.effectiveFrom ?? change.effectiveDate,
  }));
  for (let i = 0; i < rows.length; i += 1000) {
    await tx.insert(empFacts).values(rows.slice(i, i + 1000));
  }
}

async function insertOrgFacts(tx: Tx, change: Change, facts: NewOrgFact[]) {
  if (facts.length === 0) return;
  await validateTenantRefs(tx, facts);
  const existing = await tx
    .select({ orgId: orgFacts.orgId, dimension: orgFacts.dimension })
    .from(orgFacts)
    .where(eq(orgFacts.changeId, change.id));
  const keys = new Set(existing.map((e) => `${e.orgId}|${e.dimension}`));
  for (const f of facts) {
    const key = `${f.orgId}|${f.dimension}`;
    if (keys.has(key)) throw duplicateInChange();
    keys.add(key);
  }
  await tx
    .insert(orgFacts)
    .values(facts.map((f) => ({ ...f, changeId: change.id, effectiveFrom: change.effectiveDate })));
}

const duplicateInChange = () =>
  new CoreHrError(
    "DUPLICATE_IN_CHANGE",
    "한 발령 안에 같은 대상의 같은 항목이 두 번 들어 있습니다.",
  );

// ---- 사원 등록(입사) ----

export type HireInput = {
  // 비우면 입사연도 4자리 + 그 해 순번 4자리로 자동 생성(PRD 14.4-9 v1.17)
  empNo?: string;
  name: string;
  orgId: string;
  gradeId?: string;
  positionId?: string;
  dutyId?: string;
  employmentTypeId?: string;
  jobId?: string;
  // 데이터 이관(PRD 14.4-12)에서만 쓴다: 실제 입사일(이력은 건의 효력일부터), 휴직 중인 사원과 휴직 마지막 날
  hireDate?: string;
  status?: "active" | "leave";
  leaveEndDate?: string;
};

export async function addHires(tx: Tx, changeId: string, inputs: HireInput[]) {
  await lockTimeline(tx);
  await requirePermission(tx, "hr", { action: "change.hire" });
  const change = await pendingChange(tx, changeId);
  for (const orgId of new Set(inputs.map((i) => i.orgId))) {
    await requireOrgInScope(tx, orgId, { action: "change.hire" });
  }
  if (inputs.length === 0) return [];
  for (const i of inputs) {
    checkLengths([
      ["사번", i.empNo, LIMITS.code],
      ["이름", i.name, LIMITS.name],
    ]);
  }
  const hireDates = inputs.map((i) => i.hireDate ?? change.effectiveDate);
  const missing = inputs.flatMap((i, n) => (i.empNo ? [] : [n]));
  // 사번을 비운 사원은 입사일 순서로(같은 날은 입력 순서) 그 해 순번을 매긴다(PRD 14.4-9)
  const auto = missing.length
    ? autoEmpNosByDate(
        [...(await existingEmpNos(tx)), ...inputs.flatMap((i) => (i.empNo ? [i.empNo] : []))],
        missing.map((n) => hireDates[n]),
      )
    : [];
  const empNos = inputs.map((i) => i.empNo || (auto.shift() as string));
  const created = await tx
    .insert(employees)
    .values(
      inputs.map((i, n) => ({
        empNo: empNos[n],
        name: i.name,
        hireDate: hireDates[n],
      })),
    )
    .returning({ id: employees.id });

  const facts: NewEmpFact[] = [];
  inputs.forEach((input, n) => {
    const employeeId = created[n].id;
    const base = { employeeId };
    facts.push({
      ...base,
      dimension: "status",
      slot: "status",
      textValue: input.status ?? "active",
      effectiveTo: input.leaveEndDate,
    });
    // 휴직 상태로 들어온 사원은 돌아갈 재직 이력이 없으므로 복직 예정일부터 재직을 함께 넣는다
    if (input.status === "leave" && input.leaveEndDate) {
      facts.push({
        ...base,
        dimension: "status",
        slot: "status",
        textValue: "active",
        effectiveFrom: addDays(input.leaveEndDate, 1),
      });
    }
    facts.push({ ...base, dimension: "primary_org", slot: "primary_org", orgId: input.orgId });
    const coded = [
      ["duty", input.dutyId],
      ["grade", input.gradeId],
      ["position", input.positionId],
      ["employment_type", input.employmentTypeId],
      ["job", input.jobId],
    ] as const;
    for (const [dimension, codeId] of coded) {
      if (codeId) facts.push({ ...base, dimension, slot: dimension, codeId });
    }
  });
  await insertEmpFacts(tx, change, facts);
  return created.map((c) => c.id);
}

export async function addHire(tx: Tx, changeId: string, input: HireInput) {
  const [id] = await addHires(tx, changeId, [input]);
  return id;
}

// ---- 발령 ----

async function guardEmployee(tx: Tx, employeeId: string) {
  await lockTimeline(tx);
  await requirePermission(tx, "hr", { action: "change.personnel" });
  await requireEmployeeInScope(tx, employeeId, { action: "change.personnel" });
}

// 바뀐 항목만 넣는다(PRD 14.4-9). 소속을 바꾸면서 직책을 정하지 않으면 직책은 해제된다.
export type PersonnelAction = {
  orgId?: string;
  dutyId?: string | null;
  gradeId?: string;
  positionId?: string;
  employmentTypeId?: string;
  jobId?: string;
  status?: "active" | "leave" | "terminated";
  // 휴직 마지막 날(복직 예정일 전날). 지나면 자동으로 재직 상태로 돌아온다(PRD 14.4-1)
  leaveEndDate?: string;
};

export async function addPersonnelAction(
  tx: Tx,
  changeId: string,
  employeeId: string,
  action: PersonnelAction,
) {
  await guardEmployee(tx, employeeId);
  const change = await pendingChange(tx, changeId);
  const base = { employeeId };
  const facts: NewEmpFact[] = [];

  if (action.orgId) {
    facts.push({ ...base, dimension: "primary_org", slot: "primary_org", orgId: action.orgId });
  }
  const dutyId = action.dutyId !== undefined ? action.dutyId : action.orgId ? null : undefined;
  if (dutyId !== undefined) {
    facts.push({
      ...base,
      dimension: "duty",
      slot: "duty",
      codeId: dutyId,
      ended: dutyId === null,
    });
  }
  const coded = [
    ["grade", action.gradeId],
    ["position", action.positionId],
    ["employment_type", action.employmentTypeId],
    ["job", action.jobId],
  ] as const;
  for (const [dimension, codeId] of coded) {
    if (codeId) facts.push({ ...base, dimension, slot: dimension, codeId });
  }
  if (action.leaveEndDate && action.status !== "leave") {
    throw new CoreHrError("INVALID_ACTION", "휴직 종료일은 휴직 발령에만 넣을 수 있습니다.");
  }
  if (action.leaveEndDate && action.leaveEndDate < change.effectiveDate) {
    throw new CoreHrError("INVALID_ACTION", "휴직 종료일은 효력일보다 빠를 수 없습니다.");
  }
  if (action.status === "active") await validateReturn(tx, employeeId, change.effectiveDate);
  if (action.status) {
    facts.push({
      ...base,
      dimension: "status",
      slot: "status",
      textValue: action.status,
      effectiveTo: action.leaveEndDate,
    });
  }
  if (facts.length === 0) {
    throw new CoreHrError("INVALID_ACTION", "발령에 바뀌는 항목이 없습니다.");
  }
  await insertEmpFacts(tx, change, facts);
}

// 겸직(PRD 14.4-5). 종료일을 넣으면 그날까지만 겸직한다.
export async function addConcurrent(
  tx: Tx,
  changeId: string,
  employeeId: string,
  input: { orgId: string; dutyId?: string; endDate?: string },
) {
  await guardEmployee(tx, employeeId);
  const change = await pendingChange(tx, changeId);
  await insertEmpFacts(tx, change, [
    {
      employeeId,
      dimension: "concurrent",
      slot: `concurrent:${input.orgId}`,
      orgId: input.orgId,
      codeId: input.dutyId,
      effectiveTo: input.endDate,
    },
  ]);
}

export async function endConcurrent(tx: Tx, changeId: string, employeeId: string, orgId: string) {
  await guardEmployee(tx, employeeId);
  const change = await pendingChange(tx, changeId);
  await insertEmpFacts(tx, change, [
    { employeeId, dimension: "concurrent", slot: `concurrent:${orgId}`, orgId, ended: true },
  ]);
}

// ---- 조직 변경 ----

export async function addOrgCreate(
  tx: Tx,
  changeId: string,
  input: {
    name: string;
    // 조직 코드. 비우면 자동 부여(PRD 14.4-6)
    code?: string;
    // 비우면 회사 직속(PRD 14.4-9)
    parentId?: string;
    unitId?: string;
    kind?: "regular" | "temporary";
    // 한시 조직의 마지막 날
    endDate?: string;
  },
) {
  await lockTimeline(tx);
  await requirePermission(tx, "hr.all", { action: "change.org" });
  checkLengths([["조직 이름", input.name, LIMITS.name]]);
  const change = await pendingChange(tx, changeId);
  const kind = input.kind ?? (input.endDate ? "temporary" : "regular");
  if (input.endDate && kind !== "temporary") {
    throw new CoreHrError("INVALID_ORG", "종료일은 한시 조직에만 넣을 수 있습니다.");
  }
  const [code] = await assignOrgCodes(tx, [input.code]);
  const [org] = await tx.insert(organizations).values({ code }).returning({ id: organizations.id });
  const parentId = input.parentId ?? (await getRootOrgId(tx));
  const facts: NewOrgFact[] = [
    { orgId: org.id, dimension: "existence", textValue: "open", effectiveTo: input.endDate },
    { orgId: org.id, dimension: "name", textValue: input.name },
    { orgId: org.id, dimension: "parent", refOrgId: parentId },
    { orgId: org.id, dimension: "kind", textValue: kind },
  ];
  if (input.unitId) {
    facts.push({ orgId: org.id, dimension: "unit", codeId: input.unitId });
  }
  await insertOrgFacts(tx, change, facts);
  return org.id;
}

export async function addOrgUpdate(
  tx: Tx,
  changeId: string,
  orgId: string,
  input: { name?: string; parentId?: string; unitId?: string },
) {
  await lockTimeline(tx);
  await requirePermission(tx, "hr.all", { action: "change.org" });
  checkLengths([["조직 이름", input.name, LIMITS.name]]);
  const change = await pendingChange(tx, changeId);
  if (input.parentId && orgId === (await getRootOrgId(tx))) {
    throw new CoreHrError("INVALID_ORG", "최상위 조직(회사)에는 상위 조직을 둘 수 없습니다.");
  }
  const base = { orgId };
  const facts: NewOrgFact[] = [];
  if (input.name) facts.push({ ...base, dimension: "name", textValue: input.name });
  if (input.parentId) facts.push({ ...base, dimension: "parent", refOrgId: input.parentId });
  if (input.unitId) facts.push({ ...base, dimension: "unit", codeId: input.unitId });
  if (facts.length === 0) throw new CoreHrError("INVALID_ORG", "조직 변경 내용이 없습니다.");
  await insertOrgFacts(tx, change, facts);
}

export async function addOrgClose(tx: Tx, changeId: string, orgId: string) {
  await lockTimeline(tx);
  await requirePermission(tx, "hr.all", { action: "change.org" });
  const change = await pendingChange(tx, changeId);
  if (orgId === (await getRootOrgId(tx))) {
    throw new CoreHrError("INVALID_ORG", "최상위 조직(회사)은 폐지할 수 없습니다.");
  }
  await insertOrgFacts(tx, change, [{ orgId, dimension: "existence", textValue: "closed" }]);
}

// ---- 확정·반려·취소 ----

function uniqueViolation(error: unknown): string | null {
  let e = error as { code?: string; message?: string; cause?: unknown } | undefined;
  while (e) {
    if (e.code === "23505") return e.message ?? "";
    e = e.cause as typeof e;
  }
  return null;
}

// 확정·반려·취소 권한: HR 담당자. 조직 변경이 들어 있으면 전사 범위 HR,
// 지정 범위 HR은 건 안의 모든 사원이 범위 안이어야 한다(PRD 14.4-10).
async function authorizeDecision(tx: Tx, changeId: string, action: string) {
  const attempt = { action, targetType: "change", targetId: changeId };
  await requirePermission(tx, "hr", attempt);
  if ((await currentActor(tx))?.kind !== "user") return;
  const result = await asSystem(tx, () =>
    tx.execute(sql`
      select
        exists (select 1 from org_facts where change_id = ${changeId}) as has_org,
        exists (
          select 1 from emp_facts
          where change_id = ${changeId} and not (employee_id = any(app_visible_employees()))
        ) as has_hidden
    `),
  );
  const row = result.rows[0] as { has_org: boolean; has_hidden: boolean };
  if (row.has_org) await requirePermission(tx, "hr.all", attempt);
  if (row.has_hidden) {
    throw new AccessDeniedError("이 발령에 권한 범위 밖의 사원이 들어 있습니다.", attempt);
  }
}

// 확정자는 지정하지 않으면 로그인 사용자다.
const decider = (decidedBy?: string) =>
  decidedBy ?? sql`nullif(current_setting('app.user_id', true), '')`;

export async function confirmChange(tx: Tx, changeId: string, opts: { decidedBy?: string } = {}) {
  await lockTimeline(tx);
  await authorizeDecision(tx, changeId, "change.confirm");
  // 규칙 검사는 고객사 전체를 봐야 하므로 권한 확인 뒤 시스템 문맥으로 처리한다.
  // 저장점 안에서 처리해, 규칙 위반이면 이 건의 확정만 되돌린다.
  await asSystem(tx, () =>
    tx.transaction(async (sp) => {
      await pendingChange(sp, changeId);
      const returns = await sp
        .select({ id: empFacts.employeeId, date: empFacts.effectiveFrom })
        .from(empFacts)
        .innerJoin(employees, eq(empFacts.employeeId, employees.id))
        .where(
          and(
            eq(empFacts.changeId, changeId),
            eq(empFacts.dimension, "status"),
            eq(empFacts.textValue, "active"),
            eq(employees.registered, true),
          ),
        );
      for (const row of returns) await validateReturn(sp, row.id, row.date);
      try {
        await sp.update(empFacts).set({ active: true }).where(eq(empFacts.changeId, changeId));
        await sp.update(orgFacts).set({ active: true }).where(eq(orgFacts.changeId, changeId));
        await sp.execute(sql`
          update employees set registered = true
          where id in (select employee_id from emp_facts where change_id = ${changeId})
        `);
      } catch (error) {
        const message = uniqueViolation(error);
        if (message === null) throw error;
        if (message.includes("employees_emp_no")) {
          throw new CoreHrError("EMP_NO_TAKEN", "이미 사용 중인 사번입니다.");
        }
        throw new CoreHrError(
          "DUPLICATE_SAME_DAY",
          "같은 대상의 같은 항목에 같은 효력일로 확정된 발령이 이미 있습니다.",
        );
      }
      await validateConfirmed(sp, changeId);
      await sp
        .update(changes)
        .set({ status: "confirmed", decidedAt: new Date(), decidedBy: decider(opts.decidedBy) })
        .where(eq(changes.id, changeId));
      // 같은 저장점 안에서 이벤트를 기록한다. 확정이 되돌려지면 이벤트도 남지 않는다(PRD 14.4-11).
      await recordConfirmEvents(sp, changeId);
    }),
  );
}

export async function rejectChange(tx: Tx, changeId: string, opts: { decidedBy?: string } = {}) {
  await lockTimeline(tx);
  await authorizeDecision(tx, changeId, "change.reject");
  await asSystem(tx, async () => {
    await pendingChange(tx, changeId);
    await tx
      .update(changes)
      .set({ status: "rejected", decidedAt: new Date(), decidedBy: decider(opts.decidedBy) })
      .where(eq(changes.id, changeId));
  });
}

// 확정 건은 효력일 전에만 취소할 수 있다(PRD 14.4-4).
export async function cancelChange(
  tx: Tx,
  changeId: string,
  opts: { today?: string; decidedBy?: string } = {},
) {
  await lockTimeline(tx);
  await authorizeDecision(tx, changeId, "change.cancel");
  await asSystem(tx, () =>
    tx.transaction(async (sp) => {
      const change = await getChange(sp, changeId);
      if (change.status !== "confirmed") {
        throw new CoreHrError("CHANGE_NOT_CONFIRMED", "확정된 발령만 취소할 수 있습니다.");
      }
      const today = opts.today ?? (await todayOf(sp));
      const impact = await sp.execute(sql`
        select min(d)::text as date from (
          select effective_from as d from emp_facts where change_id = ${changeId}
          union all select effective_from from org_facts where change_id = ${changeId}
        ) facts
      `);
      const from = (impact.rows[0] as { date: string | null }).date ?? change.effectiveDate;
      if (from <= today) {
        throw new CoreHrError(
          "ALREADY_EFFECTIVE",
          "효력일이 지난 확정 발령은 취소할 수 없습니다. 원래대로 돌리는 발령을 새로 내거나 정정하세요.",
        );
      }
      await sp.update(empFacts).set({ active: false }).where(eq(empFacts.changeId, changeId));
      await sp.update(orgFacts).set({ active: false }).where(eq(orgFacts.changeId, changeId));

      // 이 건으로 입사·신설된 대상을 다른 확정 건이 쓰고 있으면 취소할 수 없다(PRD 14.4-9).
      const dependents = await sp.execute(sql`
        select 1 from emp_facts f
        where f.active and f.employee_id in (
          select f2.employee_id from emp_facts f2
          join employees e on e.id = f2.employee_id
          where f2.change_id = ${changeId} and f2.dimension = 'status' and e.hire_date = ${change.effectiveDate}
        )
        union all
        select 1 from emp_facts f
        where f.active and f.org_id in (
          select org_id from org_facts where change_id = ${changeId} and dimension = 'existence' and text_value = 'open'
        )
        union all
        select 1 from org_facts f
        where f.active and f.ref_org_id in (
          select org_id from org_facts where change_id = ${changeId} and dimension = 'existence' and text_value = 'open'
        )
        limit 1
      `);
      if (dependents.rows.length > 0) {
        throw new CoreHrError(
          "CANCEL_HAS_DEPENDENTS",
          "이 발령으로 등록된 사원이나 신설된 조직을 다른 확정 발령이 쓰고 있어 취소할 수 없습니다.",
        );
      }
      await sp.execute(sql`
        update employees set registered = false
        where id in (select employee_id from emp_facts where change_id = ${changeId})
          and not exists (select 1 from emp_facts f where f.employee_id = employees.id and f.active)
      `);
      await validateClosures(sp, await touchedOrgIds(sp, changeId), new DateCache(sp));
      await validateTimeline(sp, from, new DateCache(sp));
      await sp
        .update(changes)
        .set({ status: "cancelled", decidedAt: new Date(), decidedBy: decider(opts.decidedBy) })
        .where(eq(changes.id, changeId));
      await recordCancelEvents(sp, changeId);
    }),
  );
}

// 같은 사원에게 효력일이 같은 다른 승인대기 건이 있으면 알려준다(PRD 14.4-4).
export async function findWarnings(tx: Tx, changeId: string) {
  await requirePermission(tx, "hr", { action: "change.warnings" });
  const change = await getChange(tx, changeId);
  const mine = tx
    .select({ employeeId: empFacts.employeeId })
    .from(empFacts)
    .where(eq(empFacts.changeId, changeId));
  const rows = await tx
    .selectDistinct({ employeeId: empFacts.employeeId, otherChangeId: changes.id })
    .from(empFacts)
    .innerJoin(changes, eq(changes.id, empFacts.changeId))
    .where(
      and(
        ne(changes.id, changeId),
        eq(changes.status, "pending"),
        eq(changes.effectiveDate, change.effectiveDate),
        inArray(empFacts.employeeId, mine),
      ),
    );
  return rows.map((r) => ({
    ...r,
    message: "같은 사원에게 효력일이 같은 승인대기 발령이 또 있습니다.",
  }));
}

// ---- 확정 시 규칙 검사 ----

// 날짜별 조회 결과를 재사용한다(일괄 건은 같은 날짜를 여러 번 검사함).
export class DateCache {
  private orgs = new Map<string, Map<string, OrgState>>();
  private people = new Map<string, Map<string, EmployeeState>>();
  constructor(private tx: Tx) {}
  async orgsAt(date: string) {
    if (!this.orgs.has(date)) this.orgs.set(date, await loadOrgStates(this.tx, date));
    return this.orgs.get(date) as Map<string, OrgState>;
  }
  async peopleAt(date: string) {
    if (!this.people.has(date)) this.people.set(date, await loadEmployeeStates(this.tx, date));
    return this.people.get(date) as Map<string, EmployeeState>;
  }
}

async function touchedOrgIds(tx: Tx, changeId: string) {
  const result = await tx.execute(sql`
    select org_id from org_facts where change_id = ${changeId}
    union
    select org_id from emp_facts where change_id = ${changeId} and org_id is not null
  `);
  return (result.rows as { org_id: string }[]).map((r) => r.org_id);
}

async function validateConfirmed(tx: Tx, changeId: string) {
  const change = await getChange(tx, changeId);
  const date = change.effectiveDate;
  const cache = new DateCache(tx);
  const orgs = await cache.orgsAt(date);
  const people = await cache.peopleAt(date);
  const eFacts = await tx.select().from(empFacts).where(eq(empFacts.changeId, changeId));
  const oFacts = await tx.select().from(orgFacts).where(eq(orgFacts.changeId, changeId));

  await validateFactCodes(tx, [...eFacts, ...oFacts]);

  // 발령 대상 사원은 효력일에 입사해 있어야 하고, 배치 조직은 효력일에 있어야 한다.
  for (const f of eFacts) {
    if (!people.has(f.employeeId)) {
      throw new CoreHrError(
        "EMPLOYEE_NOT_HIRED",
        "효력일에 입사 전인 사원에게는 발령할 수 없습니다.",
      );
    }
    if (f.orgId && !f.ended && !orgs.has(f.orgId)) {
      throw new CoreHrError("ORG_NOT_OPEN", "효력일에 없는 조직으로는 발령할 수 없습니다.", {
        orgId: f.orgId,
      });
    }
  }

  // 폐지 검사를 먼저 해서 남은 인원·하위 조직 목록을 보여준다(상위 조직 없음 오류보다 구체적).
  await validateClosures(tx, await touchedOrgIds(tx, changeId), cache);

  // 조직 변경: 대상 조직과 상위 조직이 효력일에 있어야 하고, 상하 관계가 돌면 안 된다.
  for (const f of oFacts) {
    if (f.dimension === "existence") continue;
    if (!orgs.has(f.orgId)) {
      throw new CoreHrError("ORG_NOT_OPEN", "효력일에 없는 조직은 바꿀 수 없습니다.");
    }
  }
  await validateTimeline(tx, date, cache);
}

// 그 날의 모든 조직은 상위 조직이 있어야 하고, 상하 관계가 돌면 안 된다.
export function validateOrgTree(orgs: Map<string, OrgState>) {
  for (const org of orgs.values()) {
    if (org.isRoot) continue;
    const seen = new Set<string>([org.orgId]);
    let parent = org.parentId ? orgs.get(org.parentId) : undefined;
    if (!parent) {
      throw new CoreHrError("PARENT_NOT_OPEN", `"${org.name}"의 상위 조직이 효력일에 없습니다.`);
    }
    while (!parent.isRoot) {
      if (seen.has(parent.orgId)) {
        throw new CoreHrError("ORG_CYCLE", "조직의 상하 관계가 순환합니다.");
      }
      seen.add(parent.orgId);
      const next: OrgState | undefined = parent.parentId ? orgs.get(parent.parentId) : undefined;
      if (!next) {
        throw new CoreHrError(
          "PARENT_NOT_OPEN",
          `"${parent.name}"의 상위 조직이 효력일에 없습니다.`,
        );
      }
      parent = next;
    }
  }
}

// 조직이 끝나는 날(폐지일, 한시 조직 종료일 다음 날)에 주 소속 인원이나 하위 조직이
// 남아 있으면 안 된다(PRD 14.4-1).
export async function validateClosures(tx: Tx, orgIds: string[], cache: DateCache) {
  if (orgIds.length === 0) return;
  const facts = await tx
    .select()
    .from(orgFacts)
    .where(
      and(
        inArray(orgFacts.orgId, orgIds),
        eq(orgFacts.active, true),
        eq(orgFacts.dimension, "existence"),
      ),
    );
  for (const f of facts) {
    let closeDate: string | null = null;
    if (f.textValue === "closed") closeDate = f.effectiveFrom;
    else if (f.effectiveTo) closeDate = addDays(f.effectiveTo, 1);
    if (!closeDate) continue;

    const people = await cache.peopleAt(closeDate);
    const remaining = [...people.values()].filter(
      (p) => p.primaryOrgId === f.orgId && (p.status === "active" || p.status === "leave"),
    );
    if (remaining.length > 0) {
      throw new CoreHrError(
        "ORG_HAS_MEMBERS",
        `조직이 끝나는 날(${closeDate})에 주 소속 인원 ${remaining.length}명이 남아 있습니다. 재배치 발령을 먼저 하세요.`,
        { orgId: f.orgId, members: remaining.map((p) => ({ id: p.employeeId, name: p.name })) },
      );
    }
    const orgs = await cache.orgsAt(closeDate);
    const children = [...orgs.values()].filter((o) => o.parentId === f.orgId);
    if (children.length > 0) {
      throw new CoreHrError(
        "ORG_HAS_CHILDREN",
        `조직이 끝나는 날(${closeDate})에 하위 조직이 남아 있습니다.`,
        { orgId: f.orgId, children: children.map((o) => o.name) },
      );
    }
  }
}

async function validateReturn(tx: Tx, employeeId: string, date: string) {
  const previous = await loadEmployeeStates(tx, addDays(date, -1), [employeeId]);
  if (previous.get(employeeId)?.status !== "leave") {
    throw new CoreHrError(
      "INVALID_ACTION",
      "복직은 휴직 중인 사원만 가능합니다. 퇴사자는 별도 재입사 절차가 필요합니다.",
    );
  }
}

// 효력 시작일과 종료 다음 날에만 상태가 바뀐다. 이력을 옮길 때는 원래 시작일도 포함한다.
export async function validateTimeline(tx: Tx, from: string, cache: DateCache) {
  const statuses = await tx
    .select({ fact: empFacts, kind: changes.kind })
    .from(empFacts)
    .innerJoin(changes, eq(changes.id, empFacts.changeId))
    .where(
      and(
        eq(empFacts.active, true),
        eq(empFacts.dimension, "status"),
        sql`${empFacts.effectiveFrom} >= ${from}`,
      ),
    );
  for (const { fact, kind } of statuses) {
    const previous = (await cache.peopleAt(addDays(fact.effectiveFrom, -1))).get(fact.employeeId);
    if (previous?.status === "terminated" && fact.textValue !== "terminated") {
      throw new CoreHrError(
        "INVALID_ACTION",
        "퇴사자는 일반 발령으로 휴직·복직할 수 없습니다. 별도 재입사 절차가 필요합니다.",
      );
    }
    // 이관의 기준일 스냅샷은 재직 상태를 다시 명시할 수 있다. 일반 복직과 구분한다.
    if (
      kind !== "migration" &&
      kind !== "history" &&
      previous &&
      fact.textValue === "active" &&
      previous.status !== "leave"
    ) {
      throw new CoreHrError("INVALID_ACTION", "복직은 휴직 중인 사원만 가능합니다.");
    }
  }
  const boundaries = await tx.execute(sql`
    select distinct d::text as date from (
      select ${from}::date as d
      union all select effective_from from org_facts where active and dimension in ('parent','existence')
      union all select effective_to + 1 from org_facts where active and dimension in ('parent','existence')
      union all select effective_from from emp_facts where active and dimension in ('status','primary_org')
      union all select effective_to + 1 from emp_facts where active and dimension in ('status','primary_org')
    ) b where d >= ${from}::date order by date
  `);
  for (const { date } of boundaries.rows as { date: string }[]) {
    const orgs = await cache.orgsAt(date);
    validateOrgTree(orgs);
    const previous = await cache.peopleAt(addDays(date, -1));
    for (const person of (await cache.peopleAt(date)).values()) {
      if (
        previous.get(person.employeeId)?.status === "terminated" &&
        person.status !== "terminated"
      ) {
        throw new CoreHrError(
          "INVALID_ACTION",
          "퇴사 뒤 재직·휴직 상태를 되살릴 수 없습니다. 별도 재입사 절차가 필요합니다.",
        );
      }
      if (
        person.status !== "terminated" &&
        (!person.primaryOrgId || !orgs.has(person.primaryOrgId))
      ) {
        throw new CoreHrError(
          "ORG_NOT_OPEN",
          `${date}에 재직·휴직 사원의 유효한 주 소속이 필요합니다.`,
        );
      }
    }
  }
}

async function validateTenantRefs(
  tx: Tx,
  facts: { orgId?: string | null; refOrgId?: string | null; codeId?: string | null }[],
) {
  const orgIds = new Set(
    facts.flatMap((f) => [f.orgId, f.refOrgId].filter((id): id is string => !!id)),
  );
  if (
    orgIds.size &&
    (
      await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(inArray(organizations.id, [...orgIds]))
    ).length !== orgIds.size
  ) {
    throw new CoreHrError("ORG_NOT_OPEN", "지정할 수 없는 조직입니다.");
  }
  const ids = new Set(facts.flatMap((f) => (f.codeId ? [f.codeId] : [])));
  if (
    ids.size &&
    (
      await tx
        .select({ id: codes.id })
        .from(codes)
        .where(inArray(codes.id, [...ids]))
    ).length !== ids.size
  ) {
    throw new CoreHrError("CODE_NOT_VALID", "지정할 수 없는 코드입니다.");
  }
}
