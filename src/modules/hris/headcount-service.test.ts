import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withContext } from "@/modules/auth";
import {
  addOrgClose,
  addOrgUpdate,
  addPersonnelAction,
  createChange,
  createCode,
  endConcurrent,
  type Tx,
} from "@/modules/core-hr";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved, hire } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import {
  cancelHeadcountPlan,
  createHeadcountPlan,
  headcountAccess,
  headcountOverview,
  headcountVacancies,
  updateHeadcountPlan,
} from "./headcount-service";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;
let jobSales: string;
let jobDev: string;

const YEAR = { startDate: "2026-10-01", endDate: "2026-12-31" };
const undo = new Error("되돌림");

// 직접 SQL이 기대한 이유로 거부됐는지 본다.
async function sqlState(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return "성공";
}

// 시험끼리 섞이지 않도록 한 트랜잭션에서 확인하고 되돌린다.
async function trial(user: Parameters<typeof c.as>[0], fn: (tx: Tx) => Promise<void>) {
  await expect(
    c.as(user, async (tx) => {
      await fn(tx);
      throw undo;
    }),
  ).rejects.toBe(undo);
}

beforeAll(async () => {
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  other = await setupAuthCompany(t.db);
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    async (tx) => {
      await startSubscription(tx, {
        module: "hris",
        startDate: TODAY,
        basis: "headcount-test",
      });
      jobSales = await createCode(tx, { kind: "job", code: "J-S", name: "영업" });
      jobDev = await createCode(tx, { kind: "job", code: "J-D", name: "개발" });
      // 영업1팀 현원 3명: 나영업만 영업 직무, 다영업은 휴직
      await approved(tx, "2026-10-10", (ch) =>
        addPersonnelAction(tx, ch, c.people.a1, { jobId: jobSales }),
      );
      await approved(tx, "2026-10-10", (ch) =>
        addPersonnelAction(tx, ch, c.people.a2, { status: "leave" }),
      );
      // 확정된 예정: 11/15 마케팅팀 마마케 → 영업1팀, 12/1 입사 1명, 12/10 나영업 퇴사
      await approved(tx, "2026-11-15", (ch) =>
        addPersonnelAction(tx, ch, c.people.m1, { orgId: c.orgs.team1 }),
      );
      await hire(tx, "2026-12-01", {
        name: "신입사",
        orgId: c.orgs.team1,
        gradeId: c.codes.staff,
        jobId: jobSales,
      });
      await approved(tx, "2026-12-10", (ch) =>
        addPersonnelAction(tx, ch, c.people.a1, { status: "terminated" }),
      );
      // 확정 전 발령은 반영하지 않는다
      const pending = await createChange(tx, { kind: "personnel", effectiveDate: "2026-11-01" });
      await addPersonnelAction(tx, pending, c.people.b1, { orgId: c.orgs.team1 });
      // 12/19 신사업TFT 사원 전출(폐지 시험에서 조직을 비워 둔다)
      await approved(tx, "2026-12-19", (ch) =>
        addPersonnelAction(tx, ch, c.people.t1, { orgId: c.orgs.marketing }),
      );
    },
    { today: TODAY },
  );
});

afterAll(async () => {
  await t?.client.close();
});

