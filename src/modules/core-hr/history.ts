import { and, eq, inArray, sql } from "drizzle-orm";
import { LIMITS } from "@/lib/input";
import { asSystem, requirePermission } from "@/modules/auth";
import { DateCache, validateClosures, validateOrgTree } from "./changes";
import { listCodes } from "./codes";
import { CoreHrError, checkLengths } from "./errors";
import { assignOrgCodes } from "./org-codes";
import { loadEmployeeStates, loadOrgStates, migrationInfo } from "./queries";
import { changes, codes, empFacts, employees, organizations, orgFacts } from "./schema";
import type { Tx } from "./tenant";

// 과거 이력 이관(PRD 14.4-12, 0-5b): 표준 이관을 마친 고객사가 기준일 전날까지의 이력을 채운다.
// - 건 하나(kind=history)에 날짜가 서로 다른 이력을 담는다. 기준일 상태는 바꾸지 않는다.
//   기준일에 없는 값(직책 등)이 과거에 있으면 기준일에 "끝남" 이력을 함께 넣어 기준일 상태를 지킨다.
// - 확정은 바로 하고 이벤트를 내지 않는다. 건 전체를 되돌릴 수 있다(14.4-4 예외).
// - 행 단위 규칙 검사는 이관 모듈이 파일을 읽으며 하고, 여기서는 반영 뒤 DB 기준으로 한 번 더 확인한다.
// 권한: 전사 범위 HR(PRD 14.4-12).

type NewOrgFact = Omit<typeof orgFacts.$inferInsert, "changeId">;
type NewEmpFact = Omit<typeof empFacts.$inferInsert, "changeId">;

async function guard(tx: Tx, action: string) {
  await requirePermission(tx, "hr.all", { action });
}

// 반영된 과거 이력 건. from은 과거 이력의 가장 이른 날짜(건의 효력일)
export async function historyInfo(tx: Tx) {
  const [row] = await tx
    .select({ changeId: changes.id, from: changes.effectiveDate, decidedAt: changes.decidedAt })
    .from(changes)
    .where(and(eq(changes.kind, "history"), eq(changes.status, "confirmed")));
  return row ?? null;
}

// 조회할 수 있는 데이터가 시작되는 날. 이 날 전은 "이관 전 데이터 없음"(PRD 14.4-12).
// 데이터 이관을 하지 않은 고객사는 null(처음부터 입사 등록으로 넣음)
export async function dataStartDate(tx: Tx) {
  const history = await historyInfo(tx);
  if (history) return history.from;
  return (await migrationInfo(tx))?.baseDate ?? null;
}

export async function startHistory(tx: Tx, input: { from: string; title: string }) {
  await guard(tx, "history.create");
  checkLengths([["건 제목", input.title, LIMITS.name]]);
  const migration = await migrationInfo(tx);
  if (!migration) {
    throw new CoreHrError(
      "NO_MIGRATION",
      "표준 데이터 이관을 마친 고객사만 과거 이력을 올릴 수 있습니다.",
    );
  }
  if (await historyInfo(tx)) {
    throw new CoreHrError(
      "HISTORY_EXISTS",
      "이미 반영된 과거 이력이 있습니다. 다시 올리려면 먼저 되돌리세요.",
    );
  }
  if (input.from >= migration.baseDate) {
    throw new CoreHrError(
      "NOT_BEFORE_BASE",
      "과거 이력은 이관 기준일 전날까지만 넣을 수 있습니다.",
    );
  }
  const [row] = await tx
    .insert(changes)
    .values({ kind: "history", effectiveDate: input.from, title: input.title })
    .returning({ id: changes.id });
  return row.id;
}

async function pendingHistory(tx: Tx, changeId: string) {
  const [change] = await tx.select().from(changes).where(eq(changes.id, changeId));
  if (change?.kind !== "history" || change.status !== "pending") {
    throw new CoreHrError("CHANGE_NOT_PENDING", "승인대기 상태인 과거 이력 건이 아닙니다.");
  }
  return change;
}

// 과거에만 쓰던 코드. 사용 종료일이 있어야 한다.
export async function addHistoryCode(
  tx: Tx,
  changeId: string,
  input: {
    kind: (typeof codes.$inferInsert)["kind"];
    code: string;
    name: string;
    isLeader?: boolean;
    validFrom: string;
    validTo: string;
  },
) {
  await guard(tx, "history.code");
  await pendingHistory(tx, changeId);
  checkLengths([
    ["코드", input.code, LIMITS.code],
    ["코드 이름", input.name, LIMITS.name],
  ]);
  const [row] = await tx
    .insert(codes)
    .values({ ...input, changeId })
    .returning({ id: codes.id });
  return row.id;
}

