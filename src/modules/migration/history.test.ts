import { readdirSync, readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listAuditLogs, withContext } from "@/modules/auth";
import { users } from "@/modules/auth/schema";
import {
  addHire,
  confirmChange,
  correctEmpFact,
  createChange,
  dataStartDate,
  employeeAsOf,
  employeeHistory,
  employeesAsOf,
  findEmployeeByEmpNo,
  flattenOrgChart,
  historyInfo,
  listCodes,
  listCorrections,
  orgChartAsOf,
} from "@/modules/core-hr";
import { changes } from "@/modules/core-hr/schema";
import { listEvents } from "@/modules/events";
import { setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  BASE_DATE,
  currentOrgNumbers,
  type HistoryData,
  historyData,
  makeHistoryFile,
  sampleHistoryFile,
  setupMigratedCompany,
  TODAY,
} from "@/test/history-fixture";
import {
  applyHistoryMigration,
  CONSENT_VERSION,
  errorFile,
  HISTORY_SHEET,
  historyStatus,
  historyTemplate,
  type Issue,
  revertHistoryMigration,
  validateHistoryMigration,
} from ".";

// 검증 시나리오 (docs/phase0-5b-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

const setup = () => setupMigratedCompany(testDb.db);
type Company = Awaited<ReturnType<typeof setup>>;

const validate = (c: Company, file: Uint8Array) =>
  c.asHr((tx) => validateHistoryMigration(tx, { file }));
const apply = (c: Company, file: Uint8Array) =>
  c.asHr((tx) => applyHistoryMigration(tx, { file, consent: true }));
const fileWith = (c: Company, change: (d: HistoryData, no: Map<string, string>) => void) =>
  sampleHistoryFile(c, change);

const S = HISTORY_SHEET;
// 최상위 조직 이름은 고객사 이름(setupEmptyCompany)
const ROOT = "이관회사";
const at = (errors: Issue[], sheet: string, row: number) =>
  errors.filter((e) => e.sheet === sheet && e.row === row);
const prefixes = (issues: Issue[]) => issues.map((e) => e.message.split(":")[0]);
// 행 배열에서 조건에 맞는 행의 엑셀 행 번호
const rowOf = (rows: unknown[][], match: (r: unknown[]) => boolean) => rows.findIndex(match) + 2;

// 그 날 조직도: 조직 이름 → [상위 조직 이름, 주 소속 인원, 구성원 이름]
async function chart(c: Company, date: string) {
  return c.run(async (tx) => {
    const orgs = flattenOrgChart(await orgChartAsOf(tx, date));
    const names = new Map(orgs.map((o) => [o.id, o.name]));
    return Object.fromEntries(
      orgs.map((o) => [
        o.name,
        [o.parentId ? names.get(o.parentId) : null, o.headcount, o.members.map((m) => m.name)],
      ]),
    );
  });
}
const employee = (c: Company, empNo: string, date: string) =>
  c.run(async (tx) => {
    const e = await findEmployeeByEmpNo(tx, empNo);
    return e ? employeeAsOf(tx, e.id, date) : null;
  });
// 과거 이력이 반영됐는지(건, 퇴사자, 과거 코드)
async function expectNoHistory(c: Company) {
  const state = await c.run(async (tx) => ({
    history: await historyInfo(tx),
    retiree: await findEmployeeByEmpNo(tx, "R002"),
    pastCode: (await listCodes(tx)).some((x) => x.name === "주임"),
    start: await dataStartDate(tx),
  }));
  expect(state).toEqual({ history: null, retiree: null, pastCode: false, start: BASE_DATE });
}

