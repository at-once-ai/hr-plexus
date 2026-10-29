import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approved, findNode, hire, setupCompany } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import {
  addHire,
  addOrgClose,
  addOrgCreate,
  addOrgUpdate,
  addPersonnelAction,
  cancelChange,
  confirmChange,
  createChange,
  employeeAsOf,
  employeeHistory,
  findWarnings,
  orgChartAsOf,
  rejectChange,
  type Tx,
} from ".";

// 검증 시나리오 다·라 (docs/phase0-2-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

// 회사 › 영업본부 › 영업1팀·영업2팀, 사원 1명(2024-01-01 입사, 영업1팀 사원)
async function companyWithPerson() {
  const company = await setupCompany(testDb.db);
  const { codes } = company;
  const ids = await company.run(async (tx) => {
    const { result: orgs } = await approved(tx, "2020-01-01", async (c) => {
      const division = await addOrgCreate(tx, c, { name: "영업본부", unitId: codes.division });
      return {
        division,
        team1: await addOrgCreate(tx, c, { name: "영업1팀", parentId: division }),
        team2: await addOrgCreate(tx, c, { name: "영업2팀", parentId: division }),
      };
    });
    const person = await hire(tx, "2024-01-01", {
      name: "한발령",
      orgId: orgs.team1,
      gradeId: codes.staff,
    });
    return { ...orgs, person };
  });
  return { ...company, ...ids };
}

async function snapshot(tx: Tx, employeeId: string, date: string) {
  const e = await employeeAsOf(tx, employeeId, date);
  return { org: e?.org?.name, grade: e?.grade?.name, duty: e?.duty?.name ?? null };
}

