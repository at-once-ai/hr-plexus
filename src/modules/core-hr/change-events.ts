import { and, eq, inArray } from "drizzle-orm";
import { todayOf } from "@/modules/auth";
import {
  type EmitCheck,
  type EventKind,
  emitDue,
  listEvents,
  type NewEvent,
  recordEvents,
  replaceScheduled,
  voidScheduled,
} from "@/modules/events";
import { listCodes } from "./codes";
import { addDays } from "./dates";
import { type EmployeeState, loadEmployeeStates, loadOrgStates, type OrgState } from "./queries";
import { changes, corrections, empFacts, employees, orgFacts } from "./schema";
import type { Tx } from "./tenant";

// Core HR 변경을 이벤트로 낸다(PRD 14.4-11). 건 확정·취소·정정과 같은 트랜잭션에서 기록한다.
// 항목 값은 { id, name } 형태로 담는다(받는 모듈이 다시 조회하지 않아도 되게).

type Ref = { id: string; name: string } | null;
type Fact = typeof empFacts.$inferSelect;
type Change = typeof changes.$inferSelect;

const ITEM_OF: Record<string, string> = {
  primary_org: "org",
  grade: "grade",
  position: "position",
  duty: "duty",
  job: "job",
  employment_type: "employment_type",
};

async function lookups(tx: Tx, date: string) {
  const prev = addDays(date, -1);
  const orgsNow = await loadOrgStates(tx, date);
  const orgsPrev = await loadOrgStates(tx, prev);
  const codes = new Map((await listCodes(tx)).map((c) => [c.id, c]));
  const orgRef = (id: string | null | undefined): Ref =>
    id ? { id, name: orgsNow.get(id)?.name ?? orgsPrev.get(id)?.name ?? "" } : null;
  const codeRef = (id: string | null | undefined): Ref =>
    id ? { id, name: codes.get(id)?.name ?? "" } : null;
  return { prev, orgsNow, orgsPrev, orgRef, codeRef };
}

function employeeItem(
  f: Fact,
  before: EmployeeState | undefined,
  l: Awaited<ReturnType<typeof lookups>>,
) {
  switch (f.dimension) {
    case "status":
      return { item: "status", before: before?.status ?? null, after: f.textValue };
    case "primary_org":
      return { item: "org", before: l.orgRef(before?.primaryOrgId), after: l.orgRef(f.orgId) };
    case "concurrent": {
      const prior = before?.concurrents.find((c) => c.orgId === f.orgId);
      return {
        item: "concurrent",
        org: l.orgRef(f.orgId),
        before: prior ? { duty: l.codeRef(prior.dutyId) } : null,
        after: f.ended ? null : { duty: l.codeRef(f.codeId), endDate: f.effectiveTo },
      };
    }
    default: {
      const key = {
        duty: "dutyId",
        grade: "gradeId",
        position: "positionId",
        employment_type: "employmentTypeId",
        job: "jobId",
      }[f.dimension] as keyof EmployeeState;
      return {
        item: ITEM_OF[f.dimension],
        before: l.codeRef(before?.[key] as string | null | undefined),
        after: f.ended ? null : l.codeRef(f.codeId),
      };
    }
  }
}

function employeeKind(statusFact: Fact | undefined, before: EmployeeState | undefined): EventKind {
  if (!statusFact) return "personnel";
  if (!before) return "hire";
  if (statusFact.textValue === "leave") return "leave";
  if (statusFact.textValue === "terminated") return "terminate";
  return "return";
}

function orgItems(
  facts: (typeof orgFacts.$inferSelect)[],
  org: OrgState | undefined,
  l: Awaited<ReturnType<typeof lookups>>,
) {
  return facts.map((f) => {
    switch (f.dimension) {
      case "existence":
        return { item: f.textValue === "open" ? "created" : "closed", endDate: f.effectiveTo };
      case "name":
        return { item: "name", before: org?.name ?? null, after: f.textValue };
      case "parent":
        return { item: "parent", before: l.orgRef(org?.parentId), after: l.orgRef(f.refOrgId) };
      case "unit":
        return { item: "unit", before: l.codeRef(org?.unitId), after: l.codeRef(f.codeId) };
      default:
        return { item: "kind", before: org?.kind ?? null, after: f.textValue };
    }
  });
}

