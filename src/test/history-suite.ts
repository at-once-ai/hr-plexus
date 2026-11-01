import { afterAll, beforeAll, expect } from "vitest";
import {
  dataStartDate,
  employeeAsOf,
  findEmployeeByEmpNo,
  flattenOrgChart,
  historyInfo,
  listCodes,
  orgChartAsOf,
} from "@/modules/core-hr";
import {
  applyHistoryMigration,
  HISTORY_SHEET,
  type Issue,
  validateHistoryMigration,
} from "@/modules/migration";
import { createTestDb } from "./db";
import {
  BASE_DATE,
  type HistoryData,
  sampleHistoryFile,
  setupMigratedCompany,
} from "./history-fixture";

// 과거 이력 이관 시험(docs/phase0-5b-plan.md)의 공통 준비.
// 시험이 오래 걸려 파일 여러 개(history-a~d.test.ts)로 나눴다. 파일마다 따로 DB를 띄워 동시에 돈다.

export const S = HISTORY_SHEET;
// 최상위 조직 이름은 고객사 이름(setupEmptyCompany)
export const ROOT = "이관회사";
export const at = (errors: Issue[], sheet: string, row: number) =>
  errors.filter((e) => e.sheet === sheet && e.row === row);
export const prefixes = (issues: Issue[]) => issues.map((e) => e.message.split(":")[0]);
// 행 배열에서 조건에 맞는 행의 엑셀 행 번호
export const rowOf = (rows: unknown[][], match: (r: unknown[]) => boolean) =>
  rows.findIndex(match) + 2;

export type Company = Awaited<ReturnType<typeof setupMigratedCompany>>;

// 시험 파일 맨 위에서 부른다: 파일 전용 DB를 준비하고 도우미를 돌려준다.
export function historySuite() {
  let testDb: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.client.close());

  const db = () => testDb.db;
  const setup = () => setupMigratedCompany(testDb.db);
  const validate = (c: Company, file: Uint8Array) =>
    c.asHr((tx) => validateHistoryMigration(tx, { file }));
  const apply = (c: Company, file: Uint8Array) =>
    c.asHr((tx) => applyHistoryMigration(tx, { file, consent: true }));
  const fileWith = (c: Company, change: (d: HistoryData, no: Map<string, string>) => void) =>
    sampleHistoryFile(c, change);

  // 그 날 조직도: 조직 이름 → [상위 조직 이름, 주 소속 인원, 구성원 이름]
  const chart = (c: Company, date: string) =>
    c.run(async (tx) => {
      const orgs = flattenOrgChart(await orgChartAsOf(tx, date));
      const names = new Map(orgs.map((o) => [o.id, o.name]));
      return Object.fromEntries(
        orgs.map((o) => [
          o.name,
          [o.parentId ? names.get(o.parentId) : null, o.headcount, o.members.map((m) => m.name)],
        ]),
      );
    });
  const employee = (c: Company, empNo: string, date: string) =>
    c.run(async (tx) => {
      const e = await findEmployeeByEmpNo(tx, empNo);
      return e ? employeeAsOf(tx, e.id, date) : null;
    });
  // 과거 이력이 반영됐는지(건, 퇴사자, 과거 코드)
  const expectNoHistory = async (c: Company) => {
    const state = await c.run(async (tx) => ({
      history: await historyInfo(tx),
      retiree: await findEmployeeByEmpNo(tx, "R002"),
      pastCode: (await listCodes(tx)).some((x) => x.name === "주임"),
      start: await dataStartDate(tx),
    }));
    expect(state).toEqual({ history: null, retiree: null, pastCode: false, start: BASE_DATE });
  };

  return { db, setup, validate, apply, fileWith, chart, employee, expectNoHistory };
}