// 과거에만 있던 조직. 조직 코드는 적은 것을 쓰고 비우면 자동 부여(14.4-6). 이력은 addHistoryFacts로 넣는다.
export async function addHistoryOrgs(tx: Tx, changeId: string, codes: (string | null)[]) {
  await guard(tx, "history.org");
  await pendingHistory(tx, changeId);
  if (codes.length === 0) return [];
  const assigned = await assignOrgCodes(tx, codes);
  const rows = await tx
    .insert(organizations)
    .values(assigned.map((code) => ({ code })))
    .returning({ id: organizations.id });
  return rows.map((r) => r.id);
}

// 퇴사자. 이력은 addHistoryFacts로 넣는다. 로그인 계정은 만들지 않는다.
export async function addHistoryEmployees(
  tx: Tx,
  changeId: string,
  inputs: { empNo: string; name: string; hireDate: string }[],
) {
  await guard(tx, "history.employee");
  await pendingHistory(tx, changeId);
  for (const i of inputs) {
    checkLengths([
      ["사번", i.empNo, LIMITS.code],
      ["이름", i.name, LIMITS.name],
    ]);
  }
  const ids: string[] = [];
  for (let i = 0; i < inputs.length; i += 1000) {
    const rows = await tx
      .insert(employees)
      .values(inputs.slice(i, i + 1000))
      .returning({ id: employees.id });
    ids.push(...rows.map((r) => r.id));
  }
  return ids;
}

export async function addHistoryFacts(
  tx: Tx,
  changeId: string,
  facts: { org: NewOrgFact[]; emp: NewEmpFact[] },
) {
  await guard(tx, "history.facts");
  await pendingHistory(tx, changeId);
  const org = facts.org.map((f) => ({ ...f, changeId }));
  const emp = facts.emp.map((f) => ({ ...f, changeId }));
  for (let i = 0; i < org.length; i += 1000) {
    await tx.insert(orgFacts).values(org.slice(i, i + 1000));
  }
  for (let i = 0; i < emp.length; i += 1000) {
    await tx.insert(empFacts).values(emp.slice(i, i + 1000));
  }
}

// 기준일 상태 비교용. 퇴사자는 기준일에 퇴사 상태로 나오므로 재직(휴직 포함)만 비교한다.
const stateKey = (orgs: Map<string, unknown>, people: Map<string, { status: string }>) =>
  JSON.stringify([
    [...orgs.entries()].sort(),
    [...people.entries()].filter(([, p]) => p.status !== "terminated").sort(),
  ]);

// 확정: 항목을 켜고, 기준일 상태가 그대로인지와 시점 규칙을 DB 기준으로 확인한다. 이벤트는 내지 않는다.
export async function confirmHistory(tx: Tx, changeId: string) {
  await guard(tx, "history.confirm");
  await asSystem(tx, () =>
    tx.transaction(async (sp) => {
      await pendingHistory(sp, changeId);
      const migration = await migrationInfo(sp);
      if (!migration) {
        throw new CoreHrError(
          "NO_MIGRATION",
          "표준 데이터 이관을 마친 고객사만 과거 이력을 올릴 수 있습니다.",
        );
      }
      const base = migration.baseDate;
      const before = stateKey(await loadOrgStates(sp, base), await loadEmployeeStates(sp, base));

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
          "같은 대상의 같은 항목에 같은 효력일 이력이 이미 있습니다.",
        );
      }

      await validateHistory(sp, changeId, base);
      const after = stateKey(await loadOrgStates(sp, base), await loadEmployeeStates(sp, base));
      if (before !== after) {
        throw new CoreHrError("BASE_STATE_CHANGED", "과거 이력이 이관 기준일 상태를 바꿉니다.");
      }
      await sp
        .update(changes)
        .set({
          status: "confirmed",
          decidedAt: new Date(),
          decidedBy: sql`nullif(current_setting('app.user_id', true), '')`,
        })
        .where(eq(changes.id, changeId));
    }),
  );
}

function uniqueViolation(error: unknown): string | null {
  let e = error as { code?: string; message?: string; cause?: unknown } | undefined;
  while (e) {
    if (e.code === "23505") return e.message ?? "";
    e = e.cause as typeof e;
  }
  return null;
}

// 조직 존속 이력으로 그 날 조직이 있는지 계산한다(날짜마다 DB를 다시 읽지 않도록 메모리에서).
async function openChecker(tx: Tx) {
  const rows = await tx
    .select()
    .from(orgFacts)
    .where(and(eq(orgFacts.active, true), eq(orgFacts.dimension, "existence")));
  const byOrg = Map.groupBy(rows, (r) => r.orgId);
  for (const list of byOrg.values()) {
    list.sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1));
  }
  return (orgId: string, date: string) => {
    const f = byOrg
      .get(orgId)
      ?.find((r) => r.effectiveFrom <= date && (!r.effectiveTo || r.effectiveTo >= date));
    return f?.textValue === "open";
  };
}