// 건이 확정될 때: 확정 이벤트(바로 발생)와 효력 발생 이벤트(예정), 자동 종료 이벤트(예정)
async function changeEvents(tx: Tx, change: Change): Promise<NewEvent[]> {
  const date = change.effectiveDate;
  const l = await lookups(tx, date);
  const facts = await tx.select().from(empFacts).where(eq(empFacts.changeId, change.id));
  const oFacts = await tx.select().from(orgFacts).where(eq(orgFacts.changeId, change.id));
  const list: NewEvent[] = [];
  const base = { changeId: change.id, effectiveDate: date };
  const batch = change.kind === "batch";
  // 데이터 이관(PRD 14.4-12): 사원·조직별 확정·효력 발생 이벤트 대신 "데이터 이관 완료" 1건.
  // 이관 뒤에 일어날 자동 종료(복직, 겸직 종료, 한시 조직 종료)는 그대로 낸다.
  const migration = change.kind === "migration";
  if (migration) {
    list.push({
      kind: "migration",
      phase: "effective",
      subjectType: "tenant",
      subjectId: change.tenantId,
      ...base,
      payload: {
        title: change.title,
        employees: new Set(facts.map((f) => f.employeeId)).size,
        orgs: new Set(oFacts.map((f) => f.orgId)).size,
      },
    });
  }

  // 조직 이벤트를 먼저 낸다(구조가 바뀐 뒤 사람이 옮겨 간다)
  const byOrg = Map.groupBy(oFacts, (f) => f.orgId);
  for (const [orgId, fs] of byOrg) {
    const org = l.orgsPrev.get(orgId);
    const name = l.orgsNow.get(orgId)?.name ?? org?.name ?? "";
    const payload = {
      name,
      title: change.title,
      batch,
      factIds: fs.map((f) => f.id),
      items: orgItems(fs, org, l),
    };
    const subject = { kind: "org" as const, subjectType: "org" as const, subjectId: orgId };
    if (!migration) {
      list.push({ ...subject, ...base, phase: "confirmed", payload });
      list.push({ ...subject, ...base, phase: "effective", payload });
    }
    const open = fs.find((f) => f.dimension === "existence" && f.textValue === "open");
    if (open?.effectiveTo) {
      list.push({
        ...subject,
        changeId: change.id,
        phase: "effective",
        effectiveDate: addDays(open.effectiveTo, 1),
        payload: { name, auto: true, orgFactId: open.id, items: [{ item: "closed" }] },
      });
    }
  }

  const ids = [...new Set(facts.map((f) => f.employeeId))];
  if (ids.length === 0) return list;
  const before = await loadEmployeeStates(tx, l.prev, ids);
  const people = await tx
    .select({ id: employees.id, name: employees.name, empNo: employees.empNo })
    .from(employees)
    .where(inArray(employees.id, ids));
  const byEmployee = Map.groupBy(facts, (f) => f.employeeId);
  for (const person of people) {
    const fs = byEmployee.get(person.id) ?? [];
    const prior = before.get(person.id);
    // 효력일의 상태 항목(데이터 이관 휴직자는 복직 예정일의 재직 항목이 따로 있음)
    const statusFact = fs.find((f) => f.dimension === "status" && f.effectiveFrom === date);
    const kind = employeeKind(statusFact, prior);
    const subject = { subjectType: "employee" as const, subjectId: person.id };
    const who = { name: person.name, empNo: person.empNo };
    const payload: Record<string, unknown> = {
      ...who,
      title: change.title,
      batch,
      factIds: fs.map((f) => f.id),
      // 실제로 바뀐 항목만(예: 직책이 없던 사람의 전보에 따른 직책 해제는 빼기)
      items: fs
        .map((f) => employeeItem(f, prior, l))
        .filter((i) => JSON.stringify(i.before) !== JSON.stringify(i.after)),
    };
    const leaving = kind === "leave" || (migration && statusFact?.textValue === "leave");
    const returnDate =
      leaving && statusFact?.effectiveTo ? addDays(statusFact.effectiveTo, 1) : null;
    if (returnDate) payload.returnDate = returnDate;
    if (!migration) {
      list.push({ ...subject, kind, ...base, phase: "confirmed", payload });
      list.push({ ...subject, kind, ...base, phase: "effective", payload });
    }

    // 휴직 종료일 다음 날 복직, 겸직 종료일 다음 날 겸직 종료
    if (returnDate && statusFact) {
      list.push({
        ...subject,
        kind: "return",
        changeId: change.id,
        phase: "effective",
        effectiveDate: returnDate,
        payload: {
          ...who,
          auto: true,
          leaveFactId: statusFact.id,
          items: [{ item: "status", before: "leave", after: "active" }],
        },
      });
    }
    for (const f of fs) {
      if (f.dimension !== "concurrent" || f.ended || !f.effectiveTo) continue;
      list.push({
        ...subject,
        kind: "personnel",
        changeId: change.id,
        phase: "effective",
        effectiveDate: addDays(f.effectiveTo, 1),
        payload: {
          ...who,
          auto: true,
          concurrentFactId: f.id,
          items: [
            {
              item: "concurrent",
              org: l.orgRef(f.orgId),
              before: { duty: l.codeRef(f.codeId) },
              after: null,
            },
          ],
        },
      });
    }
  }
  return list;
}

