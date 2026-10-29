import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approved, findNode, hire, setupCompany } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import {
  addConcurrent,
  addOrgClose,
  addOrgCreate,
  addOrgUpdate,
  confirmChange,
  createChange,
  employeeAsOf,
  orgChartAsOf,
  orgPath,
} from ".";

// 검증 시나리오 가·나 (docs/phase0-2-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

// 회사 › 영업본부 › 영업1팀·영업2팀 (2020-01-01 신설)
async function salesCompany() {
  const company = await setupCompany(testDb.db);
  const orgs = await company.run(async (tx) => {
    const { result } = await approved(tx, "2020-01-01", async (c) => {
      const division = await addOrgCreate(tx, c, {
        name: "영업본부",
        unitId: company.codes.division,
      });
      const team1 = await addOrgCreate(tx, c, {
        name: "영업1팀",
        parentId: division,
        unitId: company.codes.team,
      });
      const team2 = await addOrgCreate(tx, c, {
        name: "영업2팀",
        parentId: division,
        unitId: company.codes.team,
      });
      return { division, team1, team2 };
    });
    return result;
  });
  return { ...company, orgs };
}

describe("가. 조직도 시점 조회", () => {
  it("2025-12-31 기준 조직도는 회사 › 영업본부 › 영업1팀이고, 2026-01-01 개편 후에는 회사 › 영업본부 › 영업실 › 영업1팀이다", async () => {
    const { run, orgs, codes } = await salesCompany();
    await run(async (tx) => {
      await approved(tx, "2026-01-01", async (c) => {
        const office = await addOrgCreate(tx, c, {
          name: "영업실",
          parentId: orgs.division,
          unitId: codes.office,
        });
        await addOrgUpdate(tx, c, orgs.team1, { parentId: office });
      });
      const before = await orgChartAsOf(tx, "2025-12-31");
      const after = await orgChartAsOf(tx, "2026-01-01");
      expect(orgPath(before, orgs.team1)).toEqual(["회사", "영업본부", "영업1팀"]);
      expect(orgPath(after, orgs.team1)).toEqual(["회사", "영업본부", "영업실", "영업1팀"]);
      expect(findNode(after, "영업실")?.unit?.name).toBe("실");
    });
  });

  it("개편 전 날짜로 조회하면 영업실은 보이지 않는다", async () => {
    const { run, orgs, codes } = await salesCompany();
    await run(async (tx) => {
      await approved(tx, "2026-01-01", (c) =>
        addOrgCreate(tx, c, { name: "영업실", parentId: orgs.division, unitId: codes.office }),
      );
      expect(findNode(await orgChartAsOf(tx, "2025-12-31"), "영업실")).toBeUndefined();
      expect(findNode(await orgChartAsOf(tx, "2026-01-01"), "영업실")).toBeDefined();
    });
  });

  it("상위 조직 없이 만든 디자인팀은 회사 직속으로 조회된다", async () => {
    const { run } = await salesCompany();
    await run(async (tx) => {
      const { result: design } = await approved(tx, "2024-01-01", (c) =>
        addOrgCreate(tx, c, { name: "디자인팀" }),
      );
      expect(orgPath(await orgChartAsOf(tx, "2024-01-01"), design)).toEqual(["회사", "디자인팀"]);
    });
  });

  it("조직 이름을 바꾼 뒤에도 바꾸기 전 날짜로 조회하면 옛 이름이 나온다", async () => {
    const { run, orgs } = await salesCompany();
    await run(async (tx) => {
      await approved(tx, "2026-01-01", (c) =>
        addOrgUpdate(tx, c, orgs.team1, { name: "국내영업팀" }),
      );
      expect(findNode(await orgChartAsOf(tx, "2025-12-31"), "영업1팀")?.id).toBe(orgs.team1);
      expect(findNode(await orgChartAsOf(tx, "2026-01-01"), "국내영업팀")?.id).toBe(orgs.team1);
    });
  });

  it("TFT 종료일 다음 날에는 TFT가 조직도에 없고, TFT 겸직도 자동으로 끝난다", async () => {
    const { run, orgs, codes } = await salesCompany();
    await run(async (tx) => {
      const person = await hire(tx, "2025-01-01", { name: "김겸직", orgId: orgs.team1 });
      const { result: tft } = await approved(tx, "2026-01-01", (c) =>
        addOrgCreate(tx, c, { name: "신사업TFT", endDate: "2026-03-31" }),
      );
      await approved(tx, "2026-01-02", (c) =>
        addConcurrent(tx, c, person, { orgId: tft, dutyId: codes.teamLead }),
      );

      const lastDay = await orgChartAsOf(tx, "2026-03-31");
      expect(findNode(lastDay, "신사업TFT")?.concurrentMembers.map((m) => m.name)).toEqual([
        "김겸직",
      ]);
      const nextDay = await orgChartAsOf(tx, "2026-04-01");
      expect(findNode(nextDay, "신사업TFT")).toBeUndefined();
      expect((await employeeAsOf(tx, person, "2026-04-01"))?.concurrents).toEqual([]);
      expect((await employeeAsOf(tx, person, "2026-04-01"))?.org?.name).toBe("영업1팀");
    });
  });

  it("주 소속 인원이 남아 있는 TFT는 폐지를 확정할 수 없고, 남은 인원 목록이 나온다", async () => {
    const { run } = await salesCompany();
    const { tft } = await run(async (tx) => {
      const { result: tft } = await approved(tx, "2026-01-01", (c) =>
        addOrgCreate(tx, c, { name: "신사업TFT", kind: "temporary" }),
      );
      await hire(tx, "2026-01-01", { name: "박잔류", orgId: tft });
      return { tft };
    });
    await run(async (tx) => {
      const change = await createChange(tx, { kind: "org", effectiveDate: "2026-06-01" });
      await addOrgClose(tx, change, tft);
      await expect(confirmChange(tx, change)).rejects.toMatchObject({
        code: "ORG_HAS_MEMBERS",
        details: { members: [{ name: "박잔류" }] },
      });
      expect(findNode(await orgChartAsOf(tx, "2026-06-01"), "신사업TFT")).toBeDefined();
    });
  });
});