async function validateHistory(tx: Tx, changeId: string, base: string) {
  const eFacts = await tx.select().from(empFacts).where(eq(empFacts.changeId, changeId));
  const oFacts = await tx.select().from(orgFacts).where(eq(orgFacts.changeId, changeId));

  // 기준일의 "끝남" 이력 말고는 모두 기준일 전이어야 한다
  for (const f of [...eFacts, ...oFacts]) {
    const closing = f.effectiveFrom === base && ("ended" in f ? f.ended : f.codeId === null);
    if (f.effectiveFrom >= base && !closing) {
      throw new CoreHrError(
        "NOT_BEFORE_BASE",
        "과거 이력은 이관 기준일 전날까지만 넣을 수 있습니다.",
      );
    }
    if (f.effectiveTo && f.effectiveTo >= base) {
      throw new CoreHrError("NOT_BEFORE_BASE", "과거 이력의 종료일은 이관 기준일 전이어야 합니다.");
    }
  }

  // 코드는 그 날 사용 중이어야 한다
  const codeById = new Map((await listCodes(tx)).map((c) => [c.id, c]));
  for (const f of [...eFacts, ...oFacts]) {
    if (!f.codeId) continue;
    const code = codeById.get(f.codeId);
    const date = f.effectiveFrom;
    if (!code || code.validFrom > date || (code.validTo && code.validTo < date)) {
      throw new CoreHrError("CODE_NOT_VALID", `효력일(${date})에 쓸 수 없는 코드입니다.`, {
        codeId: f.codeId,
      });
    }
  }

  // 입사 전 발령 불가. 사원별 첫 상태 날짜를 한 번에 구해 비교한다(행마다 하위 조회를 돌리지 않음)
  const early = await tx.execute(sql`
    select 1 from emp_facts f
    join (
      select employee_id, min(effective_from) as first_day from emp_facts
      where active and dimension = 'status'
      group by employee_id
    ) s on s.employee_id = f.employee_id
    where f.change_id = ${changeId} and f.effective_from < s.first_day
    limit 1
  `);
  if (early.rows.length > 0) {
    throw new CoreHrError(
      "EMPLOYEE_NOT_HIRED",
      "효력일에 입사 전인 사원에게는 발령할 수 없습니다.",
    );
  }

  // 발령한 조직은 그 날 있어야 한다
  const isOpen = await openChecker(tx);
  for (const f of eFacts) {
    if (f.orgId && !f.ended && !isOpen(f.orgId, f.effectiveFrom)) {
      throw new CoreHrError("ORG_NOT_OPEN", "효력일에 없는 조직으로는 발령할 수 없습니다.", {
        orgId: f.orgId,
      });
    }
  }

  // 조직이 바뀌는 날마다 상하 관계를 확인하고, 조직이 끝나는 날 남은 인원·하위 조직을 확인한다
  const cache = new DateCache(tx);
  const dates = [...new Set(oFacts.map((f) => f.effectiveFrom))].filter((d) => d < base);
  for (const date of dates) {
    const orgs = await cache.orgsAt(date);
    for (const f of oFacts) {
      if (f.effectiveFrom === date && f.dimension !== "existence" && !orgs.has(f.orgId)) {
        throw new CoreHrError("ORG_NOT_OPEN", "효력일에 없는 조직은 바꿀 수 없습니다.");
      }
    }
    validateOrgTree(orgs);
  }
  const touched = [
    ...new Set([
      ...oFacts.map((f) => f.orgId),
      ...eFacts.flatMap((f) => (f.orgId ? [f.orgId] : [])),
    ]),
  ];
  await validateClosures(tx, touched, cache);
}

// 되돌리기 전에 보여줄 내용: 이 건의 데이터에 한 정정 건수(PRD 14.4-12)
export async function historyCorrectionCount(tx: Tx, changeId: string) {
  await guard(tx, "history.revert");
  return asSystem(tx, async () => {
    const result = await tx.execute(sql`
      select count(*)::int as n from corrections c
      where (c.target_type = 'emp_fact' and c.target_id in (select id from emp_facts where change_id = ${changeId}))
         or (c.target_type = 'org_fact' and c.target_id in (select id from org_facts where change_id = ${changeId}))
         or (c.target_type = 'employee' and c.target_id in (${createdEmployees(changeId)}))
    `);
    return (result.rows[0] as { n: number }).n;
  });
}