// 자동 종료 이벤트는 그날 실제로 끝났는지 발생 시점에 다시 확인한다
// (예: 휴직 중 따로 복직 발령을 냈으면 자동 복직 이벤트는 내지 않는다).
export const autoEventCheck: EmitCheck = async (tx, event) => {
  const payload = event.payload as Record<string, unknown>;
  if (!payload.auto) return true;
  const date = event.effectiveDate;
  const prev = addDays(date, -1);
  if (event.subjectType === "org") {
    return (
      (await loadOrgStates(tx, prev)).has(event.subjectId) &&
      !(await loadOrgStates(tx, date)).has(event.subjectId)
    );
  }
  const before = (await loadEmployeeStates(tx, prev, [event.subjectId])).get(event.subjectId);
  const after = (await loadEmployeeStates(tx, date, [event.subjectId])).get(event.subjectId);
  if (event.kind === "return") return before?.status === "leave" && after?.status === "active";
  const [item] = payload.items as { org: { id: string } }[];
  const has = (s?: EmployeeState) => s?.concurrents.some((c) => c.orgId === item.org.id) ?? false;
  return has(before) && !has(after);
};

export async function recordConfirmEvents(tx: Tx, changeId: string) {
  const [change] = await tx.select().from(changes).where(eq(changes.id, changeId));
  await recordEvents(tx, await changeEvents(tx, change));
  // 효력일이 오늘이거나 지난 건은 바로 효력 발생
  await emitDue(tx, { today: await todayOf(tx), changeId, check: autoEventCheck });
}

// 효력일 전 취소: 예정 이벤트를 무효로 하고 대상마다 취소 이벤트를 낸다.
export async function recordCancelEvents(tx: Tx, changeId: string) {
  await voidScheduled(tx, changeId);
  const confirmed = await listEvents(tx, { changeId, phase: "confirmed" });
  await recordEvents(
    tx,
    confirmed.map((e) => ({
      kind: e.kind,
      phase: "cancelled" as const,
      subjectType: e.subjectType as "employee" | "org",
      subjectId: e.subjectId,
      changeId,
      effectiveDate: e.effectiveDate,
      payload: { ...(e.payload as Record<string, unknown>), cancelledEventId: e.id },
    })),
  );
}