describe("가. 템플릿", () => {
  it("과거 이력 템플릿에는 안내·코드표·현재 조직·과거 조직·조직 이력·퇴사자·발령 이력·겸직 이력 시트가 있고, 현재 조직 시트에 기준일의 조직이 고르는 이름과 경로로 채워져 있다", async () => {
    const c = await setup();
    const file = await c.asHr((tx) => historyTemplate(tx));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name).sort()).toEqual(
      [
        "안내",
        "코드표",
        "현재 조직",
        "과거 조직",
        "조직 목록",
        "조직 이력",
        "퇴사자",
        "발령 이력",
        "겸직 이력",
        "사번 기준",
      ].sort(),
    );
    const ws = wb.getWorksheet(S.currentOrgs) as ExcelJS.Worksheet;
    const rows = [2, 3, 4, 5, 6, 7, 8, 9].map((r) => [
      ws.getCell(r, 1).value,
      ws.getCell(r, 2).value,
    ]);
    expect(rows).toEqual([
      ["ORG0006", "개발실"],
      ["ORG0001", "경영지원본부"],
      ["HR01", "경영지원본부 > 인사팀"],
      ["ORG0002", "경영지원본부 > 재무팀"],
      ["ORG0007", "신사업TFT"],
      ["ORG0003", "영업본부"],
      ["ORG0004", "영업본부 > 영업1팀"],
      ["ORG0005", "영업본부 > 영업2팀"],
    ]);
    // 시스템 ID 열은 숨기고 시트는 보호한다
    expect(ws.getColumn(3).hidden).toBe(true);
    expect(String(ws.getCell(2, 3).value)).toMatch(/^[0-9a-f-]{36}$/);
    // 코드표에는 지금 코드가 채워져 있다
    const codes = wb.getWorksheet(S.codes) as ExcelJS.Worksheet;
    expect(codes.getCell(3, 1).value).toBe("DIV");
    // 발령 이력의 구분 열은 드롭다운
    const app = wb.getWorksheet(S.appointments) as ExcelJS.Worksheet;
    expect(app.getCell(2, 3).dataValidation?.formulae?.[0]).toBe('"입사,발령,휴직,복직,퇴사"');
    // 조직 칸은 숨긴 "조직 목록"(현재 조직 + [과거] 조직)을 가리키는 드롭다운, 날짜 칸은 날짜 서식
    expect(wb.getWorksheet("조직 목록")?.state).toBe("hidden");
    expect(app.getCell(2, 4).dataValidation?.formulae?.[0]).toBe(
      `OFFSET('조직 목록'!$A$2,0,0,MAX(1,COUNTIF('조직 목록'!$A$2:$A$1009,"?*")),1)`,
    );
    expect(app.getColumn(2).numFmt).toBe("yyyy-mm-dd");
    const past = wb.getWorksheet("과거 조직") as ExcelJS.Worksheet;
    expect(past.getColumn(3).numFmt).toBe("yyyy-mm-dd");
    expect([8, 9, 10].map((c) => past.getColumn(c).hidden)).toEqual([true, true, true]);
    // 고른 조직 옆에 조직 코드와 현재/과거가 VLOOKUP으로 나타난다
    const lookup = (ref: string, n: number) =>
      `IF(${ref}="","",IFERROR(VLOOKUP(${ref},'조직 목록'!$A$2:$C$1009,${n},FALSE),"목록에 없음"))`;
    expect(
      (app.getRow(1).values as string[]).slice(4, 7).map((v) => String(v ?? "").split("\n")[0]),
    ).toEqual(["소속 조직", "소속 조직 코드", "현재/과거"]);
    expect((app.getCell(2, 5).value as { formula: string }).formula).toBe(lookup("D2", 2));
    expect((app.getCell(2, 6).value as { formula: string }).formula).toBe(lookup("D2", 3));
    const list = wb.getWorksheet("조직 목록") as ExcelJS.Worksheet;
    expect((list.getRow(2).values as string[]).slice(1)).toEqual(["개발실", "ORG0006", "현재"]);
  });

  it("템플릿을 그대로 채운 샘플 파일(과거 조직 3개, 퇴사자 10명, 재직자 50명의 5년 이력)은 오류 없이 통과한다", async () => {
    const c = await setup();
    const result = await validate(c, await sampleHistoryFile(c));
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result).toMatchObject({
      ok: true,
      summary: {
        newCodes: 1,
        pastOrgs: 3,
        retirees: 10,
        employeesWithHistory: 50,
        employeesWithoutHistory: 0,
        concurrents: 2,
      },
    });
    // 검증만 하면 아무것도 반영되지 않는다
    await expectNoHistory(c);
  });

  it('현재 조직의 숨긴 ID를 다른 고객사 조직 ID나 없는 값으로 바꾸면 "조직 없음" 오류가 난다', async () => {
    const c = await setup();
    const other = await setup();
    const otherOrg = await other.run(
      async (tx) => flattenOrgChart(await orgChartAsOf(tx, BASE_DATE))[1].id,
    );
    const file = await sampleHistoryFile(c, undefined, {
      edit: (wb) => {
        const ws = wb.getWorksheet(S.currentOrgs) as ExcelJS.Worksheet;
        ws.getCell(2, 3).value = otherOrg;
        ws.getCell(3, 3).value = "없는 값";
      },
    });
    const result = await validate(c, file);
    expect(result.ok).toBe(false);
    for (const row of [2, 3]) {
      expect(prefixes(at(result.errors, S.currentOrgs, row))).toEqual(["코드 없음"]);
    }
    await expectNoHistory(c);
  });
});

describe("가-2. 이름으로 고르기 (PRD v1.14)", () => {
  it('과거 조직끼리 이름이 겹치면 "[과거] 이름 (연도~연도)"로 고르고, 현재 조직과 이름이 같아도 [과거]로 구분된다', async () => {
    const c = await setup();
    const file = await fileWith(c, (d, no) => {
      // 다른 기간의 영업3팀과, 지금 인사팀과 이름이 같은 과거 인사팀
      d.pastOrgs.push(["영업3팀", "2010-01-01", "2013-01-01", no.get("영업본부") as string, "팀"]);
      d.pastOrgs.push([
        "인사팀",
        "2011-01-01",
        "2012-01-01",
        no.get("경영지원본부") as string,
        "팀",
      ]);
      const rename = (v: unknown) =>
        v === "[과거] 영업본부 > 영업3팀" ? "[과거] 영업본부 > 영업3팀 (2016~2020)" : v;
      for (const rows of [d.appointments, d.concurrents, d.pastOrgs, d.orgHistory]) {
        for (const r of rows)
          r.forEach((v, i) => {
            r[i] = rename(v) as never;
          });
      }
      d.retirees.push(["R900", "과거인사", "2011-03-01"]);
      d.appointments.push([
        "R900",
        "2011-03-01",
        "입사",
        "[과거] 경영지원본부 > 인사팀",
        "사원",
        null,
        null,
        "인사",
        "정규직",
      ]);
      d.appointments.push(["R900", "2011-12-31", "퇴사"]);
    });
    const result = await apply(c, file);
    expect(result.errors).toEqual([]);
    expect((await employee(c, "R001", "2017-01-01"))?.org?.name).toBe("영업3팀");
    expect((await employee(c, "R900", "2011-06-01"))?.org?.name).toBe("인사팀");
    // 2011-06-01 조직도에는 과거 인사팀과 지금 인사팀이 함께 있다
    const orgs = await c.run(async (tx) => flattenOrgChart(await orgChartAsOf(tx, "2011-06-01")));
    expect(orgs.filter((o) => o.name === "인사팀")).toHaveLength(2);
  });

  it("조직 목록에 없는 이름(옛 이름으로 고르거나 오타)은 고르는 방법과 함께 오류가 난다", async () => {
    const c = await setup();
    let row = 0;
    const file = await fileWith(c, (d) => {
      row = d.appointments.push(["E0002", "2017-01-01", "발령", "국내영업팀"]) + 1;
    });
    const result = await validate(c, file);
    expect(at(result.errors, S.appointments, row)[0].message).toBe(
      '코드 없음: 조직 목록에 없는 조직입니다("국내영업팀"). 드롭다운에서 고르세요. 현재 조직은 기준일 경로로, 없어진 조직은 [과거]가 붙은 경로로 나옵니다.',
    );
  });
});