describe("나. 조직장", () => {
  it("조직장이 없는 팀은 조직장 공석으로 조회된다", async () => {
    const { run, orgs, codes } = await salesCompany();
    await run(async (tx) => {
      await hire(tx, "2025-01-01", { name: "이팀원", orgId: orgs.team1, gradeId: codes.staff });
      const team = findNode(await orgChartAsOf(tx, "2025-06-30"), "영업1팀");
      expect(team?.leaderVacant).toBe(true);
      expect(team?.headcount).toBe(1);
    });
  });

  it("조직장만 있는 팀의 인원은 1명이다", async () => {
    const { run, orgs, codes } = await salesCompany();
    await run(async (tx) => {
      await hire(tx, "2025-01-01", { name: "최팀장", orgId: orgs.team1, dutyId: codes.teamLead });
      const team = findNode(await orgChartAsOf(tx, "2025-06-30"), "영업1팀");
      expect(team?.headcount).toBe(1);
      expect(team?.leaderVacant).toBe(false);
      expect(team?.leaders).toEqual([
        expect.objectContaining({ name: "최팀장", concurrent: false }),
      ]);
    });
  });

  it("겸직으로 팀장을 맡은 사람은 그 팀 인원에 포함되지 않고 겸직으로 표시된다", async () => {
    const { run, orgs, codes } = await salesCompany();
    await run(async (tx) => {
      const person = await hire(tx, "2025-01-01", { name: "정겸임", orgId: orgs.team1 });
      await hire(tx, "2025-01-01", { name: "강팀원", orgId: orgs.team2 });
      await approved(tx, "2025-03-01", (c) =>
        addConcurrent(tx, c, person, { orgId: orgs.team2, dutyId: codes.teamLead }),
      );
      const chart = await orgChartAsOf(tx, "2025-06-30");
      const team2 = findNode(chart, "영업2팀");
      expect(team2?.headcount).toBe(1);
      expect(team2?.members.map((m) => m.name)).toEqual(["강팀원"]);
      expect(team2?.concurrentMembers.map((m) => m.name)).toEqual(["정겸임"]);
      expect(team2?.leaders).toEqual([
        expect.objectContaining({ name: "정겸임", concurrent: true }),
      ]);
      expect(findNode(chart, "영업1팀")?.headcount).toBe(1);
      expect(findNode(chart, "영업본부")?.totalHeadcount).toBe(2);
    });
  });
});