// 이 건이 만든 사원(모든 이력이 이 건에 있는 사원 = 퇴사자)과 조직(과거에만 있던 조직)
// 대상별로 한 번에 묶어 계산한다(이력 한 줄마다 하위 조회를 돌리면 수천 행에서 수십 초 걸림)
const createdEmployees = (changeId: string) => sql`
  select employee_id from emp_facts
  where employee_id in (select employee_id from emp_facts where change_id = ${changeId})
  group by employee_id having bool_and(change_id = ${changeId})`;
const createdOrgs = (changeId: string) => sql`
  select org_id from org_facts
  where org_id in (select org_id from org_facts where change_id = ${changeId})
  group by org_id having bool_and(change_id = ${changeId})`;

// 건 전체 되돌리기(PRD 14.4-12): 이 건이 넣은 이력·퇴사자·과거 조직·과거 코드를 지운다.
// 이 건의 데이터에 한 정정 이력은 지우지 않고 남는다(감사 로그에도 남음). 이벤트는 내지 않는다.
export async function revertHistory(tx: Tx, changeId: string, input: { reason: string }) {
  await guard(tx, "history.revert");
  if (!input.reason?.trim()) {
    throw new CoreHrError("REASON_REQUIRED", "되돌리는 사유를 입력하세요.");
  }
  checkLengths([["되돌리는 사유", input.reason, LIMITS.text]]);
  await asSystem(tx, () =>
    tx.transaction(async (sp) => {
      const [change] = await sp.select().from(changes).where(eq(changes.id, changeId));
      if (change?.kind !== "history" || change.status !== "confirmed") {
        throw new CoreHrError("CHANGE_NOT_CONFIRMED", "반영된 과거 이력 건만 되돌릴 수 있습니다.");
      }
      const people = (await sp.execute(createdEmployees(changeId))).rows.map(
        (r) => (r as { employee_id: string }).employee_id,
      );
      const orgs = (await sp.execute(createdOrgs(changeId))).rows.map(
        (r) => (r as { org_id: string }).org_id,
      );
      // 다른 건이 퇴사자나 과거 조직을 쓰고 있으면 되돌릴 수 없다(14.4-9 의존 건 규칙과 같은 방식)
      const dependents = await sp.execute(sql`
        select 1 from emp_facts f where f.change_id <> ${changeId} and f.org_id in (${createdOrgs(changeId)})
        union all
        select 1 from org_facts f where f.change_id <> ${changeId} and f.ref_org_id in (${createdOrgs(changeId)})
        union all
        select 1 from emp_facts f where f.change_id <> ${changeId} and f.code_id in (select id from codes where change_id = ${changeId})
        union all
        select 1 from org_facts f where f.change_id <> ${changeId} and f.code_id in (select id from codes where change_id = ${changeId})
        limit 1
      `);
      if (dependents.rows.length > 0) {
        throw new CoreHrError(
          "REVERT_HAS_DEPENDENTS",
          "다른 건이 이 과거 이력의 조직이나 코드를 쓰고 있어 되돌릴 수 없습니다.",
        );
      }
      await sp.delete(empFacts).where(eq(empFacts.changeId, changeId));
      await sp.delete(orgFacts).where(eq(orgFacts.changeId, changeId));
      if (people.length > 0) await sp.delete(employees).where(inArray(employees.id, people));
      if (orgs.length > 0) await sp.delete(organizations).where(inArray(organizations.id, orgs));
      await sp.delete(codes).where(eq(codes.changeId, changeId));
      await sp
        .update(changes)
        .set({
          status: "cancelled",
          decidedAt: new Date(),
          decidedBy: sql`nullif(current_setting('app.user_id', true), '')`,
        })
        .where(eq(changes.id, changeId));
    }),
  );
}

// 정정할 이력이 과거 이력 건의 것인지. 과거 이력은 기준일 전날까지만 고칠 수 있고 정정 이벤트를 내지 않는다
// (PRD 14.4-11 예외).
export async function historyFactGuard(
  tx: Tx,
  changeId: string,
  values: { effectiveFrom?: string; effectiveTo?: string | null },
) {
  const [change] = await asSystem(tx, () =>
    tx.select({ kind: changes.kind }).from(changes).where(eq(changes.id, changeId)),
  );
  if (change?.kind !== "history") return false;
  const base = (await asSystem(tx, () => migrationInfo(tx)))?.baseDate;
  const late = [values.effectiveFrom, values.effectiveTo].some((d) => d && base && d >= base);
  if (late) {
    throw new CoreHrError(
      "NOT_BEFORE_BASE",
      "과거 이력은 이관 기준일 전날까지만 고칠 수 있습니다.",
    );
  }
  return true;
}