describe("다. 발령", () => {
  it("한 달에 4번(3/3 전보, 3/10 승진, 3/17 전보, 3/24 직책 임명) 발령을 내면 각 날짜로 조회한 소속·직급·직책이 모두 맞다", async () => {
    const { run, person, team1, team2, codes } = await companyWithPerson();
    await run(async (tx) => {
      await approved(tx, "2026-03-03", (c) => addPersonnelAction(tx, c, person, { orgId: team2 }));
      await approved(tx, "2026-03-10", (c) =>
        addPersonnelAction(tx, c, person, { gradeId: codes.senior }),
      );
      await approved(tx, "2026-03-17", (c) => addPersonnelAction(tx, c, person, { orgId: team1 }));
      await approved(tx, "2026-03-24", (c) =>
        addPersonnelAction(tx, c, person, { dutyId: codes.teamLead }),
      );

      expect(await snapshot(tx, person, "2026-03-02")).toEqual({
        org: "영업1팀",
        grade: "사원",
        duty: null,
      });
      expect(await snapshot(tx, person, "2026-03-03")).toEqual({
        org: "영업2팀",
        grade: "사원",
        duty: null,
      });
      expect(await snapshot(tx, person, "2026-03-10")).toEqual({
        org: "영업2팀",
        grade: "대리",
        duty: null,
      });
      expect(await snapshot(tx, person, "2026-03-17")).toEqual({
        org: "영업1팀",
        grade: "대리",
        duty: null,
      });
      expect(await snapshot(tx, person, "2026-03-24")).toEqual({
        org: "영업1팀",
        grade: "대리",
        duty: "팀장",
      });
    });
  });

  it("그중 3/10 승진을 취소해도 3/17 전보는 그대로이고 직급은 승진 전 직급이다", async () => {
    const { run, person, team1, team2, codes } = await companyWithPerson();
    await run(async (tx) => {
      await approved(tx, "2026-03-03", (c) => addPersonnelAction(tx, c, person, { orgId: team2 }));
      const { changeId: promotion } = await approved(tx, "2026-03-10", (c) =>
        addPersonnelAction(tx, c, person, { gradeId: codes.senior }),
      );
      await approved(tx, "2026-03-17", (c) => addPersonnelAction(tx, c, person, { orgId: team1 }));

      await cancelChange(tx, promotion, { today: "2026-03-01" });

      expect(await snapshot(tx, person, "2026-03-10")).toEqual({
        org: "영업2팀",
        grade: "사원",
        duty: null,
      });
      expect(await snapshot(tx, person, "2026-03-20")).toEqual({
        org: "영업1팀",
        grade: "사원",
        duty: null,
      });
    });
  });

  it("같은 날 승진과 전보는 발령 한 건으로 처리된다", async () => {
    const { run, person, team2, codes } = await companyWithPerson();
    await run(async (tx) => {
      const { changeId } = await approved(tx, "2026-04-01", (c) =>
        addPersonnelAction(tx, c, person, { orgId: team2, gradeId: codes.senior }),
      );
      expect(await snapshot(tx, person, "2026-04-01")).toEqual({
        org: "영업2팀",
        grade: "대리",
        duty: null,
      });
      const facts = (await employeeHistory(tx, person)).filter((f) => f.changeId === changeId);
      expect(facts.map((f) => f.dimension).sort()).toEqual(["duty", "grade", "primary_org"]);
    });
  });

  it("같은 사원에게 효력일이 겹치는 승인대기 발령이 있으면 경고한다", async () => {
    const { run, person, team2, codes } = await companyWithPerson();
    await run(async (tx) => {
      const first = await createChange(tx, { kind: "personnel", effectiveDate: "2026-05-01" });
      await addPersonnelAction(tx, first, person, { orgId: team2 });
      const second = await createChange(tx, { kind: "personnel", effectiveDate: "2026-05-01" });
      await addPersonnelAction(tx, second, person, { gradeId: codes.senior });
      const other = await createChange(tx, { kind: "personnel", effectiveDate: "2026-05-02" });
      await addPersonnelAction(tx, other, person, { gradeId: codes.manager });

      const warnings = await findWarnings(tx, second);
      expect(warnings).toEqual([
        expect.objectContaining({ employeeId: person, otherChangeId: first }),
      ]);
    });
  });

  it("효력일이 미래인 확정 발령은 오늘 기준 조회에는 없고, 효력일 기준 조회에는 반영된다", async () => {
    const { run, person, team2 } = await companyWithPerson();
    await run(async (tx) => {
      await approved(tx, "2026-12-01", (c) => addPersonnelAction(tx, c, person, { orgId: team2 }));
      expect((await snapshot(tx, person, "2026-11-30")).org).toBe("영업1팀");
      expect((await snapshot(tx, person, "2026-12-01")).org).toBe("영업2팀");
    });
  });

  it("효력일이 지난 소급 발령을 확정하면 과거 날짜 조회에 반영된다", async () => {
    const { run, person, codes } = await companyWithPerson();
    await run(async (tx) => {
      await approved(tx, "2025-06-01", (c) =>
        addPersonnelAction(tx, c, person, { gradeId: codes.senior }),
      );
      expect((await snapshot(tx, person, "2025-05-31")).grade).toBe("사원");
      expect((await snapshot(tx, person, "2025-07-01")).grade).toBe("대리");
    });
  });

  it("조직개편 일괄 건(조직 신설 + 발령 여러 개)은 한 번에 승인되고 같은 효력일에 함께 반영된다", async () => {
    const { run, person, division, team1, codes } = await companyWithPerson();
    await run(async (tx) => {
      const other = await hire(tx, "2024-01-01", { name: "윤실장", orgId: team1 });
      const batch = await createChange(tx, { kind: "batch", effectiveDate: "2026-01-01" });
      const office = await addOrgCreate(tx, batch, {
        name: "영업실",
        parentId: division,
        unitId: codes.office,
      });
      await addOrgUpdate(tx, batch, team1, { parentId: office });
      await addPersonnelAction(tx, batch, other, { orgId: office, dutyId: codes.officeHead });
      await addPersonnelAction(tx, batch, person, { gradeId: codes.senior });

      // 승인 전에는 아무것도 반영되지 않는다
      expect(findNode(await orgChartAsOf(tx, "2026-01-01"), "영업실")).toBeUndefined();

      await confirmChange(tx, batch);
      const chart = await orgChartAsOf(tx, "2026-01-01");
      const officeNode = findNode(chart, "영업실");
      expect(officeNode?.leaders.map((l) => l.name)).toEqual(["윤실장"]);
      expect(officeNode?.children.map((c) => c.name)).toEqual(["영업1팀"]);
      expect((await snapshot(tx, person, "2026-01-01")).grade).toBe("대리");
      expect(findNode(await orgChartAsOf(tx, "2025-12-31"), "영업실")).toBeUndefined();
    });
  });

  it("조직개편 일괄 건에 규칙 위반이 하나라도 있으면 아무것도 반영되지 않는다", async () => {
    const { run, person, codes } = await companyWithPerson();
    await run(async (tx) => {
      const batch = await createChange(tx, { kind: "batch", effectiveDate: "2026-01-01" });
      await addOrgCreate(tx, batch, { name: "영업실", unitId: codes.office });
      await addPersonnelAction(tx, batch, person, { gradeId: codes.senior });
      // 인원이 남아 있는 영업1팀을 폐지하려 함
      const team1 = (await employeeAsOf(tx, person, "2025-12-31"))?.org?.id as string;
      await addOrgClose(tx, batch, team1);
      await expect(confirmChange(tx, batch)).rejects.toMatchObject({ code: "ORG_HAS_MEMBERS" });

      expect(findNode(await orgChartAsOf(tx, "2026-01-01"), "영업실")).toBeUndefined();
      expect((await snapshot(tx, person, "2026-01-01")).grade).toBe("사원");
    });
  });
});