// 정정 이벤트(PRD 14.4-11): 효력일, 소속, 직급, 고용형태, 직책, 직무.
// 효력 발생 전 이력의 효력일·휴직 종료일·겸직 종료일을 고치면 예정 이벤트 날짜도 바꾼다.
export async function recordCorrectionEvents(tx: Tx, before: Fact, after: Fact) {
  if (!before.active) return;
  const items: Record<string, unknown>[] = [];
  const l = await lookups(tx, after.effectiveFrom);
  const item = ITEM_OF[before.dimension];
  if (item && (before.orgId !== after.orgId || before.codeId !== after.codeId)) {
    const ref = item === "org" ? l.orgRef : l.codeRef;
    items.push({
      item,
      before: ref(item === "org" ? before.orgId : before.codeId),
      after: ref(item === "org" ? after.orgId : after.codeId),
    });
  }
  if (before.effectiveFrom !== after.effectiveFrom) {
    items.push({ item: "effectiveDate", before: before.effectiveFrom, after: after.effectiveFrom });
  }
  await refreshEmployeeSchedule(tx, before, after);
  if (
    before.dimension === "concurrent" &&
    (before.orgId !== after.orgId || before.codeId !== after.codeId)
  ) {
    items.push({
      item: "concurrent",
      before: { org: l.orgRef(before.orgId), duty: l.codeRef(before.codeId) },
      after: { org: l.orgRef(after.orgId), duty: l.codeRef(after.codeId) },
    });
  }
  if (before.effectiveTo !== after.effectiveTo)
    items.push({ item: "endDate", before: before.effectiveTo, after: after.effectiveTo });
  const [person] = await tx
    .select({ name: employees.name, empNo: employees.empNo })
    .from(employees)
    .where(eq(employees.id, before.employeeId));
  if (items.length > 0) {
    await recordEvents(tx, [
      {
        kind: "personnel",
        phase: "corrected",
        subjectType: "employee",
        subjectId: before.employeeId,
        changeId: before.changeId,
        effectiveDate: after.effectiveFrom,
        payload: { ...person, factId: before.id, items },
      },
    ]);
  }
  await emitDue(tx, {
    today: await todayOf(tx),
    changeId: before.changeId,
    check: autoEventCheck,
  });
}

// 매일 0시(고객사 시간대) 처리에서 쓰는 효력 발생
export async function emitDueEvents(tx: Tx) {
  return emitDue(tx, { today: await todayOf(tx), check: autoEventCheck });
}

async function refreshEmployeeSchedule(tx: Tx, before: Fact, after: Fact) {
  const existing = await listEvents(tx, {
    changeId: before.changeId,
    subjectId: before.employeeId,
    phase: "effective",
  });
  const facts = await tx
    .select()
    .from(empFacts)
    .where(and(eq(empFacts.changeId, before.changeId), eq(empFacts.employeeId, before.employeeId)));
  const emitted = await emittedFacts(tx, existing, facts, before);
  const pending = facts.filter((fact) => !emitted.has(fact.id));
  const groups = Map.groupBy(pending, (fact) => fact.effectiveFrom);
  const [change] = await tx.select().from(changes).where(eq(changes.id, after.changeId));
  const [person] = await tx
    .select({ name: employees.name, empNo: employees.empNo })
    .from(employees)
    .where(eq(employees.id, after.employeeId));
  const replacements: NewEvent[] = [];
  for (const [date, group] of groups) {
    if (change.kind === "migration") continue;
    const lookup = await lookups(tx, date);
    const prior = (await loadEmployeeStates(tx, lookup.prev, [after.employeeId])).get(
      after.employeeId,
    );
    const status = group.find((f) => f.dimension === "status");
    const items = group
      .map((f) => employeeItem(f, prior, lookup))
      .filter((i) => JSON.stringify(i.before) !== JSON.stringify(i.after));
    if (!items.length) continue;
    const payload: Record<string, unknown> = {
      ...person,
      title: change.title,
      batch: change.kind === "batch",
      factIds: group.map((f) => f.id),
      items,
    };
    if (status?.textValue === "leave" && status.effectiveTo)
      payload.returnDate = addDays(status.effectiveTo, 1);
    replacements.push({
      subjectType: "employee",
      subjectId: after.employeeId,
      changeId: after.changeId,
      phase: "effective",
      kind: employeeKind(status, prior),
      effectiveDate: date,
      payload,
    });
  }
  for (const fact of facts) {
    const leave = fact.dimension === "status" && fact.textValue === "leave";
    const concurrent = fact.dimension === "concurrent" && !fact.ended;
    if (!fact.effectiveTo || (!leave && !concurrent)) continue;
    const date = addDays(fact.effectiveTo, 1);
    const lookup = await lookups(tx, date);
    replacements.push({
      subjectType: "employee",
      subjectId: fact.employeeId,
      changeId: fact.changeId,
      kind: leave ? "return" : "personnel",
      phase: "effective",
      effectiveDate: date,
      payload: {
        ...person,
        auto: true,
        ...(leave ? { leaveFactId: fact.id } : { concurrentFactId: fact.id }),
        items: leave
          ? [{ item: "status", before: "leave", after: "active" }]
          : [
              {
                item: "concurrent",
                org: lookup.orgRef(fact.orgId),
                before: { duty: lookup.codeRef(fact.codeId) },
                after: null,
              },
            ],
      },
    });
  }
  await syncSchedule(tx, existing, replacements);
}

