import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approved, hire, setupCompany } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import {
  addOrgCreate,
  addPersonnelAction,
  correctEmpFact,
  createCode,
  createSampleCompany,
  employeeAsOf,
  employeeHistory,
  employeesAsOf,
  listCorrections,
  withTenant,
} from ".";
import { SAMPLE_START } from "./sample";

// 검증 시나리오 카 (docs/phase0-2-plan.md, 0-2b 직무 코드)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

async function companyWithJobs() {
  const company = await setupCompany(testDb.db);
  const data = await company.run(async (tx) => {
    const jobs = {
      sales: await createCode(tx, { kind: "job", code: "J_SALES", name: "영업" }),
      marketing: await createCode(tx, { kind: "job", code: "J_MKT", name: "마케팅" }),
    };
    const { result: team } = await approved(tx, "2020-01-01", (c) =>
      addOrgCreate(tx, c, { name: "영업1팀" }),
    );
    const person = await hire(tx, "2024-01-01", {
      name: "한직무",
      orgId: team,
      gradeId: company.codes.staff,
      jobId: jobs.sales,
    });
    return { jobs, team, person };
  });
  return { ...company, ...data };
}

describe("카. 직무", () => {
  it("입사할 때 지정한 직무가 조회되고, 직무를 바꾸는 발령을 내면 효력일부터 새 직무가 나온다", async () => {
    const { run, person, jobs } = await companyWithJobs();
    await run(async (tx) => {
      await approved(tx, "2026-03-01", (c) =>
        addPersonnelAction(tx, c, person, { jobId: jobs.marketing }),
      );
      expect((await employeeAsOf(tx, person, "2026-02-28"))?.job?.name).toBe("영업");
      const after = await employeeAsOf(tx, person, "2026-03-01");
      expect(after?.job?.name).toBe("마케팅");
      // 바뀐 항목만 기록하므로 직급은 그대로
      expect(after?.grade?.name).toBe("사원");
    });
  });

  it("직무를 잘못 입력해 정정하면 새 이력 없이 고쳐지고 정정 이력이 남는다", async () => {
    const { run, person, jobs } = await companyWithJobs();
    await run(async (tx) => {
      const before = await employeeHistory(tx, person);
      const jobFact = before.find((f) => f.dimension === "job");
      await correctEmpFact(
        tx,
        jobFact?.factId as string,
        { codeId: jobs.marketing },
        { reason: "입사 등록 시 직무 입력 실수" },
      );
      expect(await employeeHistory(tx, person)).toHaveLength(before.length);
      expect((await employeeAsOf(tx, person, "2024-01-01"))?.job?.name).toBe("마케팅");
      expect(await listCorrections(tx, jobFact?.factId as string)).toMatchObject([
        { field: "codeId", beforeValue: jobs.sales, afterValue: jobs.marketing },
      ]);
    });
  });

  it("샘플 회사 사원은 모두 직무가 있다", async () => {
    const company = await createSampleCompany(testDb.db, { emailDomain: "job-sample.test" });
    await withTenant(testDb.db, company.tenantId, async (tx) => {
      const people = await employeesAsOf(tx, SAMPLE_START);
      expect(people).toHaveLength(50);
      expect(people.every((p) => p.jobId)).toBe(true);
    });
  });
});
