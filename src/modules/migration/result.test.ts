import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listAuditLogs } from "@/modules/auth";
import {
  addHires,
  confirmChange,
  createChange,
  findEmployeeByEmpNo,
  flattenOrgChart,
  orgChartAsOf,
} from "@/modules/core-hr";
import { employees } from "@/modules/core-hr/schema";
import { createTestDb } from "@/test/db";
import { BASE_DATE, sampleHistoryFile, setupMigratedCompany, TODAY } from "@/test/history-fixture";
import {
  applyHistoryMigration,
  applyMigration,
  historyTemplate,
  migrationResult,
  migrationTemplate,
  type ResultOrg,
  validateHistoryMigration,
} from ".";

// 검증 시나리오: 조직 코드와 이관 결과 확인 (docs/phase0-5b-plan.md, PRD v1.15)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

const setup = () => setupMigratedCompany(testDb.db);
type Company = Awaited<ReturnType<typeof setup>>;
const apply = (c: Company, file: Uint8Array) =>
  c.asHr((tx) => applyHistoryMigration(tx, { file, consent: true }));

const flat = (node: ResultOrg): ResultOrg[] => [node, ...node.children.flatMap(flat)];

describe("과거 조직의 조직 코드 (PRD v1.15)", () => {
  it("과거 조직은 적은 코드로, 비운 코드는 자동 코드로 들어가고 기존 코드 다음 번호를 쓴다", async () => {
    const c = await setup();
    const file = await sampleHistoryFile(c, (d) => {
      d.pastOrgs[1][5] = "PLAN-01"; // 기획실은 관리 코드를 직접 적음
    });
    const result = await apply(c, file);
    expect(result.errors).toEqual([]);
    const codes = await c.run(async (tx) =>
      Object.fromEntries(
        flattenOrgChart(await orgChartAsOf(tx, "2017-06-01")).map((o) => [o.name, o.code]),
      ),
    );
    // 표준 이관에서 ORG0007까지 썼으므로 과거 조직은 ORG0008부터
    expect(codes.기획실).toBe("PLAN-01");
    expect([codes.영업3팀, codes["구 개발팀"]].sort()).toEqual(["ORG0008", "ORG0009"]);
  });

  it("과거 조직 코드가 지금 조직 코드와 겹치면 오류가 난다", async () => {
    const c = await setup();
    const file = await sampleHistoryFile(c, (d) => {
      d.pastOrgs[0][5] = "HR01";
    });
    const result = await c.asHr((tx) => validateHistoryMigration(tx, { file }));
    expect(result.errors.map((e) => [e.sheet, e.row, e.message.split(":")[0]])).toEqual([
      ["과거 조직", 2, "조직 코드 중복"],
    ]);
  });

  it("고른 조직과 옆 칸의 조직 코드가 맞지 않으면 오류가 난다", async () => {
    const c = await setup();
    const file = await sampleHistoryFile(c, undefined, {
      edit: (wb) => {
        const ws = wb.getWorksheet("발령 이력");
        // 첫 행(퇴사자 R001, [과거] 영업본부 > 영업3팀)의 코드 칸을 손으로 덮어씀
        if (ws) ws.getCell(2, 5).value = "ORG0001";
      },
    });
    const result = await c.asHr((tx) => validateHistoryMigration(tx, { file }));
    expect(result.errors.map((e) => [e.sheet, e.row, e.column, e.message.split(":")[0]])).toEqual([
      ["발령 이력", 2, "소속 조직 코드", "코드 불일치"],
    ]);
    expect(result.errors[0].message).toContain("자동 부여");
  });
});