type OrgFact = typeof orgFacts.$inferSelect;

// 발생한 이벤트는 보존한다. 예전 payload에는 factIds가 없으므로 정정 전 날짜로 보완한다.
async function emittedFacts(
  tx: Tx,
  events: Awaited<ReturnType<typeof listEvents>>,
  facts: { id: string; effectiveFrom: string; dimension: string; orgId?: string | null }[],
  before: { id: string; effectiveFrom: string },
) {
  const ids = new Set<string>();
  const originalDates = new Map<string, Set<string>>();
  const originalOrgs = new Map<string, Set<string>>();
  // 구형 이벤트의 연결은 반복 정정 뒤에도 불변 정정 이력으로 보완한다.
  if (
    facts.length &&
    events.some(
      (e) =>
        e.status === "emitted" && !Array.isArray((e.payload as Record<string, unknown>).factIds),
    )
  ) {
    const dates = await tx
      .select()
      .from(corrections)
      .where(
        and(
          inArray(
            corrections.targetId,
            facts.map((f) => f.id),
          ),
          inArray(corrections.field, ["effectiveFrom", "orgId"]),
        ),
      );
    for (const row of dates) {
      const target = row.field === "orgId" ? originalOrgs : originalDates;
      const values = target.get(row.targetId) ?? new Set<string>();
      for (const value of [row.beforeValue, row.afterValue])
        if (typeof value === "string") values.add(value);
      target.set(row.targetId, values);
    }
  }
  for (const event of events) {
    const payload = event.payload as Record<string, unknown>;
    if (event.status !== "emitted" || payload.auto) continue;
    if (Array.isArray(payload.factIds)) {
      for (const id of payload.factIds) if (typeof id === "string") ids.add(id);
    } else {
      for (const fact of facts) {
        // 날짜가 같았다는 이유만으로 다른 항목까지 발생 완료로 보지 않는다.
        // 구형 payload에도 실제 전달된 항목 종류는 보존되어 있다.
        const item =
          ITEM_OF[fact.dimension] ??
          { status: "status", concurrent: "concurrent", existence: "created" }[fact.dimension] ??
          fact.dimension;
        const items = payload.items as { item?: string; org?: { id?: string } }[] | undefined;
        if (
          !items?.some((entry) => {
            if (entry.item !== item && !(fact.dimension === "existence" && entry.item === "closed"))
              return false;
            if (fact.dimension !== "concurrent") return true;
            return (
              entry.org?.id === fact.orgId ||
              !!(entry.org?.id && originalOrgs.get(fact.id)?.has(entry.org.id))
            );
          })
        )
          continue;
        if (
          (fact.id === before.id ? before.effectiveFrom : fact.effectiveFrom) ===
            event.effectiveDate ||
          originalDates.get(fact.id)?.has(event.effectiveDate)
        )
          ids.add(fact.id);
      }
    }
  }
  return ids;
}

function scheduleKey(event: Pick<NewEvent, "effectiveDate" | "payload">) {
  const p = event.payload;
  return p.auto
    ? `auto:${p.leaveFactId ?? p.concurrentFactId ?? p.orgFactId}`
    : `date:${event.effectiveDate}`;
}