describe("가-4. 사원 고르기 (PRD v1.18)", () => {
  it('발령 이력에서 퇴사자를 "사번 이름"으로 고르면 이름을 확인하고, 다르면 사번 불일치 오류가 난다', async () => {
    const c = await setup();
    let ok = 0;
    let wrong = 0;
    const file = await fileWith(c, (d) => {
      ok = rowOf(d.appointments, (r) => r[0] === "R001" && r[2] === "입사");
      d.appointments[ok - 2][0] = "R001 한퇴사1";
      wrong = rowOf(d.appointments, (r) => r[0] === "R002" && r[2] === "입사");
      d.appointments[wrong - 2][0] = "R002 한퇴사1";
      // 재직자도 "사번 이름"으로 적으면 확인한다
      const e1 = rowOf(d.appointments, (r) => r[0] === "E0001" && r[2] === "입사");
      d.appointments[e1 - 2][0] = "E0001 아무개";
    });
    const result = await validate(c, file);
    expect(
      result.errors.filter((e) => e.message.startsWith("사번 불일치")).map((e) => e.row).length,
    ).toBe(2);
    expect(at(result.errors, S.appointments, ok)).toEqual([]);
    expect(prefixes(at(result.errors, S.appointments, wrong))).toEqual(["사번 불일치"]);
  });
});

describe("나. 기본 검증 (표준 이관과 같은 규칙, 오류가 있으면 아무것도 반영되지 않는다)", () => {
  it("필수값이 빠진 행, 사번 중복, 없는 코드·조직은 시트·행 번호·열과 함께 오류가 난다", async () => {
    const c = await setup();
    let dupRow = 0;
    let unknownRow = 0;
    const file = await fileWith(c, (d) => {
      d.retirees[0][1] = null;
      d.retirees[1][0] = "R001";
      // 과거 조직의 신설은 과거 조직 시트에만 적는다
      d.orgHistory.push([
        "2017-01-01",
        "[과거] 영업본부 > 영업3팀",
        "신설",
        "중복 신설",
        null,
        null,
      ]);
      unknownRow = d.appointments.push(["E0002", "2017-01-01", "발령", "X9", "이사"]) + 1;
      dupRow = d.orgHistory.length + 1;
    });
    const result = await validate(c, file);
    expect(result.ok).toBe(false);
    expect(at(result.errors, S.retirees, 2).map((e) => [e.column, prefixes([e])[0]])).toEqual([
      ["사번", "사번 중복"],
      ["이름", "필수값 없음"],
    ]);
    expect(prefixes(at(result.errors, S.retirees, 3))).toEqual(["사번 중복"]);
    expect(prefixes(at(result.errors, S.orgHistory, dupRow))).toContain("구조");
    expect(
      at(result.errors, S.appointments, unknownRow).map((e) => [e.column, prefixes([e])[0]]),
    ).toEqual([
      ["소속 조직", "코드 없음"],
      ["직급", "코드 없음"],
    ]);
    await expectNoHistory(c);
  });

  it("날짜는 표준 이관과 같은 형식을 받고, 1950-01-01 이전이나 기준일 당일 이후 날짜는 오류가 난다", async () => {
    const c = await setup();
    let rows: number[] = [];
    const file = await fileWith(c, (d) => {
      const n = d.appointments.length;
      d.appointments.push(["E0002", "1949-12-31", "발령", null, "과장"]);
      d.appointments.push(["E0003", BASE_DATE, "발령", null, "과장"]);
      d.appointments.push(["E0004", "2020.13.01", "발령", null, "과장"]);
      d.appointments.push(["E0005", "2020/06/01", "발령", null, "과장"]);
      d.appointments.push(["E0006", new Date(Date.UTC(2021, 5, 2)), "발령", null, "과장"]);
      rows = [n + 2, n + 3, n + 4, n + 5, n + 6];
    });
    const result = await validate(c, file);
    expect(rows.map((r) => prefixes(at(result.errors, S.appointments, r)))).toEqual([
      ["날짜"],
      ["날짜"],
      ["날짜 형식"],
      [],
      [],
    ]);
  });

  it("오류가 여러 개면 모두 한 번에 보여주고, 오류 표시 파일에 행마다 사유가 붙는다", async () => {
    const c = await setup();
    const file = await fileWith(c, (d) => {
      d.retirees[0][2] = "작년";
      d.appointments[0][4] = "이사";
      d.orgHistory[0][2] = "합병";
    });
    const result = await validate(c, file);
    expect(new Set(result.errors.map((e) => e.sheet))).toEqual(
      new Set([S.retirees, S.appointments, S.orgHistory]),
    );
    const marked = await errorFile(file, result.errors);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(marked as unknown as ArrayBuffer);
    const ws = wb.getWorksheet(S.appointments) as ExcelJS.Worksheet;
    const header = (ws.getRow(1).values as string[])
      .slice(1)
      .map((v) => String(v ?? "").split("\n")[0]);
    const col = header.indexOf("오류") + 1;
    expect(col).toBeGreaterThan(0);
    expect(String(ws.getCell(2, col).value)).toContain("코드 없음");
    expect(wb.getWorksheet("오류 목록")).toBeDefined();
  });
});

