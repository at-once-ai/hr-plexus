// 2-2b 정원(TO) 관리(PRD 5.1, v1.30.93 H1~H7). AI 예측이 아니라 확정된 이력만으로 계산한다.
// - 조회: 전사 HR·경영진은 전사, 지정 범위 HR·리더는 맡은 조직과 하위(기준일 조직도).
// - 등록·수정·취소: 전사 HR과 지정 범위 HR만(오늘 조직도). DB 정책(0060)이 같은 규칙을 다시 막는다.
import { and, asc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { AccessDeniedError, currentActor, recordAudit, scopeOrgIds, setAsOf } from "@/modules/auth";
import { loadOrgNames, orgChartOrder, orgsClosedOn } from "@/modules/core-hr";
import { codes } from "@/modules/core-hr/schema";
import { hrisHeadcountPlans } from "./jobs-schema";
import {
  assertCleanText,
  HrisJobsError,
  parsePgErrorCode,
  requireHrisSubscription,
} from "./jobs-service";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_COUNT = 100000;
// 한 화면·한 번의 결원 조회에서 다루는 계획 수
const MAX_PLANS = 1000;
const MAX_OTHER = 100;

export type HeadcountPlanRow = {
  id: string;
  orgId: string;
  jobCodeId: string | null;
  jobName: string | null;
  startDate: string;
  endDate: string;
  planned: number;
  note: string | null;
  version: number;
  current: number;
  onLeave: number;
  expected: number;
  vacancy: number;
  surplus: number;
  // 계획 종료일에 조직이 없음(확정된 폐지). 결원 계산은 그대로 하고 채용 대상에서만 뺀다
  closedByEnd: boolean;
  canWrite: boolean;
};

type Sum = Pick<
  HeadcountPlanRow,
  "planned" | "current" | "onLeave" | "expected" | "vacancy" | "surplus"
>;

export type HeadcountOrgRow = {
  orgId: string;
  name: string;
  depth: number;
  plans: HeadcountPlanRow[];
  // 직무별 계획만 있을 때, 어느 계획에도 들지 않는 현원
  outsidePlans: number;
  // 하위 조직에 계획이 있을 때만: 자기와 하위 조직에 등록된 계획의 합계(H4)
  subtotal: Sum | null;
};

// 채용공고(ATS)가 읽을 결원 목록(PRD 5.1)
export type HeadcountVacancy = {
  planId: string;
  orgId: string;
  jobCodeId: string | null;
  vacancyCount: number;
  startDate: string;
  endDate: string;
};

export async function headcountAccess(tx: Tx) {
  const res = await tx.execute<{ actor: boolean; everyone: boolean; orgs: number; today: string }>(
    sql`select public.app_hris_jobs_actor() as actor,
      (public.app_is_system() or public.app_scope_orgs() is null) as everyone,
      coalesce(cardinality(public.app_scope_orgs()), 0) as orgs,
      public.app_today()::text as today`,
  );
  const row = res.rows[0];
  return { canRead: row.actor && (row.everyone || row.orgs > 0), today: row.today };
}

async function requireRead(tx: Tx) {
  await requireHrisSubscription(tx);
  const access = await headcountAccess(tx);
  if (!access.canRead) {
    throw new AccessDeniedError("정원 정보를 조회할 권한이 없습니다.", {
      action: "hris.headcount.view",
    });
  }
  return access;
}

function checkDate(value: string, label: string) {
  if (!isCalendarDate(value) || value < "1970-01-01" || value > "2100-12-31") {
    throw new HrisJobsError("INVALID_INPUT", `${label} 날짜가 올바르지 않습니다.`);
  }
  return value;
}

function checkUuid(value: string, label: string) {
  if (!UUID_RE.test(value)) {
    throw new HrisJobsError("INVALID_INPUT", `${label}을(를) 다시 선택해 주세요.`);
  }
  return value;
}

type PlanFields = { startDate: string; endDate: string; planned: number; note?: string | null };

function checkFields(input: PlanFields) {
  const startDate = checkDate(input.startDate, "시작일");
  const endDate = checkDate(input.endDate, "종료일");
  if (startDate > endDate) {
    throw new HrisJobsError("INVALID_INPUT", "종료일은 시작일과 같거나 뒤여야 합니다.");
  }
  if (!Number.isInteger(input.planned) || input.planned < 0 || input.planned > MAX_COUNT) {
    throw new HrisJobsError(
      "INVALID_INPUT",
      `계획 인원은 0~${MAX_COUNT.toLocaleString("ko-KR")} 사이의 정수로 입력해 주세요.`,
    );
  }
  const note = input.note?.trim() ? assertCleanText(input.note, "메모", 1, 200) : null;
  return { startDate, endDate, plannedCount: input.planned, note };
}

// 쓸 수 있는 조직. null이면 전사.
async function writeOrgs(tx: Tx) {
  const res = await tx.execute<{ orgs: string[] | null }>(
    sql`select public.app_hris_headcount_write_orgs() as orgs`,
  );
  const orgs = res.rows[0].orgs;
  return (orgId: string) => orgs === null || orgs.includes(orgId);
}

async function requireWrite(tx: Tx, orgId: string, action: string) {
  await requireHrisSubscription(tx);
  const res = await tx.execute<{ ok: boolean }>(sql`select public.app_hris_jobs_actor() as ok`);
  if (!res.rows[0].ok || !(await writeOrgs(tx))(orgId)) {
    throw new AccessDeniedError("이 조직의 정원은 전사 HR 또는 담당 범위 HR만 바꿀 수 있습니다.", {
      action,
      targetType: "org",
      targetId: orgId,
    });
  }
}

// 겹침은 DB가 잠금 안에서 판단한다. 저장점을 써서 거부돼도 바깥 트랜잭션은 이어진다.
async function write<T>(tx: Tx, fn: (sp: Tx) => Promise<T>) {
  try {
    return await tx.transaction((sp) => fn(sp));
  } catch (error) {
    if (parsePgErrorCode(error) === "23P01") {
      throw new HrisJobsError(
        "CONFLICT",
        "같은 조직에 기간이 겹치는 계획이 있습니다. 조직 전체 계획과 직무별 계획도 같은 기간에 함께 쓸 수 없습니다.",
      );
    }
    throw error;
  }
}

async function actorId(tx: Tx) {
  const actor = await currentActor(tx);
  return actor?.kind === "user" ? actor.userId : null;
}

export async function createHeadcountPlan(
  tx: Tx,
  input: PlanFields & { orgId: string; jobCodeId?: string | null },
) {
  const orgId = checkUuid(input.orgId, "조직");
  const jobCodeId = input.jobCodeId ? checkUuid(input.jobCodeId, "직무") : null;
  const fields = checkFields(input);
  await requireWrite(tx, orgId, "hris.headcount.create");
  const { today } = await headcountAccess(tx);
  if (!(await orgChartOrder(tx, today)).some((o) => o.id === orgId)) {
    throw new HrisJobsError("NOT_FOUND", "오늘 조직도에 있는 조직만 선택할 수 있습니다.");
  }
  if (jobCodeId) {
    const [job] = await tx
      .select({ id: codes.id })
      .from(codes)
      .where(and(eq(codes.id, jobCodeId), eq(codes.kind, "job")));
    if (!job) throw new HrisJobsError("NOT_FOUND", "Core HR에 등록된 직무를 선택해 주세요.");
  }
  const userId = await actorId(tx);
  const [row] = await write(tx, (sp) =>
    sp
      .insert(hrisHeadcountPlans)
      .values({ orgId, jobCodeId, ...fields, createdBy: userId, updatedBy: userId })
      .returning({ id: hrisHeadcountPlans.id, version: hrisHeadcountPlans.version }),
  );
  await recordAudit(tx, {
    action: "hris.headcount.create",
    targetType: "hris_headcount_plan",
    targetId: row.id,
    detail: { orgId, jobCodeId, ...auditFields(fields) },
  });
  return row;
}

// 메모 내용은 감사 로그에 옮기지 않는다.
const auditFields = (f: { startDate: string; endDate: string; plannedCount: number }) => ({
  startDate: f.startDate,
  endDate: f.endDate,
  plannedCount: f.plannedCount,
});

async function openPlan(tx: Tx, planId: string, version: number, action: string) {
  checkUuid(planId, "정원 계획");
  await requireRead(tx);
  const [plan] = await tx
    .select()
    .from(hrisHeadcountPlans)
    .where(eq(hrisHeadcountPlans.id, planId));
  if (!plan) throw new HrisJobsError("NOT_FOUND", "정원 계획을 찾을 수 없습니다.");
  await requireWrite(tx, plan.orgId, action);
  if (plan.cancelledAt || plan.version !== version) throw staleError();
  return plan;
}

const staleError = () =>
  new HrisJobsError(
    "CONFLICT",
    "그사이 다른 사람이 이 계획을 바꾸거나 취소했습니다. 새로 고친 뒤 다시 시도해 주세요.",
  );

async function changePlan(
  tx: Tx,
  planId: string,
  version: number,
  set: Partial<typeof hrisHeadcountPlans.$inferInsert>,
) {
  const updatedBy = await actorId(tx);
  const rows = await write(tx, (sp) =>
    sp
      .update(hrisHeadcountPlans)
      .set({ ...set, version: version + 1, updatedBy, updatedAt: new Date() })
      .where(
        and(
          eq(hrisHeadcountPlans.id, planId),
          eq(hrisHeadcountPlans.version, version),
          isNull(hrisHeadcountPlans.cancelledAt),
        ),
      )
      .returning({ id: hrisHeadcountPlans.id }),
  );
  if (rows.length === 0) throw staleError();
}

export async function updateHeadcountPlan(
  tx: Tx,
  planId: string,
  input: PlanFields & { version: number },
) {
  const fields = checkFields(input);
  const before = await openPlan(tx, planId, input.version, "hris.headcount.update");
  await changePlan(tx, planId, input.version, fields);
  await recordAudit(tx, {
    action: "hris.headcount.update",
    targetType: "hris_headcount_plan",
    targetId: planId,
    detail: {
      orgId: before.orgId,
      jobCodeId: before.jobCodeId,
      before: auditFields(before),
      after: auditFields(fields),
      noteChanged: before.note !== fields.note,
    },
  });
}

export async function cancelHeadcountPlan(tx: Tx, planId: string, version: number) {
  const before = await openPlan(tx, planId, version, "hris.headcount.cancel");
  await changePlan(tx, planId, version, { cancelledAt: new Date() });
  await recordAudit(tx, {
    action: "hris.headcount.cancel",
    targetType: "hris_headcount_plan",
    targetId: planId,
    detail: { orgId: before.orgId, jobCodeId: before.jobCodeId, ...auditFields(before) },
  });
}

// ---- 계산 ----

const coversDate = (date: string) =>
  and(
    isNull(hrisHeadcountPlans.cancelledAt),
    lte(hrisHeadcountPlans.startDate, date),
    gte(hrisHeadcountPlans.endDate, date),
  );

type Count = { employed: number; onLeave: number };

// 날짜 → 조직 → 직무('' = 직무 없음) → 인원
async function loadCounts(tx: Tx, dates: string[]) {
  const unique = [...new Set(dates)];
  const out = new Map<string, Map<string, Map<string, Count>>>();
  for (let i = 0; i < unique.length; i += 100) {
    const part = sql.join(
      unique.slice(i, i + 100).map((d) => sql`${d}::date`),
      sql`, `,
    );
    const res = await tx.execute<{
      as_of: string;
      org_id: string;
      job_code_id: string | null;
      employed: number;
      on_leave: number;
    }>(
      sql`select as_of::text as as_of, org_id, job_code_id, employed, on_leave
        from public.app_hris_headcount_counts(array[${part}])`,
    );
    for (const r of res.rows) {
      const byOrg = out.get(r.as_of) ?? new Map<string, Map<string, Count>>();
      out.set(r.as_of, byOrg);
      const byJob = byOrg.get(r.org_id) ?? new Map<string, Count>();
      byOrg.set(r.org_id, byJob);
      byJob.set(r.job_code_id ?? "", { employed: r.employed, onLeave: r.on_leave });
    }
  }
  return (date: string, orgId: string, jobCodeId: string | null): Count => {
    const byJob = out.get(date)?.get(orgId);
    if (!byJob) return { employed: 0, onLeave: 0 };
    if (jobCodeId) return byJob.get(jobCodeId) ?? { employed: 0, onLeave: 0 };
    let employed = 0;
    let onLeave = 0;
    for (const c of byJob.values()) {
      employed += c.employed;
      onLeave += c.onLeave;
    }
    return { employed, onLeave };
  };
}

async function calculate(
  tx: Tx,
  date: string,
): Promise<{
  rows: HeadcountPlanRow[];
  countAt: Awaited<ReturnType<typeof loadCounts>>;
  truncated: boolean;
}> {
  const found = await tx
    .select({
      plan: hrisHeadcountPlans,
      jobName: codes.name,
    })
    .from(hrisHeadcountPlans)
    .leftJoin(codes, eq(codes.id, hrisHeadcountPlans.jobCodeId))
    .where(coversDate(date))
    .orderBy(asc(codes.name), asc(hrisHeadcountPlans.id))
    .limit(MAX_PLANS + 1);
  const plans = found.slice(0, MAX_PLANS);
  const countAt = await loadCounts(tx, [date, ...plans.map((p) => p.plan.endDate)]);
  const closed = await orgsClosedOn(
    tx,
    plans.map((p) => ({ orgId: p.plan.orgId, date: p.plan.endDate })),
  );
  const canWrite = await writeOrgs(tx);
  const rows = plans.map(({ plan, jobName }, i) => {
    const now = countAt(date, plan.orgId, plan.jobCodeId);
    const expected = countAt(plan.endDate, plan.orgId, plan.jobCodeId).employed;
    return {
      id: plan.id,
      orgId: plan.orgId,
      jobCodeId: plan.jobCodeId,
      jobName,
      startDate: plan.startDate,
      endDate: plan.endDate,
      planned: plan.plannedCount,
      note: plan.note,
      version: plan.version,
      current: now.employed,
      onLeave: now.onLeave,
      expected,
      vacancy: Math.max(0, plan.plannedCount - expected),
      surplus: Math.max(0, expected - plan.plannedCount),
      closedByEnd: closed[i],
      canWrite: canWrite(plan.orgId),
    };
  });
  return { rows, countAt, truncated: found.length > MAX_PLANS };
}

function sum(rows: HeadcountPlanRow[]): Sum {
  const total = { planned: 0, current: 0, onLeave: 0, expected: 0, vacancy: 0, surplus: 0 };
  for (const r of rows) {
    total.planned += r.planned;
    total.current += r.current;
    total.onLeave += r.onLeave;
    total.expected += r.expected;
    total.vacancy += r.vacancy;
    total.surplus += r.surplus;
  }
  return total;
}

async function inAsOf<T>(tx: Tx, date: string, fn: () => Promise<T>) {
  await setAsOf(tx, date);
  try {
    return await fn();
  } finally {
    await setAsOf(tx, null);
  }
}

// 기준일에 걸친 계획을 조직도 순서로 보여 준다.
export async function headcountOverview(tx: Tx, input: { date?: string } = {}) {
  const { today } = await requireRead(tx);
  const date = input.date ? checkDate(input.date, "기준일") : today;
  const result = await inAsOf(tx, date, async () => {
    const { rows, countAt, truncated } = await calculate(tx, date);
    const chart = await orgChartOrder(tx, date);
    // 범위 밖 상위 조직은 일부 계획만 보여 합계가 틀리므로 합계를 내지 않는다
    const scope = await scopeOrgIds(tx);
    const byOrg = new Map<string, HeadcountPlanRow[]>();
    for (const r of rows) byOrg.set(r.orgId, [...(byOrg.get(r.orgId) ?? []), r]);
    // 기준일 조직도에 없는 조직의 계획도 빠뜨리지 않는다
    const names = await loadOrgNames(tx);
    const known = new Set(chart.map((o) => o.id));
    const order = [
      ...chart,
      ...[...byOrg.keys()]
        .filter((id) => !known.has(id))
        .map((id) => ({ id, name: names.get(id) ?? "이름 없는 조직", depth: 0 })),
    ];
    const orgs: HeadcountOrgRow[] = [];
    for (let i = 0; i < order.length; i++) {
      const org = order[i];
      const own = byOrg.get(org.id) ?? [];
      let end = i + 1;
      while (end < order.length && order[end].depth > org.depth) end++;
      const below = order.slice(i + 1, end).flatMap((o) => byOrg.get(o.id) ?? []);
      const whole = below.length > 0 && (scope === null || scope.includes(org.id));
      if (own.length === 0 && !whole) continue;
      const wholeOrg = own.some((p) => p.jobCodeId === null);
      orgs.push({
        orgId: org.id,
        name: org.name,
        depth: org.depth,
        plans: own,
        outsidePlans:
          own.length === 0 || wholeOrg
            ? 0
            : countAt(date, org.id, null).employed - sum(own).current,
        subtotal: whole ? sum([...own, ...below]) : null,
      });
    }
    const top = Math.min(...orgs.map((o) => o.depth));
    return {
      orgs: orgs.map((o) => ({ ...o, depth: o.depth - top })),
      total: sum(rows),
      closedVacancy: sum(rows.filter((r) => r.closedByEnd)).vacancy,
      planCount: rows.length,
      truncated,
      shown: rows.map((r) => r.id),
    };
  });
  const { shown, ...view } = result;

  // 오늘은 담당 범위지만 기준일 조직도로는 범위 밖이라 빠진 계획 수
  const covering = await tx
    .select({ id: hrisHeadcountPlans.id })
    .from(hrisHeadcountPlans)
    .where(coversDate(date));
  const shownIds = new Set(shown);
  const outOfScope = view.truncated ? 0 : covering.filter((p) => !shownIds.has(p.id)).length;

  // 기준일에 걸치지 않는 계획. 범위는 오늘 조직도 기준이다.
  const names = await loadOrgNames(tx);
  const others = await tx
    .select({
      id: hrisHeadcountPlans.id,
      orgId: hrisHeadcountPlans.orgId,
      jobName: codes.name,
      startDate: hrisHeadcountPlans.startDate,
      endDate: hrisHeadcountPlans.endDate,
      planned: hrisHeadcountPlans.plannedCount,
    })
    .from(hrisHeadcountPlans)
    .leftJoin(codes, eq(codes.id, hrisHeadcountPlans.jobCodeId))
    .where(
      and(
        isNull(hrisHeadcountPlans.cancelledAt),
        or(
          sql`${hrisHeadcountPlans.startDate} > ${date}`,
          sql`${hrisHeadcountPlans.endDate} < ${date}`,
        ),
      ),
    )
    .orderBy(sql`${hrisHeadcountPlans.startDate} desc`, asc(hrisHeadcountPlans.id))
    .limit(MAX_OTHER);

  // 등록할 수 있는 조직(오늘 조직도)
  const chart = await orgChartOrder(tx, today);
  const canWrite = await writeOrgs(tx);
  return {
    today,
    date,
    ...view,
    outOfScope,
    others: others.map((o) => ({ ...o, orgName: names.get(o.orgId) ?? "이름 없는 조직" })),
    writableOrgs: chart.filter((o) => canWrite(o.id)),
  };
}

// 결원이 있는 계획만 돌려준다. ATS가 채용공고를 만들 때 쓴다.
// 종료일에 없어질 조직은 채용 대상이 아니므로 뺀다. truncated면 목록이 전부가 아니다.
export async function headcountVacancies(
  tx: Tx,
  input: { date?: string } = {},
): Promise<{ vacancies: HeadcountVacancy[]; truncated: boolean }> {
  const { today } = await requireRead(tx);
  const date = input.date ? checkDate(input.date, "기준일") : today;
  const { rows, truncated } = await inAsOf(tx, date, () => calculate(tx, date));
  const vacancies = rows
    .filter((r) => r.vacancy > 0 && !r.closedByEnd)
    .map((r) => ({
      planId: r.id,
      orgId: r.orgId,
      jobCodeId: r.jobCodeId,
      vacancyCount: r.vacancy,
      startDate: r.startDate,
      endDate: r.endDate,
    }));
  return { vacancies, truncated };
}
