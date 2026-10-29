import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approved, findNode, hire, setupCompany } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import {
  addOrgCreate,
  addPersonnelAction,
  closeCode,
  confirmChange,
  correctEmpFact,
  createChange,
  createCode,
  employeeAsOf,
  employeeHistory,
  employeesAsOf,
  listCorrections,
  orgChartAsOf,
  withTenant,
} from ".";

// 검증 시나리오 마·바·사·아 (docs/phase0-2-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

async function companyWithTeams() {
  const company = await setupCompany(testDb.db);
  const orgs = await company.run(async (tx) => {
    const { result } = await approved(tx, "2020-01-01", async (c) => ({
      team1: await addOrgCreate(tx, c, { name: "영업1팀" }),
      team2: await addOrgCreate(tx, c, { name: "영업2팀" }),
    }));
    return result;
  });
  return { ...company, ...orgs };
}

describe("마. 정정", () => {
  it("직급을 잘못 입력해 정정하면 새 이력이 생기지 않고, 정정 이력에 변경 전후 값·수정자·사유가 남는다", async () => {
    const { run, team1, codes } = await companyWithTeams();
    await run(async (tx) => {
      const person = await hire(tx, "2025-01-01", {
        name: "오입력",
        orgId: team1,
        gradeId: codes.staff,
      });
      const before = await employeeHistory(tx, person);
      const gradeFact = before.find((f) => f.dimension === "grade");

      await correctEmpFact(
        tx,
        gradeFact?.factId as string,
        { codeId: codes.senior },
        { reason: "입사 등록 시 직급 입력 실수", correctedBy: "인사담당자" },
      );

      expect(await employeeHistory(tx, person)).toHaveLength(before.length);
      expect((await employeeAsOf(tx, person, "2025-01-01"))?.grade?.name).toBe("대리");
      expect(await listCorrections(tx, gradeFact?.factId as string)).toEqual([
        expect.objectContaining({
          field: "codeId",
          beforeValue: codes.staff,
          afterValue: codes.senior,
          correctedBy: "인사담당자",
          reason: "입사 등록 시 직급 입력 실수",
        }),
      ]);
    });
  });

  it("사유 없이 정정하려 하면 거부된다", async () => {
    const { run, team1, codes } = await companyWithTeams();
    await run(async (tx) => {
      const person = await hire(tx, "2025-01-01", {
        name: "무사유",
        orgId: team1,
        gradeId: codes.staff,
      });
      const fact = (await employeeHistory(tx, person)).find((f) => f.dimension === "grade");
      for (const reason of ["", "   "]) {
        await expect(
          correctEmpFact(tx, fact?.factId as string, { codeId: codes.senior }, { reason }),
        ).rejects.toMatchObject({ code: "REASON_REQUIRED" });
      }
      expect((await employeeAsOf(tx, person, "2025-01-01"))?.grade?.name).toBe("사원");
    });
  });
});

describe("바. 겸직·휴직", () => {
  it("재직 중인 사원에게 같은 날짜로 주 소속을 2개 지정하면 거부된다", async () => {
    const { run, team1, team2 } = await companyWithTeams();
    await run(async (tx) => {
      const person = await hire(tx, "2025-01-01", { name: "두소속", orgId: team1 });

      // 한 건 안에서 두 번
      const same = await createChange(tx, { kind: "personnel", effectiveDate: "2025-06-01" });
      await addPersonnelAction(tx, same, person, { orgId: team2 });
      await expect(addPersonnelAction(tx, same, person, { orgId: team1 })).rejects.toMatchObject({
        code: "DUPLICATE_IN_CHANGE",
      });

      // 서로 다른 건으로 같은 날짜에
      await confirmChange(tx, same);
      const other = await createChange(tx, { kind: "personnel", effectiveDate: "2025-06-01" });
      await addPersonnelAction(tx, other, person, { orgId: team1 });
      await expect(confirmChange(tx, other)).rejects.toMatchObject({
        code: "DUPLICATE_SAME_DAY",
      });
      expect((await employeeAsOf(tx, person, "2025-06-01"))?.org?.name).toBe("영업2팀");
    });
  });

  it("휴직자는 소속이 유지되고, 인원 집계에서 휴직으로 따로 표시된다", async () => {
    const { run, team1 } = await companyWithTeams();
    await run(async (tx) => {
      const person = await hire(tx, "2025-01-01", { name: "육아휴", orgId: team1 });
      await hire(tx, "2025-01-01", { name: "재직중", orgId: team1 });
      await approved(tx, "2026-04-01", (c) =>
        addPersonnelAction(tx, c, person, { status: "leave", leaveEndDate: "2026-06-30" }),
      );

      const during = await employeeAsOf(tx, person, "2026-05-01");
      expect(during?.status).toBe("leave");
      expect(during?.org?.name).toBe("영업1팀");
      const team = findNode(await orgChartAsOf(tx, "2026-05-01"), "영업1팀");
      expect(team?.headcount).toBe(2);
      expect(team?.leaveCount).toBe(1);

      // 휴직 종료일 다음 날 자동으로 재직
      expect((await employeeAsOf(tx, person, "2026-07-01"))?.status).toBe("active");
      expect(findNode(await orgChartAsOf(tx, "2026-07-01"), "영업1팀")?.leaveCount).toBe(0);
    });
  });
});