describe("사번 자동 생성 (PRD v1.17)", () => {
  it("입사 등록에서 사번을 비우면 입사연도 + 순번으로 만들고, 과거 이력 퇴사자의 자동 사번은 그 해 다음 번호부터 쓴다", async () => {
    const c = await setup();
    // 입사 등록: 2016년 입사자를 사번 없이 등록하면 20160001
    const [first] = await c.asHr(async (tx) => {
      const org = flattenOrgChart(await orgChartAsOf(tx, TODAY)).find((o) => o.name === "인사팀");
      const change = await createChange(tx, { kind: "hire", effectiveDate: "2026-12-01" });
      const ids = await addHires(tx, change, [
        { name: "자동사번", orgId: org?.id as string, hireDate: "2016-05-01" },
        { name: "자동사번2", orgId: org?.id as string },
      ]);
      await confirmChange(tx, change);
      return ids;
    });
    const hired = await c.run(async (tx) =>
      tx.select().from(employees).where(eq(employees.id, first)),
    );
    expect(hired[0].empNo).toBe("20160001");
    expect(await c.run((tx) => findEmployeeByEmpNo(tx, "20260001"))).not.toBeNull();

    // 과거 이력 템플릿의 사번 기준: 2016년은 1번까지 썼음
    const template = new Uint8Array(await c.asHr((tx) => historyTemplate(tx)));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(template) as unknown as ArrayBuffer);
    const base = wb.getWorksheet("사번 기준") as ExcelJS.Worksheet;
    expect(base.state).toBe("hidden");
    expect((base.getRow(2).values as unknown[]).slice(1)).toEqual([2016, 1]);

    // 퇴사자 사번을 비운다: 2016년 입사자는 20160002부터, 2014년 입사자는 20140001부터
    const generated = new Map<string, string>();
    const file = await sampleHistoryFile(c, (d) => {
      let y16 = 1;
      let y14 = 0;
      for (const r of d.retirees) {
        const year = String(r[2]).slice(0, 4);
        generated.set(
          String(r[0]),
          year === "2016"
            ? `2016${String(++y16).padStart(4, "0")}`
            : `2014${String(++y14).padStart(4, "0")}`,
        );
        r[0] = null;
      }
      for (const r of d.appointments) {
        const no = generated.get(String(r[0]));
        if (no) r[0] = no;
      }
    });
    const result = await apply(c, file);
    expect(result.errors).toEqual([]);
    expect(generated.get("R001")).toBe("20160002");
    const r1 = await c.run((tx) => findEmployeeByEmpNo(tx, "20160002"));
    expect(r1?.name).toBe("한퇴사1");
    expect(await c.run((tx) => findEmployeeByEmpNo(tx, "20140001"))).not.toBeNull();
  });
});

describe("이관 결과 확인 화면 (PRD v1.15)", () => {
  it("날짜별 조직도에 조직 코드·인원·휴직·겸직 수가 나오고 사원 이름은 나오지 않는다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    const view = await c.asHr((tx) => migrationResult(tx, "2017-06-01"));
    expect(view).toMatchObject({ date: "2017-06-01", baseDate: BASE_DATE, dataFrom: "2010-01-01" });
    const orgs = flat(view.root as ResultOrg);
    const sales3 = orgs.find((o) => o.name === "영업3팀");
    // 과거 조직 3개는 표준 이관이 쓴 ORG0007 다음 번호(ORG0008~ORG0010)를 받는다
    expect(sales3).toMatchObject({
      code: expect.stringMatching(/^ORG00(08|09|10)$/),
      headcount: 5,
    });
    expect(orgs.find((o) => o.name === "기획실")?.concurrentCount).toBe(1);
    // 조직별 인원 합 = 그날 재직 인원
    expect(orgs.reduce((n, o) => n + o.headcount, 0)).toBe(view.totals?.employees);
    expect(JSON.stringify(view)).not.toContain("퇴사1");
    // 지금은 없는 조직에는 "현재 없음" 표시(v1.16)
    expect(
      orgs
        .filter((o) => o.gone)
        .map((o) => o.name)
        .sort(),
    ).toEqual(["구 개발팀", "기획실", "영업3팀"].sort());
  });

  it("데이터 시작일 전은 이관 전 데이터 없음이고, 날짜를 안 고르면 이관 기준일로 보여준다", async () => {
    const c = await setup();
    const before = await c.asAdmin((tx) => migrationResult(tx, "2009-12-31"));
    expect(before).toMatchObject({ root: null, totals: null, dataFrom: BASE_DATE });
    const base = await c.asAdmin((tx) => migrationResult(tx));
    expect(base.date).toBe(BASE_DATE);
    expect(base.totals).toEqual({ employees: 50, onLeave: 1, orgs: 8 });
  });

  it("시스템 관리자와 전사 HR만 볼 수 있고, 조회는 감사 로그에 남는다", async () => {
    const c = await setup();
    await c.asAdmin((tx) => migrationResult(tx, BASE_DATE));
    await c.asHr((tx) => migrationResult(tx, BASE_DATE));
    for (const user of ["hrSales", "exec", "member"] as const) {
      await expect(
        c.as(user, (tx) => migrationResult(tx)),
        user,
      ).rejects.toThrow("전사 범위 HR 담당자만 할 수 있습니다.");
    }
    const logs = await c.asAdmin((tx) => listAuditLogs(tx, { action: "migration.result.view" }));
    expect(logs.map((l) => l.actorUserId).sort()).toEqual([c.users.admin, c.users.hrAll].sort());
  });

  it("이관을 마친 회사도 템플릿은 내려받을 수 있고 업로드는 거부된다", async () => {
    const c = await setup();
    const template = await c.asAdmin((tx) => migrationTemplate(tx));
    expect(template.byteLength).toBeGreaterThan(1000);
    const again = await c.asAdmin((tx) =>
      applyMigration(tx, { file: new Uint8Array(template), baseDate: BASE_DATE }),
    );
    expect(again.errors[0].message).toMatch(/^이관 불가/);
  });
});
