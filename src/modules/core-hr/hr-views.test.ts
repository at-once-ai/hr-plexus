import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessDeniedError, withUser } from "@/modules/auth";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  addHire,
  addOrgCreate,
  addPersonnelAction,
  changeDetail,
  confirmChange,
  createChange,
  createSampleCompany,
  employeeList,
  listChanges,
  orgChartAsOf,
  pendingChangeCount,
  removeChangeEmployee,
  removeChangeOrg,
} from ".";

// 1-2 인사 기본 화면용 조회·편집(docs/phase1-2-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

describe("변경 건 목록·상세", () => {
  it("승인대기 건이 목록에 보이고, 상세는 사원·조직 항목을 글로 정리한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const changeId = await c.as("hrAll", async (tx) => {
      const id = await createChange(tx, {
        kind: "batch",
        effectiveDate: "2026-12-01",
        title: "정기 인사",
      });
      const tf = await addOrgCreate(tx, id, { name: "데이터팀" });
      await addHire(tx, id, { name: "새사원", orgId: tf, gradeId: c.codes.staff });
      await addPersonnelAction(tx, id, c.people.a1, { orgId: c.orgs.team2 });
      await addPersonnelAction(tx, id, c.people.a2, {
        status: "leave",
        leaveEndDate: "2027-02-28",
      });
      return id;
    });
    const list = await c.as("hrAll", (tx) => listChanges(tx, { status: "pending" }));
    const row = list.rows.find((r) => r.id === changeId);
    expect(row).toMatchObject({ statusLabel: "승인대기", employeeCount: 3, orgCount: 1 });
    expect(row?.createdByEmail).toBe(c.email("hr"));
    expect(list.pendingCount).toBeGreaterThanOrEqual(1);

    const d = await c.as("hrAll", (tx) => changeDetail(tx, changeId));
    expect(d.orgs[0].lines.map((l) => l.label)).toEqual(expect.arrayContaining(["신설", "이름"]));
    const hire = d.people.find((p) => p.name === "새사원");
    expect(hire?.isHire).toBe(true);
    expect(hire?.lines.find((l) => l.label === "소속")?.value).toBe("데이터팀");
    // 전보하면 직책은 자동으로 해제된다(PRD 14.4-9)
    expect(d.people.find((p) => p.employeeId === c.people.a1)?.lines).toEqual([
      { label: "소속", value: "영업2팀" },
      { label: "직책", value: "해제" },
    ]);
    expect(d.people.find((p) => p.employeeId === c.people.a2)?.lines[0]).toEqual({
      label: "휴직",
      value: "2026-12-01 ~ 2027-02-28",
    });
    expect(d.hiddenCount).toBe(0);
  });

  it("구성원은 변경 건을 볼 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await expect(c.as("a1", (tx) => listChanges(tx))).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("지정 범위 HR에게는 범위 밖 사원 항목이 보이지 않고 숨은 수로 알려 준다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const id = await c.as("hrAll", async (tx) => {
      const id = await createChange(tx, { kind: "personnel", effectiveDate: "2026-12-01" });
      await addPersonnelAction(tx, id, c.people.a1, { gradeId: c.codes.manager });
      await addPersonnelAction(tx, id, c.people.m1, { gradeId: c.codes.manager });
      return id;
    });
    const d = await c.as("hrSales", (tx) => changeDetail(tx, id));
    expect(d.people.map((p) => p.employeeId)).toEqual([c.people.a1]);
    expect(d.hiddenCount).toBe(1);
    expect(d.change.createdBy).toBeNull();
    expect(d.change.createdByEmail).toBeNull();
    const list = await c.as("hrSales", (tx) => listChanges(tx));
    expect(list.rows.find((r) => r.id === id)?.createdBy).toBeNull();
    const audit = await c.run((tx) =>
      tx.execute(
        sql`select target_id from audit_logs where action = 'view.change' and actor_user_id = ${c.users.hrSales}`,
      ),
    );
    expect(audit.rows).toEqual([{ target_id: c.people.a1 }]);
    const previous = await c.as("hrSales", (tx) => pendingChangeCount(tx));
    const outside = await c.as("hrAll", async (tx) => {
      const change = await createChange(tx, {
        kind: "personnel",
        effectiveDate: "2026-12-01",
        title: "범위 밖 사원",
      });
      await addPersonnelAction(tx, change, c.people.m1, { gradeId: c.codes.manager });
      return change;
    });
    expect(await c.as("hrSales", (tx) => pendingChangeCount(tx))).toBe(previous);
    await expect(c.as("hrSales", (tx) => changeDetail(tx, outside))).rejects.toMatchObject({
      code: "CHANGE_NOT_FOUND",
    });
    expect(
      (await c.as("hrSales", (tx) => listChanges(tx))).rows.some((r) => r.id === outside),
    ).toBe(false);
  });
});