describe("사. 코드표", () => {
  it("직급 체계를 바꾼 뒤에도 바꾸기 전 날짜로 조회하면 당시 직급명이 나온다", async () => {
    const { run, team1, codes } = await companyWithTeams();
    await run(async (tx) => {
      const person = await hire(tx, "2025-01-01", {
        name: "체계변",
        orgId: team1,
        gradeId: codes.staff,
      });
      // 2026-01-01부터 사원·대리·과장 → 매니저 체계로 개편
      for (const id of [codes.staff, codes.senior, codes.manager]) {
        await closeCode(tx, id, "2025-12-31");
      }
      const newGrade = await createCode(tx, {
        kind: "grade",
        code: "M1",
        name: "매니저",
        validFrom: "2026-01-01",
      });
      await approved(tx, "2026-01-01", (c) =>
        addPersonnelAction(tx, c, person, { gradeId: newGrade }),
      );

      expect((await employeeAsOf(tx, person, "2025-06-30"))?.grade?.name).toBe("사원");
      expect((await employeeAsOf(tx, person, "2026-01-01"))?.grade?.name).toBe("매니저");

      // 사용이 끝난 코드로는 새 발령을 낼 수 없다
      const late = await createChange(tx, { kind: "personnel", effectiveDate: "2026-02-01" });
      await addPersonnelAction(tx, late, person, { gradeId: codes.senior });
      await expect(confirmChange(tx, late)).rejects.toMatchObject({ code: "CODE_NOT_VALID" });
    });
  });
});

describe("아. 고객사 분리", () => {
  it("A사로 조회하면 B사 사원이 보이지 않는다", async () => {
    const a = await companyWithTeams();
    const b = await companyWithTeams();
    await a.run((tx) => hire(tx, "2025-01-01", { name: "에이사원", orgId: a.team1 }));
    await b.run((tx) => hire(tx, "2025-01-01", { name: "비사원", orgId: b.team1 }));

    await a.run(async (tx) => {
      const names = (await employeesAsOf(tx, "2025-06-30")).map((e) => e.name);
      expect(names).toEqual(["에이사원"]);
      const raw = await tx.execute(sql`select name from employees`);
      expect(raw.rows).toEqual([{ name: "에이사원" }]);
    });

    // B사 조직으로 발령하려 해도 A사에서는 보이지 않아 막힌다
    await a.run(async (tx) => {
      const [person] = await employeesAsOf(tx, "2025-06-30");
      const change = await createChange(tx, { kind: "personnel", effectiveDate: "2025-07-01" });
      await addPersonnelAction(tx, change, person.employeeId, { orgId: b.team1 });
      await expect(confirmChange(tx, change)).rejects.toMatchObject({ code: "ORG_NOT_OPEN" });
    });
  });

  it("고객사를 지정하지 않고 조회하면 아무것도 나오지 않는다", async () => {
    const a = await companyWithTeams();
    await a.run((tx) => hire(tx, "2025-01-01", { name: "숨김", orgId: a.team1 }));

    const counts = await testDb.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_user`);
      const result = await tx.execute(sql`
        select
          (select count(*) from tenants)::int as tenants,
          (select count(*) from employees)::int as employees,
          (select count(*) from organizations)::int as organizations,
          (select count(*) from codes)::int as codes
      `);
      return result.rows[0];
    });
    expect(counts).toEqual({ tenants: 0, employees: 0, organizations: 0, codes: 0 });

    // 고객사 지정 함수를 거치면 보인다
    const visible = await withTenant(testDb.db, a.tenantId, (tx) =>
      employeesAsOf(tx, "2025-06-30"),
    );
    expect(visible.map((e) => e.name)).toEqual(["숨김"]);
  });
});