describe("라. 승인", () => {
  it("승인대기 상태로 등록한 사원은 조회에 나오지 않고, 확정한 뒤에 나온다", async () => {
    const { run, team2 } = await companyWithPerson();
    await run(async (tx) => {
      const change = await createChange(tx, { kind: "hire", effectiveDate: "2026-02-01" });
      const newcomer = await addHire(tx, change, { empNo: "N001", name: "신입사", orgId: team2 });

      expect(await employeeAsOf(tx, newcomer, "2026-02-01")).toBeNull();
      expect(findNode(await orgChartAsOf(tx, "2026-02-01"), "영업2팀")?.headcount).toBe(0);

      await confirmChange(tx, change);
      expect((await employeeAsOf(tx, newcomer, "2026-02-01"))?.name).toBe("신입사");
      expect(findNode(await orgChartAsOf(tx, "2026-02-01"), "영업2팀")?.headcount).toBe(1);
    });
  });

  it("반려된 발령은 조회에 반영되지 않는다", async () => {
    const { run, person, team2 } = await companyWithPerson();
    await run(async (tx) => {
      const change = await createChange(tx, { kind: "personnel", effectiveDate: "2026-02-01" });
      await addPersonnelAction(tx, change, person, { orgId: team2 });
      await rejectChange(tx, change);
      expect((await snapshot(tx, person, "2026-02-01")).org).toBe("영업1팀");
      await expect(confirmChange(tx, change)).rejects.toMatchObject({
        code: "CHANGE_NOT_PENDING",
      });
    });
  });

  it("효력일이 지난 확정 발령은 취소할 수 없다", async () => {
    const { run, person, team2 } = await companyWithPerson();
    await run(async (tx) => {
      const { changeId } = await approved(tx, "2026-03-10", (c) =>
        addPersonnelAction(tx, c, person, { orgId: team2 }),
      );
      await expect(cancelChange(tx, changeId, { today: "2026-03-15" })).rejects.toMatchObject({
        code: "ALREADY_EFFECTIVE",
      });
      expect((await snapshot(tx, person, "2026-03-15")).org).toBe("영업2팀");
    });
  });
});

describe("차. 개발 중 확인한 규칙 (PRD v1.5.2)", () => {
  it("전보 발령에 직책을 정하지 않으면 기존 직책은 해제되고, 함께 정하면 새 직책이 된다", async () => {
    const { run, person, team1, team2, codes } = await companyWithPerson();
    await run(async (tx) => {
      await approved(tx, "2026-03-01", (c) =>
        addPersonnelAction(tx, c, person, { dutyId: codes.teamLead }),
      );
      await approved(tx, "2026-04-01", (c) => addPersonnelAction(tx, c, person, { orgId: team2 }));
      await approved(tx, "2026-05-01", (c) =>
        addPersonnelAction(tx, c, person, { orgId: team1, dutyId: codes.teamLead }),
      );

      expect(await snapshot(tx, person, "2026-03-31")).toMatchObject({ duty: "팀장" });
      expect(await snapshot(tx, person, "2026-04-01")).toMatchObject({
        org: "영업2팀",
        duty: null,
      });
      expect(await snapshot(tx, person, "2026-05-01")).toMatchObject({
        org: "영업1팀",
        duty: "팀장",
      });
    });
  });

  it("하위 조직이 남아 있는 조직은 폐지를 확정할 수 없고, 남은 하위 조직 목록이 나온다", async () => {
    const { run, division } = await companyWithPerson();
    await run(async (tx) => {
      const change = await createChange(tx, { kind: "org", effectiveDate: "2026-06-01" });
      await addOrgClose(tx, change, division);
      await expect(confirmChange(tx, change)).rejects.toMatchObject({
        code: "ORG_HAS_CHILDREN",
        details: { children: expect.arrayContaining(["영업1팀", "영업2팀"]) },
      });
      expect(findNode(await orgChartAsOf(tx, "2026-06-01"), "영업본부")).toBeDefined();
    });
  });

  it("입사 건 뒤에 그 사원의 발령이 확정되어 있으면 입사 건을 취소할 수 없고, 발령을 먼저 취소하면 취소된다", async () => {
    const { run, team1, codes } = await companyWithPerson();
    await run(async (tx) => {
      const { changeId: hireChange, result: newcomer } = await approved(
        tx,
        "2026-11-15",
        (c) => addHire(tx, c, { empNo: "N-1", name: "예정자", orgId: team1, gradeId: codes.staff }),
        "hire",
      );
      const { changeId: promotion } = await approved(tx, "2026-12-01", (c) =>
        addPersonnelAction(tx, c, newcomer, { gradeId: codes.senior }),
      );

      const today = "2026-11-01";
      await expect(cancelChange(tx, hireChange, { today })).rejects.toMatchObject({
        code: "CANCEL_HAS_DEPENDENTS",
      });
      expect((await snapshot(tx, newcomer, "2026-12-01")).grade).toBe("대리");

      await cancelChange(tx, promotion, { today });
      await cancelChange(tx, hireChange, { today });
      expect(await employeeAsOf(tx, newcomer, "2026-12-01")).toBeFalsy();
    });
  });
});