describe("승인대기 건에서 줄 빼기", () => {
  it("입사 줄을 빼면 등록 전 사원도 지워지고, 확정된 건은 뺄 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { id, newbie } = await c.as("hrAll", async (tx) => {
      const id = await createChange(tx, { kind: "hire", effectiveDate: "2026-12-01" });
      const newbie = await addHire(tx, id, { name: "빼질사원", orgId: c.orgs.team1 });
      await addHire(tx, id, { name: "남을사원", orgId: c.orgs.team1 });
      return { id, newbie };
    });
    await c.as("hrAll", (tx) => removeChangeEmployee(tx, id, newbie));
    const d = await c.as("hrAll", (tx) => changeDetail(tx, id));
    expect(d.people.map((p) => p.name)).toEqual(["남을사원"]);
    const left = await c.run((tx) =>
      tx.execute(sql`select count(*)::int as n from employees where name = ${"빼질사원"}`),
    );
    expect((left.rows[0] as { n: number }).n).toBe(0);

    await c.as("hrAll", (tx) => confirmChange(tx, id));
    const remaining = d.people[0].employeeId;
    await expect(
      c.as("hrAll", (tx) => removeChangeEmployee(tx, id, remaining)),
    ).rejects.toMatchObject({
      code: "CHANGE_NOT_PENDING",
    });
  });

  it("신설 조직 줄은 그 조직으로 발령한 사원 줄이 있으면 뺄 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { id, org, person } = await c.as("hrAll", async (tx) => {
      const id = await createChange(tx, { kind: "batch", effectiveDate: "2026-12-01" });
      const org = await addOrgCreate(tx, id, { name: "임시팀" });
      const person = await addHire(tx, id, { name: "임시사원", orgId: org });
      return { id, org, person };
    });
    await expect(c.as("hrAll", (tx) => removeChangeOrg(tx, id, org))).rejects.toMatchObject({
      code: "ORG_IN_USE",
    });
    await c.as("hrAll", (tx) => removeChangeEmployee(tx, id, person));
    await c.as("hrAll", (tx) => removeChangeOrg(tx, id, org));
    const d = await c.as("hrAll", (tx) => changeDetail(tx, id));
    expect(d.orgs).toEqual([]);
    // 지정 범위 HR은 조직 줄을 뺄 수 없다
    await expect(c.as("hrSales", (tx) => removeChangeOrg(tx, id, org))).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
  });
});

describe("사원 목록", () => {
  it("조직(하위 포함)·상태·검색으로 거르고 범위 밖 사원은 나오지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const sales = await c.as("hrAll", (tx) =>
      employeeList(tx, { date: TODAY, orgId: c.orgs.sales }),
    );
    // 영업본부 + 영업1팀·영업2팀
    expect(sales.rows.map((r) => r.name).sort()).toEqual(
      ["강본부", "김일팀", "나영업", "다영업", "박이팀", "라영업"].sort(),
    );
    expect(sales.rows.find((r) => r.name === "나영업")?.orgPath).toBe("영업본부 > 영업1팀");
    const found = await c.as("hrAll", (tx) => employeeList(tx, { date: TODAY, q: "마케" }));
    expect(found.rows.map((r) => r.name).sort()).toEqual(["마마케", "바마케"]);
    // 리더(영업1팀장)는 자기 팀만
    const lead = await c.as("lead1", (tx) => employeeList(tx, { date: TODAY }));
    expect(lead.rows.map((r) => r.name).sort()).toEqual(["김일팀", "나영업", "다영업"].sort());
  });
});

describe("15. 1,000명 회사", () => {
  it("조직도·사원 목록(50명씩)이 2초 안에 나온다", async () => {
    const company = await createSampleCompany(testDb.db, { employees: 1000 });
    const hr = await testDb.db.execute(
      sql`select u.id from users u join user_roles r on r.user_id = u.id
          where u.tenant_id = ${company.tenantId} and r.role = 'hr' and r.scope = 'all' limit 1`,
    );
    const userId = (hr.rows[0] as { id: string }).id;
    const as = <T>(fn: Parameters<typeof withUser<T>>[2]) =>
      withUser(testDb.db, { tenantId: company.tenantId, userId }, fn);
    const today = TODAY;
    let started = performance.now();
    const chart = await as((tx) => orgChartAsOf(tx, today));
    const chartMs = performance.now() - started;
    started = performance.now();
    const list = await as((tx) => employeeList(tx, { date: today, page: 3 }));
    const listMs = performance.now() - started;
    expect(chart.totalHeadcount).toBeGreaterThan(900);
    expect(list.rows).toHaveLength(50);
    console.log(`1,000명: 조직도 ${chartMs.toFixed(0)}ms, 사원 목록 ${listMs.toFixed(0)}ms`);
    expect(chartMs).toBeLessThan(2000);
    expect(listMs).toBeLessThan(2000);
  }, 120_000);
});
