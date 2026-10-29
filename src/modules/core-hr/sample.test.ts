import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findNode } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { createSampleCompany, flattenOrgChart, orgChartAsOf, withTenant } from ".";
import { SAMPLE_START } from "./sample";

// 검증 시나리오 자 (docs/phase0-2-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

describe("자. 샘플 데이터", () => {
  it("샘플 회사(약 50명)를 만들 수 있다", async () => {
    const company = await createSampleCompany(testDb.db, { employees: 50 });
    const chart = await withTenant(testDb.db, company.tenantId, (tx) =>
      orgChartAsOf(tx, SAMPLE_START),
    );
    expect(chart.totalHeadcount).toBe(50);
    expect(flattenOrgChart(chart)).toHaveLength(11);
    expect(findNode(chart, "디자인팀")?.parentId).toBe(chart.id);
    expect(findNode(chart, "영업본부")?.leaders).toHaveLength(1);
    expect(findNode(chart, "인사팀")?.leaderVacant).toBe(false);
  });

  it("1,000명 옵션으로 특정 날짜 조직도 조회 시간을 측정한다(PRD 9장 목표 2초, 참고 측정)", async () => {
    const created = performance.now();
    const company = await createSampleCompany(testDb.db, { employees: 1000 });
    const createMs = performance.now() - created;

    const started = performance.now();
    const chart = await withTenant(testDb.db, company.tenantId, (tx) =>
      orgChartAsOf(tx, SAMPLE_START),
    );
    const queryMs = performance.now() - started;

    console.info(
      `[측정] 1,000명 샘플 생성 ${Math.round(createMs)}ms, 조직도 조회 ${Math.round(queryMs)}ms`,
    );
    expect(chart.totalHeadcount).toBe(1000);
    expect(queryMs).toBeLessThan(2000);
  }, 300_000);
});