describe("다. 시점 규칙", () => {
  it("입사 전 날짜의 발령, 퇴사 후 날짜의 발령은 오류가 난다", async () => {
    const c = await setup();
    let before = 0;
    let after = 0;
    const file = await fileWith(c, (d) => {
      before = d.appointments.push(["R001", "2016-01-01", "발령", null, "사원"]) + 1;
      after = d.appointments.push(["R002", "2020-03-01", "발령", null, "사원"]) + 1;
    });
    const result = await validate(c, file);
    expect(at(result.errors, S.appointments, before)[0].message).toMatch(/입사 행이 가장 먼저/);
    expect(at(result.errors, S.appointments, after)[0].message).toBe(
      "구조: 퇴사 후에는 발령할 수 없습니다.",
    );
  });

  it("폐지된 조직으로의 발령, 사용 종료된 코드를 쓴 발령은 오류가 난다", async () => {
    const c = await setup();
    let closed = 0;
    let ended = 0;
    const file = await fileWith(c, (d) => {
      closed =
        d.appointments.push(["E0002", "2020-06-01", "발령", "[과거] 영업본부 > 영업3팀"]) + 1;
      ended = d.appointments.push(["E0003", "2020-06-01", "발령", null, "주임"]) + 1;
    });
    const result = await validate(c, file);
    expect(at(result.errors, S.appointments, closed)[0].message).toBe(
      '구조: "영업3팀"은(는) 2020-06-01에 없는 조직입니다(신설 전이거나 폐지됨).',
    );
    expect(at(result.errors, S.appointments, ended)[0].message).toBe(
      '날짜: "주임"은(는) 2020-06-01에 쓰지 않던 직급입니다.',
    );
  });

  it("같은 사원·같은 날·같은 항목이 두 행이면 오류가 난다", async () => {
    const c = await setup();
    let rows: number[] = [];
    const file = await fileWith(c, (d) => {
      const first = rowOf(d.appointments, (r) => r[0] === "E0005" && r[2] === "입사");
      const second =
        d.appointments.push(["E0005", d.appointments[first - 2][1], "발령", null, "과장"]) + 1;
      rows = [first, second];
    });
    const result = await validate(c, file);
    for (const row of rows) {
      expect(prefixes(at(result.errors, S.appointments, row))).toContain("행 중복");
    }
  });

  it("조직을 폐지하는 날에 주 소속 인원이나 하위 조직이 남아 있으면 오류가 나고 남은 목록을 보여준다", async () => {
    const c = await setup();
    let members = 0;
    let children = 0;
    const file = await fileWith(c, (d) => {
      // 퇴사자 R001이 영업3팀 폐지(2020-01-01) 뒤에 퇴사, 구 개발팀이 기획실 폐지(2019-01-01) 뒤에 폐지
      d.appointments[rowOf(d.appointments, (r) => r[0] === "R001" && r[2] === "퇴사") - 2][1] =
        "2020-03-01";
      d.pastOrgs[rowOf(d.pastOrgs, (r) => r[0] === "구 개발팀") - 2][2] = "2019-06-01";
      members = rowOf(d.pastOrgs, (r) => r[0] === "영업3팀");
      children = rowOf(d.pastOrgs, (r) => r[0] === "기획실");
    });
    const result = await validate(c, file);
    expect(at(result.errors, S.pastOrgs, members)[0].message).toBe(
      "구조: 폐지하는 날(2020-01-01) 주 소속 인원 1명이 남아 있습니다(R001). 재배치 발령을 먼저 넣으세요.",
    );
    expect(at(result.errors, S.pastOrgs, children)[0].message).toBe(
      '구조: 폐지하는 날(2019-01-01) 하위 조직("구 개발팀")이 남아 있습니다. 하위 조직을 먼저 옮기거나 폐지하세요.',
    );
  });

  it("소속만 바꾼 발령 행은 그때까지의 직책을 해제한다", async () => {
    const c = await setup();
    const result = await apply(c, await sampleHistoryFile(c));
    expect(result.errors).toEqual([]);
    const view = async (date: string) => {
      const e = await employee(c, "E0001", date);
      return [e?.org?.name, e?.duty?.name ?? null, e?.grade?.name];
    };
    expect(await view("2018-06-01")).toEqual(["인사팀", "팀장", "대리"]);
    expect(await view("2019-06-01")).toEqual(["재무팀", null, "대리"]);
    expect(await view("2021-06-01")).toEqual(["인사팀", "팀장", "과장"]);
  });

  it("입사 행에 소속이나 고용형태가 없으면 오류가 난다", async () => {
    const c = await setup();
    let row = 0;
    const file = await fileWith(c, (d) => {
      row = rowOf(d.appointments, (r) => r[0] === "E0010" && r[2] === "입사");
      d.appointments[row - 2][3] = null;
      d.appointments[row - 2][8] = null;
    });
    const result = await validate(c, file);
    expect(at(result.errors, S.appointments, row).map((e) => [e.column, prefixes([e])[0]])).toEqual(
      [
        ["소속 조직", "필수값 없음"],
        ["고용형태", "필수값 없음"],
      ],
    );
  });
});