async function syncSchedule(
  tx: Tx,
  existing: Awaited<ReturnType<typeof listEvents>>,
  wanted: NewEvent[],
) {
  const pending = existing.filter((e) => e.status === "scheduled");
  const missing: NewEvent[] = [];
  const emittedAuto = new Set(
    existing
      .filter((e) => e.status === "emitted" && (e.payload as Record<string, unknown>).auto)
      .map(
        (e) =>
          `${scheduleKey({ ...e, payload: e.payload as Record<string, unknown> })}:${e.effectiveDate}`,
      ),
  );
  for (const next of wanted) {
    const key = scheduleKey(next);
    if (emittedAuto.has(`${key}:${next.effectiveDate}`)) continue;
    const index = pending.findIndex(
      (e) => scheduleKey({ ...e, payload: e.payload as Record<string, unknown> }) === key,
    );
    if (index >= 0) {
      const [event] = pending.splice(index, 1);
      await replaceScheduled(tx, event.id, next);
    } else {
      missing.push(next);
    }
  }
  for (const next of missing) {
    const index = next.payload.auto
      ? -1
      : pending.findIndex((e) => !(e.payload as Record<string, unknown>).auto);
    if (index >= 0) {
      const [event] = pending.splice(index, 1);
      await replaceScheduled(tx, event.id, next);
    } else await recordEvents(tx, [next]);
  }
  for (const unused of pending) await replaceScheduled(tx, unused.id);
}

export async function recordOrgCorrectionEvents(tx: Tx, before: OrgFact, after: OrgFact) {
  if (!before.active) return;
  const existing = await listEvents(tx, {
    changeId: after.changeId,
    subjectId: after.orgId,
    phase: "effective",
  });
  const facts = await tx
    .select()
    .from(orgFacts)
    .where(and(eq(orgFacts.changeId, after.changeId), eq(orgFacts.orgId, after.orgId)));
  const emitted = await emittedFacts(tx, existing, facts, before);
  const [change] = await tx.select().from(changes).where(eq(changes.id, after.changeId));
  const wanted: NewEvent[] = [];
  const subject = {
    subjectType: "org" as const,
    subjectId: after.orgId,
    kind: "org" as const,
    phase: "effective" as const,
    changeId: after.changeId,
  };
  for (const [date, group] of Map.groupBy(
    facts.filter((f) => !emitted.has(f.id)),
    (f) => f.effectiveFrom,
  )) {
    if (change.kind === "migration") continue;
    const l = await lookups(tx, date);
    const prior = l.orgsPrev.get(after.orgId);
    wanted.push({
      ...subject,
      effectiveDate: date,
      payload: {
        name: l.orgsNow.get(after.orgId)?.name ?? prior?.name ?? "",
        title: change.title,
        batch: change.kind === "batch",
        factIds: group.map((f) => f.id),
        items: orgItems(group, prior, l),
      },
    });
  }
  for (const fact of facts) {
    if (fact.dimension !== "existence" || fact.textValue !== "open" || !fact.effectiveTo) continue;
    const date = addDays(fact.effectiveTo, 1);
    const l = await lookups(tx, date);
    wanted.push({
      ...subject,
      effectiveDate: date,
      payload: {
        name: l.orgRef(after.orgId)?.name ?? "",
        auto: true,
        orgFactId: fact.id,
        items: [{ item: "closed" }],
      },
    });
  }
  await syncSchedule(tx, existing, wanted);
  const items: Record<string, unknown>[] = [];
  for (const key of ["textValue", "codeId", "effectiveFrom", "effectiveTo"] as const) {
    if (before[key] !== after[key])
      items.push({ item: key, before: before[key], after: after[key] });
  }
  if (items.length)
    await recordEvents(tx, [
      {
        ...subject,
        phase: "corrected",
        effectiveDate: after.effectiveFrom,
        payload: { factId: after.id, items },
      },
    ]);
  await emitDue(tx, { today: await todayOf(tx), changeId: after.changeId, check: autoEventCheck });
}