describe("2-2b 정원 관리(PRD v1.30.93 H1~H7)", () => {
  it("현원·휴직·예상·결원·초과를 확정된 이력으로 계산한다", async () => {
    await trial("hrAll", async (tx) => {
      await createHeadcountPlan(tx, { orgId: c.orgs.team1, ...YEAR, planned: 6 });
      await createHeadcountPlan(tx, { orgId: c.orgs.team2, ...YEAR, planned: 1 });
      const view = await headcountOverview(tx);
      const team1 = view.orgs.find((o) => o.orgId === c.orgs.team1)?.plans[0];
      // 현원 3(휴직 1), 종료일 3 + 전입 1 + 입사 1 - 퇴사 1 = 4
      expect(team1).toMatchObject({
        planned: 6,
        current: 3,
        onLeave: 1,
        expected: 4,
        vacancy: 2,
        surplus: 0,
      });
      const team2 = view.orgs.find((o) => o.orgId === c.orgs.team2)?.plans[0];
      expect(team2).toMatchObject({ planned: 1, current: 2, expected: 2, vacancy: 0, surplus: 1 });
      // 상위는 등록된 계획의 합계만. 결원과 초과를 서로 지우지 않는다
      const sales = view.orgs.find((o) => o.orgId === c.orgs.sales);
      expect(sales?.plans).toHaveLength(0);
      expect(sales?.subtotal).toEqual({
        planned: 7,
        current: 5,
        onLeave: 1,
        expected: 6,
        vacancy: 2,
        surplus: 1,
      });
      expect(view.total).toEqual(sales?.subtotal);
      expect(view.orgs.map((o) => o.orgId)).not.toContain(c.orgs.marketing);
      // 기준일을 바꾸면 현원도 그 날짜로 바뀐다
      const later = await headcountOverview(tx, { date: "2026-12-05" });
      expect(later.orgs.find((o) => o.orgId === c.orgs.team1)?.plans[0].current).toBe(5);
    });
  });

  it("직무별 계획은 그 직무만 세고 계획 밖 인원을 따로 알려 준다", async () => {
    await trial("hrAll", async (tx) => {
      await createHeadcountPlan(tx, {
        orgId: c.orgs.team1,
        jobCodeId: jobSales,
        ...YEAR,
        planned: 3,
      });
      await createHeadcountPlan(tx, {
        orgId: c.orgs.team1,
        jobCodeId: jobDev,
        ...YEAR,
        planned: 1,
      });
      const org = (await headcountOverview(tx)).orgs.find((o) => o.orgId === c.orgs.team1);
      expect(org?.plans.find((p) => p.jobCodeId === jobSales)).toMatchObject({
        jobName: "영업",
        current: 1,
        expected: 1,
        vacancy: 2,
      });
      expect(org?.plans.find((p) => p.jobCodeId === jobDev)).toMatchObject({
        current: 0,
        expected: 0,
        vacancy: 1,
      });
      expect(org?.outsidePlans).toBe(2);
      const { vacancies } = await headcountVacancies(tx);
      expect(vacancies.map((v) => [v.orgId, v.jobCodeId, v.vacancyCount])).toEqual(
        expect.arrayContaining([
          [c.orgs.team1, jobSales, 2],
          [c.orgs.team1, jobDev, 1],
        ]),
      );
      expect(vacancies).toHaveLength(2);
    });
  });

  it("겸직은 주 소속에서만 1명으로 센다", async () => {
    await trial("hrAll", async (tx) => {
      await createHeadcountPlan(tx, { orgId: c.orgs.tft, ...YEAR, planned: 1 });
      const view = await headcountOverview(tx);
      // 바마케는 신사업TFT 겸직 팀장이지만 주 소속은 마케팅팀
      expect(view.orgs.find((o) => o.orgId === c.orgs.tft)?.plans[0].current).toBe(1);
    });
  });

  it("종료일 전에 폐지되는 조직을 알리고 채용 대상에서는 뺀다", async () => {
    await trial("hrAll", async (tx) => {
      await createHeadcountPlan(tx, { orgId: c.orgs.tft, ...YEAR, planned: 5 });
      expect((await headcountVacancies(tx)).vacancies).toHaveLength(1);
      await approved(tx, "2026-12-20", async (ch) => {
        await endConcurrent(tx, ch, c.people.m2, c.orgs.tft);
        await addOrgClose(tx, ch, c.orgs.tft);
      });
      const view = await headcountOverview(tx);
      const org = view.orgs.find((o) => o.orgId === c.orgs.tft);
      expect(view.closedVacancy).toBe(5);
      expect(org?.plans[0]).toMatchObject({ closedByEnd: true, vacancy: 5 });
      expect((await headcountVacancies(tx)).vacancies).toHaveLength(0);
    });
  });

  it("기간이 겹치는 계획을 막고 이어지는 기간과 다른 직무는 허용한다", async () => {
    await trial("hrAll", async (tx) => {
      const base = { orgId: c.orgs.team1, planned: 3 };
      const whole = await createHeadcountPlan(tx, { ...base, ...YEAR });
      const overlap = /기간이 겹치는/;
      await expect(
        createHeadcountPlan(tx, { ...base, startDate: "2026-12-31", endDate: "2027-01-31" }),
      ).rejects.toThrow(overlap);
      await expect(
        createHeadcountPlan(tx, { ...base, ...YEAR, jobCodeId: jobSales }),
      ).rejects.toThrow(overlap);
      const next = await createHeadcountPlan(tx, {
        ...base,
        startDate: "2027-01-01",
        endDate: "2027-03-31",
        jobCodeId: jobSales,
      });
      await createHeadcountPlan(tx, {
        ...base,
        startDate: "2027-01-01",
        endDate: "2027-03-31",
        jobCodeId: jobDev,
      });
      // 수정으로 겹치게 만들 수도 없다
      await expect(
        updateHeadcountPlan(tx, next.id, {
          startDate: "2026-12-31",
          endDate: "2027-03-31",
          planned: 3,
          version: 1,
        }),
      ).rejects.toThrow(overlap);
      expect((await headcountOverview(tx)).others).toHaveLength(2);
      // 취소하면 그 기간을 다시 쓸 수 있다
      await cancelHeadcountPlan(tx, whole.id, 1);
      await createHeadcountPlan(tx, { ...base, ...YEAR, jobCodeId: jobSales });
    });
  });

  it("다른 사람이 먼저 바꾼 계획과 취소한 계획은 고칠 수 없다", async () => {
    await trial("hrAll", async (tx) => {
      const plan = await createHeadcountPlan(tx, { orgId: c.orgs.team1, ...YEAR, planned: 3 });
      await updateHeadcountPlan(tx, plan.id, { ...YEAR, planned: 4, version: 1 });
      await expect(
        updateHeadcountPlan(tx, plan.id, { ...YEAR, planned: 5, version: 1 }),
      ).rejects.toThrow(/그사이/);
      await expect(cancelHeadcountPlan(tx, plan.id, 1)).rejects.toThrow(/그사이/);
      await cancelHeadcountPlan(tx, plan.id, 2);
      await expect(
        updateHeadcountPlan(tx, plan.id, { ...YEAR, planned: 5, version: 3 }),
      ).rejects.toThrow(/그사이/);
      expect(
        await sqlState(
          tx.transaction((sp) =>
            sp.execute(
              sql`update public.hris_headcount_plans set planned_count = 9 where id = ${plan.id}::uuid`,
            ),
          ),
        ),
      ).toBe("23514");
    });
  });

  it("입력값을 서버에서 검사한다", async () => {
    await trial("hrAll", async (tx) => {
      const base = { orgId: c.orgs.team1, ...YEAR, planned: 3 };
      for (const bad of [
        { planned: -1 },
        { planned: 1.5 },
        { planned: Number.NaN },
        { planned: 100001 },
        { startDate: "2026-02-30" },
        { startDate: "2027-01-01" },
        { endDate: "2101-01-01" },
        { note: "가".repeat(201) },
        { note: "줄\u0000바꿈" },
        { orgId: "x" },
        { orgId: other.orgs.team1 },
        { jobCodeId: c.codes.staff },
      ]) {
        await expect(createHeadcountPlan(tx, { ...base, ...bad })).rejects.toMatchObject({
          name: "HrisJobsError",
        });
      }
    });
  });

  it("역할별 조회·쓰기 범위를 서비스와 DB에서 함께 지킨다", async () => {
    const plans = await c.as("hrAll", async (tx) => ({
      team1: await createHeadcountPlan(tx, { orgId: c.orgs.team1, ...YEAR, planned: 6 }),
      team2: await createHeadcountPlan(tx, { orgId: c.orgs.team2, ...YEAR, planned: 2 }),
      marketing: await createHeadcountPlan(tx, { orgId: c.orgs.marketing, ...YEAR, planned: 2 }),
    }));
    const seen = (user: Parameters<typeof c.as>[0]) =>
      c.as(user, async (tx) =>
        (await headcountOverview(tx)).orgs.flatMap((o) => o.plans).map((p) => p.id),
      );
    const all = [plans.team1.id, plans.team2.id, plans.marketing.id].sort();
    expect((await seen("exec")).sort()).toEqual(all);
    expect((await seen("hrSales")).sort()).toEqual([plans.team1.id, plans.team2.id].sort());
    expect((await seen("divHead")).sort()).toEqual([plans.team1.id, plans.team2.id].sort());
    expect(await seen("lead1")).toEqual([plans.team1.id]);
    // 범위 밖에서 옮겨 올 사람도 인원수에는 반영된다
    const lead = await c.as("lead1", (tx) => headcountOverview(tx));
    expect(lead.total).toMatchObject({ current: 3, expected: 4 });
    expect(lead.writableOrgs).toEqual([]);
    // 범위 밖 상위 조직은 일부만 더한 합계를 보여 주지 않는다
    expect(lead.orgs.map((o) => [o.orgId, o.subtotal])).toEqual([[c.orgs.team1, null]]);
    const salesHr = await c.as("hrSales", (tx) => headcountOverview(tx));
    expect(salesHr.orgs[0]).toMatchObject({
      orgId: c.orgs.sales,
      depth: 0,
      subtotal: { planned: 8 },
    });
    expect(salesHr.orgs).toHaveLength(3);

    for (const user of ["a1", "admin"] as const) {
      expect((await c.as(user, (tx) => headcountAccess(tx))).canRead).toBe(false);
      await expect(c.as(user, (tx) => headcountOverview(tx))).rejects.toThrow(/권한/);
      const raw = await c.as(user, async (tx) => ({
        rows: await tx.execute(sql`select * from public.hris_headcount_plans`),
        counts: await tx.execute(
          sql`select * from public.app_hris_headcount_counts(array['2026-10-30'::date])`,
        ),
      }));
      expect(raw.rows.rows).toHaveLength(0);
      expect(raw.counts.rows).toHaveLength(0);
    }

    // 읽기 전용 역할과 범위 밖 HR의 쓰기: 서비스와 직접 SQL 모두 거부
    for (const [user, orgId, planId] of [
      ["exec", c.orgs.team1, plans.team1.id],
      ["lead1", c.orgs.team1, plans.team1.id],
      ["hrSales", c.orgs.marketing, plans.marketing.id],
      // 영업2팀은 리더로서 볼 수만 있고, HR 범위는 마케팅팀이다
      ["lead2", c.orgs.team2, plans.team2.id],
    ] as const) {
      const next = { startDate: "2027-01-01", endDate: "2027-12-31" };
      await expect(
        c.as(user, (tx) => createHeadcountPlan(tx, { orgId, ...next, planned: 1 })),
      ).rejects.toThrow(/담당 범위 HR/);
      // 이미 계획이 있는 기간과 없는 기간의 오류가 같아야 계획 유무가 드러나지 않는다
      for (const year of ["2026", "2027"]) {
        expect(
          await sqlState(
            c.as(user, (tx) =>
              tx.execute(sql`insert into public.hris_headcount_plans (org_id, start_date, end_date, planned_count)
                values (${orgId}::uuid, ${`${year}-12-01`}, ${`${year}-12-31`}, 1)`),
            ),
          ),
        ).toBe("42501");
      }
      const changed = await c.as(user, (tx) =>
        tx.execute(
          sql`update public.hris_headcount_plans set planned_count = 99 where id = ${planId}::uuid returning id`,
        ),
      );
      expect(changed.rows).toHaveLength(0);
      await expect(c.as(user, (tx) => cancelHeadcountPlan(tx, planId, 1))).rejects.toThrow(
        user === "hrSales" ? /찾을 수 없습니다/ : /담당 범위 HR/,
      );
    }
    const own = await c.as("lead2", (tx) => headcountOverview(tx));
    expect(own.writableOrgs.map((o) => o.id)).toEqual([c.orgs.marketing]);
    await c.as("lead2", (tx) =>
      updateHeadcountPlan(tx, plans.marketing.id, { ...YEAR, planned: 3, version: 1 }),
    );

    // 조직 바꾸기와 삭제는 권한 자체가 없다
    for (const query of [
      sql`update public.hris_headcount_plans set org_id = ${c.orgs.team2}::uuid`,
      sql`delete from public.hris_headcount_plans`,
    ]) {
      expect(await sqlState(c.as("hrAll", (tx) => tx.execute(query)))).toBe("42501");
    }

    // 구독하지 않은 회사와 다른 회사
    await expect(other.as("hrAll", (tx) => headcountOverview(tx))).rejects.toThrow(/구독/);
    const cross = await other.run((tx) =>
      tx.execute(sql`select * from public.hris_headcount_plans`),
    );
    expect(cross.rows).toHaveLength(0);

    const logs = await c.run((tx) =>
      tx.execute<{ action: string }>(
        sql`select distinct action from public.audit_logs where target_type = 'hris_headcount_plan' order by action`,
      ),
    );
    expect(logs.rows.map((r) => r.action)).toEqual([
      "hris.headcount.create",
      "hris.headcount.update",
    ]);
    const updated = await c.run((tx) =>
      tx.execute<{ detail: Record<string, unknown> }>(
        sql`select detail from public.audit_logs where action = 'hris.headcount.update'`,
      ),
    );
    expect(updated.rows[0].detail).toMatchObject({
      orgId: c.orgs.marketing,
      jobCodeId: null,
      before: { plannedCount: 2 },
      after: { plannedCount: 3 },
      noteChanged: false,
    });
    // 권한 밖 시도는 거부 기록으로 남는다
    const denied = await c.run((tx) =>
      tx.execute<{ attempted: string }>(
        sql`select distinct detail->>'attempted' as attempted from public.audit_logs
          where action = 'access.denied' and detail->>'attempted' like 'hris.headcount.%' order by 1`,
      ),
    );
    expect(denied.rows.map((r) => r.attempted)).toEqual([
      "hris.headcount.cancel",
      "hris.headcount.create",
      "hris.headcount.view",
    ]);
  });

  it("조회 범위는 기준일 조직도를 따르고, 빠진 계획이 있으면 건수를 알린다", async () => {
    // 11/10부터 마케팅팀이 영업본부 아래로 들어간다
    await c.run((tx) =>
      approved(tx, "2026-11-10", (ch) =>
        addOrgUpdate(tx, ch, c.orgs.marketing, { parentId: c.orgs.sales }),
      ),
    );
    const seen = async (today: string, date: string) => {
      const view = await c.as("hrSales", (tx) => headcountOverview(tx, { date }), { today });
      return [
        view.orgs.some((o) => o.orgId === c.orgs.marketing && o.plans.length > 0),
        view.outOfScope,
      ];
    };
    expect(await seen(TODAY, TODAY)).toEqual([false, 0]);
    expect(await seen(TODAY, "2026-12-01")).toEqual([true, 0]);
    expect(await seen("2026-12-01", "2026-12-01")).toEqual([true, 0]);
    expect(await seen("2026-12-01", "2026-11-01")).toEqual([false, 1]);
    // 쓰기 범위는 기준일과 상관없이 오늘 조직도다
    await expect(
      c.as("hrSales", (tx) =>
        createHeadcountPlan(tx, {
          orgId: c.orgs.marketing,
          startDate: "2027-01-01",
          endDate: "2027-12-31",
          planned: 1,
        }),
      ),
    ).rejects.toThrow(/담당 범위 HR/);
  });

  it("계획이 1,000건을 넘으면 잘렸다고 알린다", async () => {
    await expect(
      c.run(async (tx) => {
        await tx.execute(sql`with made as (
            insert into public.codes (tenant_id, kind, code, name, valid_from)
            select ${c.tenantId}::uuid, 'job', 'BULK' || n, '대량' || n, '2020-01-01'
            from generate_series(1, 1001) n returning id
          ) select count(*) from made`);
        await tx.execute(sql`insert into public.hris_headcount_plans
            (org_id, job_code_id, start_date, end_date, planned_count)
          select ${c.orgs.hrTeam}::uuid, id, '2026-10-01', '2026-12-31', 1
          from public.codes where code like 'BULK%'`);
        const view = await headcountOverview(tx, { date: TODAY });
        expect([view.planCount, view.truncated]).toEqual([1000, true]);
        const result = await headcountVacancies(tx, { date: TODAY });
        expect([result.vacancies.length > 900, result.truncated]).toEqual([true, true]);
        throw undo;
      }),
    ).rejects.toBe(undo);
  });
});