describe("라. 기준일 상태와의 관계", () => {
  it("재직자의 과거 입사 행 날짜가 사원 입사일과 다르면 오류가 난다", async () => {
    const c = await setup();
    let row = 0;
    const file = await fileWith(c, (d) => {
      row = rowOf(d.appointments, (r) => r[0] === "E0010" && r[2] === "입사");
      d.appointments[row - 2][1] = "2016-01-01";
    });
    const result = await validate(c, file);
    expect(at(result.errors, S.appointments, row)[0].message).toMatch(
      /^날짜: 입사 행의 효력일이 입사일\(\d{4}-\d{2}-\d{2}\)과 다릅니다\.$/,
    );
  });

  it("이력의 마지막 상태(소속·직급 등)가 기준일 상태와 다르면 경고만 하고 반영할 수 있다", async () => {
    const c = await setup();
    const file = await fileWith(c, (d) => {
      d.appointments[rowOf(d.appointments, (r) => r[0] === "E0010" && r[2] === "입사") - 2][4] =
        "사원";
    });
    const result = await apply(c, file);
    expect(result.ok).toBe(true);
    expect(result.warnings.map((w) => w.message)).toEqual([
      expect.stringMatching(
        /^기준일 비교: E0010 .+의 기준일 전날 상태가 기준일 상태와 다릅니다\(직급\)/,
      ),
    ]);
    expect((await employee(c, "E0010", BASE_DATE))?.grade?.name).toBe("대리");
    expect((await employee(c, "E0010", "2026-09-30"))?.grade?.name).toBe("사원");
  });

  it("반영해도 기준일과 그 이후의 조직도·인원·사원 상태는 바뀌지 않는다", async () => {
    const c = await setup();
    const snapshot = async () => {
      const out: unknown[] = [];
      for (const date of [BASE_DATE, TODAY, "2027-03-01"]) {
        out.push(await chart(c, date), await c.run((tx) => employeesAsOf(tx, date)));
      }
      return out;
    };
    const before = await snapshot();
    expect((await apply(c, await sampleHistoryFile(c))).ok).toBe(true);
    expect(await snapshot()).toEqual(before);
  });

  it("기준일에도 이어지는 휴직은 과거 파일에 복직 없이 적어도 기준일 이후 복직 예정일 처리가 그대로다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    const status = async (date: string) => (await employee(c, "E0050", date))?.status;
    expect(await status("2026-08-31")).toBe("active");
    expect(await status("2026-09-15")).toBe("leave");
    expect(await status(BASE_DATE)).toBe("leave");
    expect(await status("2026-12-31")).toBe("leave");
    expect(await status("2027-01-01")).toBe("active");
  });

  it("과거 이력이 없는 재직자가 있으면 인원 수가 경고로 나온다", async () => {
    const c = await setup();
    const file = await fileWith(c, (d) => {
      d.appointments = d.appointments.filter(
        (r) => !(String(r[0]).startsWith("E") && String(r[0]) >= "E0040"),
      );
    });
    const result = await validate(c, file);
    expect(result.ok).toBe(true);
    expect(result.warnings.map((w) => w.message)).toEqual([
      "과거 이력 없음: 기준일 재직자 11명은 발령 이력이 없어 기준일 전 날짜 조회에 나오지 않습니다.",
    ]);
    expect(result.summary).toMatchObject({ employeesWithHistory: 39, employeesWithoutHistory: 11 });
  });
});

describe("마. 퇴사자·재입사·코드", () => {
  it("퇴사자는 오늘 기준 조직도·인원에 나오지 않고, 재직하던 과거 날짜의 조직도·인원에는 나온다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    const past = await chart(c, "2017-06-01");
    expect(past.영업3팀).toEqual([
      "영업본부",
      5,
      expect.arrayContaining(["한퇴사1", "오퇴사2", "서퇴사3", "신퇴사4", "권퇴사5"]),
    ]);
    expect(past["구 개발팀"][1]).toBe(5);
    const now = await chart(c, TODAY);
    expect(now.영업3팀).toBeUndefined();
    const names = JSON.stringify(now);
    expect(names).not.toContain("퇴사");
    const people = await c.run((tx) => employeesAsOf(tx, TODAY));
    expect(people.some((p) => p.empNo.startsWith("R"))).toBe(false);
    // 퇴사 전날까지는 재직, 퇴사일부터는 퇴사
    expect((await employee(c, "R001", "2019-12-30"))?.status).toBe("active");
    expect((await employee(c, "R001", "2019-12-31"))?.status).toBe("terminated");
  });

  it("퇴사자는 로그인 계정이 만들어지지 않는다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    const accounts = await c.run(async (tx) => {
      const r = await findEmployeeByEmpNo(tx, "R001");
      return (await tx.select().from(users)).filter((u) => u.employeeId === r?.id);
    });
    expect(accounts).toEqual([]);
  });

  it("퇴사자 사번이 재직자 사번과 겹치면 오류가 난다", async () => {
    const c = await setup();
    const file = await fileWith(c, (d) => {
      d.retirees[0][0] = "E0003";
    });
    const result = await validate(c, file);
    expect(at(result.errors, S.retirees, 2)[0].message).toMatch(
      /^사번 중복: "E0003"는 재직자 사번입니다/,
    );
  });

  it("과거 코드는 사용 종료일까지만 쓸 수 있고, 그 뒤 날짜 발령에 쓰면 오류가 난다", async () => {
    const c = await setup();
    let row = 0;
    const bad = await fileWith(c, (d) => {
      row = d.appointments.push(["E0004", "2020-01-01", "발령", null, "주임"]) + 1;
    });
    expect(prefixes(at((await validate(c, bad)).errors, S.appointments, row))).toEqual(["날짜"]);
    await apply(c, await sampleHistoryFile(c));
    expect((await employee(c, "R001", "2017-01-01"))?.grade?.name).toBe("주임");
    const code = await c.run(async (tx) => (await listCodes(tx)).find((x) => x.name === "주임"));
    expect(code).toMatchObject({ validFrom: "1900-01-01", validTo: "2019-12-31" });
  });

  it("과거 코드 이름이 현재 코드 이름과 겹치면 오류가 난다", async () => {
    const c = await setup();
    const file = await fileWith(c, (d) => {
      d.codes.push(["직급", "G9", "대리", null, null, "2015-12-31"]);
    });
    const result = await validate(c, file);
    // 템플릿에 채워진 지금 코드 "대리"와 파일 안에서도 겹치지만, 이미 등록된 코드와 겹친다는 사유가 있어야 한다
    const issue = result.errors.find((e) => e.sheet === S.codes && e.message.includes("이미 코드"));
    expect(issue?.message).toMatch(/^코드 이름 중복: "대리"은 이미 코드 "G2"로 등록돼 있습니다/);
  });
});

describe("바. 반영과 조회", () => {
  it("반영하면 과거 날짜(예: 2017-06-01) 조직도의 상하 관계·조직 이름·인원이 파일과 같다", async () => {
    const c = await setup();
    const result = await apply(c, await sampleHistoryFile(c));
    expect(result.ok).toBe(true);
    const past = await chart(c, "2017-06-01");
    expect(Object.keys(past).sort()).toEqual(
      [
        ROOT,
        "경영지원본부",
        "인사팀",
        "재무팀",
        "영업본부",
        "국내영업팀",
        "영업2팀",
        "영업3팀",
        "개발실",
        "기획실",
        "구 개발팀",
      ].sort(),
    );
    expect(past.기획실[0]).toBe(ROOT);
    expect(past["구 개발팀"][0]).toBe("기획실");
    expect(past.국내영업팀[0]).toBe("영업본부");
    // 2017-06-01까지 입사한 재직자 수 + 퇴사자 10명
    const hired = (await c.run((tx) => employeesAsOf(tx, BASE_DATE))).filter(
      (p) => p.hireDate <= "2017-06-01",
    ).length;
    const total = Object.values(past).reduce((n, o) => n + (o[1] as number), 0);
    expect(total).toBe(hired + 10);
    // 끝난 겸직: 둘째 사원이 기획실 파트원으로 겸직하던 때
    const chartNode = await c.run(async (tx) =>
      flattenOrgChart(await orgChartAsOf(tx, "2017-06-01")).find((o) => o.name === "기획실"),
    );
    expect(chartNode?.concurrentMembers.map((m) => m.duty?.name)).toEqual(["파트원"]);
  });

  it("현재 조직의 과거 이름·상위 조직 변경이 그 날짜 조직도에 나온다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    expect((await chart(c, "2021-12-31")).국내영업팀).toBeDefined();
    expect((await chart(c, "2022-01-01")).영업1팀).toBeDefined();
    expect((await chart(c, "2022-01-01")).국내영업팀).toBeUndefined();
  });

  it('과거 이력의 가장 이른 날짜 이전 조회만 "이관 전 데이터 없음"이다', async () => {
    const c = await setup();
    expect(await c.run((tx) => dataStartDate(tx))).toBe(BASE_DATE);
    await apply(c, await sampleHistoryFile(c));
    expect(await c.run((tx) => dataStartDate(tx))).toBe("2010-01-01");
    expect(Object.keys(await chart(c, "2009-12-31"))).toEqual([ROOT]);
    expect(Object.keys(await chart(c, "2010-01-01")).length).toBeGreaterThan(1);
  });

  it("반영 중 규칙 위반이 생기면 전부 되돌려지고 아무것도 남지 않는다", async () => {
    const c = await setup();
    // 기준일 뒤 입사 예정자(R001)를 미리 등록: 파일 검사로는 모르고 DB 고유 규칙에서 걸린다
    await c.asHr(async (tx) => {
      const org = flattenOrgChart(await orgChartAsOf(tx, TODAY)).find((o) => o.name === "인사팀");
      const change = await createChange(tx, { kind: "hire", effectiveDate: "2026-12-01" });
      await addHire(tx, change, { empNo: "R001", name: "미래입사", orgId: org?.id as string });
      await confirmChange(tx, change);
    });
    const result = await apply(c, await sampleHistoryFile(c));
    expect(result.ok).toBe(false);
    expect(result.errors.map((e) => e.message)).toEqual(["반영 규칙: 이미 사용 중인 사번입니다."]);
    await expectNoHistory(c);
    expect(Object.keys(await chart(c, "2017-06-01"))).toEqual([ROOT]);
  });

  it("표준 이관을 하지 않은 고객사와 이미 과거 이력 건이 반영된 고객사는 올릴 수 없다", async () => {
    const plain = await setupAuthCompany(testDb.db);
    const c = await setup();
    const file = await sampleHistoryFile(c);
    const first = await plain.as("hrAll", (tx) => validateHistoryMigration(tx, { file }));
    expect(first.errors[0].message).toMatch(/^이관 불가: 표준 데이터 이관을 마친 고객사만/);
    await apply(c, file);
    const second = await apply(c, file);
    expect(second.errors[0].message).toBe(
      "이관 불가: 이미 반영된 과거 이력이 있습니다. 다시 올리려면 먼저 되돌리세요.",
    );
  });
});

describe("사. 책임 동의·이벤트", () => {
  it("책임 동의 없이는 반영할 수 없고, 동의하면 사람·시각·문구 판이 감사 로그에 남는다", async () => {
    const c = await setup();
    const file = await sampleHistoryFile(c);
    const refused = await c.asHr((tx) => applyHistoryMigration(tx, { file }));
    expect(refused.errors.map((e) => e.message)).toEqual([
      "책임 동의: 안내에 동의해야 반영할 수 있습니다.",
    ]);
    await expectNoHistory(c);
    const result = await apply(c, file);
    const [log] = await c.asAdmin((tx) =>
      listAuditLogs(tx, { action: "migration.history.apply", targetId: result.changeId }),
    );
    expect(log.actorUserId).toBe(c.users.hrAll);
    expect((log.detail as { consent: { version: string; agreedAt: string } }).consent).toEqual({
      version: CONSENT_VERSION,
      agreedAt: expect.any(String),
    });
  });

  it("반영해도 이벤트가 하나도 나가지 않는다", async () => {
    const c = await setup();
    const before = await c.run((tx) => listEvents(tx));
    await apply(c, await sampleHistoryFile(c));
    expect(await c.run((tx) => listEvents(tx))).toEqual(before);
  });

  it("과거 이력 항목을 정정하면 정정 이력은 남고 정정 이벤트는 나가지 않는다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    const before = await c.run((tx) => listEvents(tx));
    const fact = await c.asHr(async (tx) => {
      const r = await findEmployeeByEmpNo(tx, "R001");
      return (await employeeHistory(tx, r?.id as string)).find((f) => f.dimension === "grade");
    });
    const staff = await c.run(async (tx) => (await listCodes(tx)).find((x) => x.name === "사원"));
    await c.asHr((tx) =>
      correctEmpFact(
        tx,
        fact?.factId as string,
        { codeId: staff?.id },
        { reason: "직급 입력 실수" },
      ),
    );
    expect((await employee(c, "R001", "2017-01-01"))?.grade?.name).toBe("사원");
    expect(await c.asHr((tx) => listCorrections(tx, fact?.factId as string))).toHaveLength(1);
    expect(await c.run((tx) => listEvents(tx))).toEqual(before);
    // 기준일 이후로 옮기는 정정은 안 된다
    await expect(
      c.asHr((tx) =>
        correctEmpFact(
          tx,
          fact?.factId as string,
          { effectiveFrom: BASE_DATE },
          { reason: "시험" },
        ),
      ),
    ).rejects.toThrow("과거 이력은 이관 기준일 전날까지만 고칠 수 있습니다.");
  });
});

describe("아. 되돌리기", () => {
  async function correctOne(c: Company) {
    const fact = await c.asHr(async (tx) => {
      const r = await findEmployeeByEmpNo(tx, "R002");
      return (await employeeHistory(tx, r?.id as string)).find((f) => f.dimension === "grade");
    });
    const staff = await c.run(async (tx) => (await listCodes(tx)).find((x) => x.name === "사원"));
    await c.asHr((tx) =>
      correctEmpFact(tx, fact?.factId as string, { codeId: staff?.id }, { reason: "입력 실수" }),
    );
  }

  it("되돌리면 그 건의 조직 이력·사원 이력·퇴사자·과거 코드가 모두 없어지고 과거 날짜 조회가 반영 전과 같다", async () => {
    const c = await setup();
    const before = [await chart(c, "2017-06-01"), await chart(c, BASE_DATE)];
    const codes = await c.run((tx) => listCodes(tx));
    await apply(c, await sampleHistoryFile(c));
    await c.asHr((tx) => revertHistoryMigration(tx, { reason: "파일 전체 다시 작성" }));
    await expectNoHistory(c);
    expect([await chart(c, "2017-06-01"), await chart(c, BASE_DATE)]).toEqual(before);
    expect(await c.run((tx) => listCodes(tx))).toEqual(codes);
    expect(await employee(c, "E0001", "2018-06-01")).toBeNull();
    const [change] = await c
      .run((tx) => tx.select().from(changes))
      .then((all) => all.filter((x) => x.kind === "history"));
    expect(change.status).toBe("cancelled");
  });

  it("되돌리기 전에 그 데이터에 한 정정 건수가 표시되고, 사유가 없으면 되돌릴 수 없다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    await correctOne(c);
    const status = await c.asHr((tx) => historyStatus(tx));
    expect(status.history).toMatchObject({ from: "2010-01-01", corrections: 1 });
    await expect(c.asHr((tx) => revertHistoryMigration(tx, { reason: "  " }))).rejects.toThrow(
      "되돌리는 사유를 입력하세요.",
    );
    expect(await c.run((tx) => historyInfo(tx))).not.toBeNull();
  });

  it("되돌린 뒤 같은 퇴사자 사번이 든 고친 파일을 다시 올려 반영할 수 있다", async () => {
    const c = await setup();
    const file = await sampleHistoryFile(c);
    await apply(c, file);
    await c.asHr((tx) => revertHistoryMigration(tx, { reason: "다시 올림" }));
    const again = await apply(c, file);
    expect(again.errors).toEqual([]);
    expect((await employee(c, "R001", "2017-01-01"))?.org?.name).toBe("영업3팀");
  });

  it("되돌리기가 감사 로그에 남는다", async () => {
    const c = await setup();
    const result = await apply(c, await sampleHistoryFile(c));
    await correctOne(c);
    await c.asHr((tx) => revertHistoryMigration(tx, { reason: "파일 오류" }));
    const logs = await c.asAdmin((tx) => listAuditLogs(tx, { targetId: result.changeId }));
    const revert = logs.find((l) => l.action === "migration.history.revert");
    expect(revert).toMatchObject({
      actorUserId: c.users.hrAll,
      detail: { reason: "파일 오류", corrections: 1 },
    });
    expect(logs.some((l) => l.action === "change.cancel")).toBe(true);
  });
});

describe("자. 권한·보관·제한", () => {
  it("전사 범위 HR만 템플릿·검증·반영·되돌리기를 할 수 있다. 지정 범위 HR, 시스템 관리자, 경영진, 구성원은 거부되고 감사 로그에 남는다", async () => {
    const c = await setup();
    const file = await sampleHistoryFile(c);
    for (const user of ["hrSales", "admin", "exec", "member"] as const) {
      const denied = "전사 범위 HR 담당자만 할 수 있습니다.";
      await expect(
        c.as(user, (tx) => historyTemplate(tx)),
        user,
      ).rejects.toThrow(denied);
      await expect(c.as(user, (tx) => validateHistoryMigration(tx, { file }))).rejects.toThrow(
        denied,
      );
      await expect(
        c.as(user, (tx) => applyHistoryMigration(tx, { file, consent: true })),
      ).rejects.toThrow(denied);
      await expect(
        c.as(user, (tx) => revertHistoryMigration(tx, { reason: "시험" })),
      ).rejects.toThrow(denied);
    }
    const denied = await c.asAdmin((tx) => listAuditLogs(tx, { action: "access.denied" }));
    expect(
      denied.filter(
        (d) => (d.detail as { attempted: string }).attempted === "migration.history.apply",
      ),
    ).toHaveLength(4);
    await expectNoHistory(c);
  });

  it("원본 파일 내용은 DB에 남지 않는다", async () => {
    const c = await setup();
    await validate(
      c,
      await fileWith(c, (d) => {
        d.retirees[0][1] = null;
      }),
    );
    await apply(c, await sampleHistoryFile(c));
    const logs = await c.asAdmin((tx) => listAuditLogs(tx, {}));
    const history = logs.filter((l) => l.action.startsWith("migration.history."));
    expect(history.map((l) => [l.action, (l.detail as { errors: number }).errors])).toEqual([
      ["migration.history.apply", 0],
      ["migration.history.validate", 1],
    ]);
    const text = JSON.stringify(history);
    expect(text).not.toContain("퇴사1");
    expect(text).not.toContain("R001");
    // 사원·조직·코드 외에 파일 내용을 담는 곳이 없다(건 제목도 고정 문구)
    const titles = await c.run(async (tx) =>
      (await tx.select().from(changes)).filter((x) => x.kind === "history").map((x) => x.title),
    );
    expect(titles).toEqual(["과거 이력 이관"]);
  });

  it("과거 이력 데이터는 다른 고객사에서 보이지 않는다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    const other = await setup();
    await other.run(async (tx) => {
      expect(await findEmployeeByEmpNo(tx, "R001")).toBeNull();
      expect((await listCodes(tx)).some((x) => x.name === "주임")).toBe(false);
      expect(await historyInfo(tx)).toBeNull();
    });
    expect(Object.keys(await chart(other, "2017-06-01"))).toEqual([ROOT]);
    const cross = await withContext(
      testDb.db,
      other.tenantId,
      { kind: "user", userId: c.users.hrAll },
      (tx) => tx.select().from(changes),
    );
    expect(cross).toEqual([]);
  });

  it("10MB를 넘거나 퇴사자 5,000명·발령 이력 50,000행을 넘는 파일은 거부된다", async () => {
    const c = await setup();
    const huge = await validate(c, new Uint8Array(10 * 1024 * 1024 + 1));
    expect(huge.errors.map((e) => e.message)).toEqual([
      "크기 제한: 파일은 10MB까지 올릴 수 있습니다.",
    ]);
    const many = await fileWith(c, (d) => {
      for (let i = d.retirees.length; i <= 5000; i++)
        d.retirees.push([`X${i}`, "가상", "2015-01-01"]);
      for (let i = d.appointments.length; i <= 50000; i++) d.appointments.push(["E0001"]);
    });
    const result = await validate(c, many);
    expect(result.ok).toBe(false);
    const limits = result.errors.filter((e) => e.message.startsWith("크기 제한"));
    expect(limits.map((e) => e.message)).toEqual([
      "크기 제한: 퇴사자는 5,000명까지 올릴 수 있습니다.",
      "크기 제한: 발령 이력은 50,000행까지 올릴 수 있습니다.",
    ]);
  }, 300_000);
});

describe("차. 가이드", () => {
  it('가이드의 "자주 나는 오류" 표에 있는 오류 문구가 실제 검증이 내는 문구와 같다', () => {
    // 오류 문구는 "분류: 설명" 형식이다. 가이드 표의 첫 열(분류)과 이관 코드가 쓰는 분류가 같아야 한다.
    const guide = readFileSync("docs/migration-guide.md", "utf8");
    const section = guide.slice(guide.indexOf("## 자주 나는 오류"));
    const documented = new Set([...section.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]));
    const dir = "src/modules/migration";
    const source = readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => readFileSync(`${dir}/${f}`, "utf8"))
      .join("\n");
    // 프로그램 오류(사용자에게 보이지 않음)는 뺀다
    const internal = new Set(["알 수 없는 코드 종류"]);
    const used = new Set(
      [...source.matchAll(/["`]([가-힣][가-힣 ]{0,15}): /g)]
        .map((m) => m[1])
        .filter((m) => !internal.has(m)),
    );
    expect([...documented].sort()).toEqual([...used].sort());
  });
});

describe("카. 성능 (참고 측정)", () => {
  it("재직자 1,000명·퇴사자 1,000명·발령 이력 20,000행 파일의 검증 시간과 반영 시간을 측정한다", async () => {
    const c = await setupMigratedCompany(testDb.db, 1000);
    const template = new Uint8Array(await c.asHr((tx) => historyTemplate(tx)));
    const data = historyData(await currentOrgNumbers(template), 1000, 1000);
    // 재직자마다 입사 다음 달부터 직무를 번갈아 바꾸고 마지막에 원래 직무로 돌린다
    const jobs = ["인사", "영업", "소프트웨어 개발"];
    const hires = data.appointments.filter((r) => String(r[0]).startsWith("E") && r[2] === "입사");
    for (const h of hires) {
      const start = new Date(`${h[1]}T00:00:00Z`);
      const extra: string[] = [];
      for (let m = 1; m <= 24; m++) {
        const d = new Date(start);
        d.setUTCMonth(d.getUTCMonth() + m, 15);
        const iso = d.toISOString().slice(0, 10);
        if (iso >= "2026-06-01") break;
        extra.push(iso);
      }
      extra.forEach((iso, i) => {
        const job = i === extra.length - 1 ? h[7] : jobs[i % 3];
        data.appointments.push([h[0], iso, "발령", null, null, null, null, job, null]);
      });
    }
    const file = await makeHistoryFile(template, data);
    let started = performance.now();
    const checked = await validate(c, file);
    const validateMs = performance.now() - started;
    expect(checked.errors).toEqual([]);
    started = performance.now();
    const applied = await apply(c, file);
    const applyMs = performance.now() - started;
    expect(applied.ok).toBe(true);
    console.log(
      `[성능] 과거 이력 발령 ${data.appointments.length.toLocaleString()}행·퇴사자 1,000명·재직자 1,000명: ` +
        `파일 ${(file.byteLength / 1024 / 1024).toFixed(1)}MB, 검증 ${(validateMs / 1000).toFixed(1)}초(반영 시험 포함), ` +
        `반영 ${(applyMs / 1000).toFixed(1)}초`,
    );
  }, 600_000);
});
