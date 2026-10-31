import ExcelJS from "exceljs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listAuditLogs, withContext } from "@/modules/auth";
import {
  correctOrgCode,
  employeeAsOf,
  employeesAsOf,
  findEmployeeByEmpNo,
  flattenOrgChart,
  listCodes,
  listCorrections,
  migrationInfo,
  orgChartAsOf,
} from "@/modules/core-hr";
import { changes } from "@/modules/core-hr/schema";
import { deliverEvents, type EventMessage, listEvents, registerSubscriber } from "@/modules/events";
import { setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  BASE_DATE,
  makeFile,
  type SampleData,
  sampleData,
  setupEmptyCompany,
  TODAY,
} from "@/test/migration-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";
import { applyMigration, errorFile, type Issue, migrationTemplate, validateMigration } from ".";

// 검증 시나리오 (docs/phase0-5-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

const received: EventMessage[] = [];
registerSubscriber(
  "온보딩 시험",
  async (_tx, event) => {
    received.push(event);
  },
  { module: "hris" },
);
registerSubscriber(
  "급여 시험",
  async (_tx, event) => {
    received.push(event);
  },
  { module: "payroll" },
);
beforeEach(() => {
  received.length = 0;
});

// 시험 받는 모듈의 업무 모듈을 구독한 빈 회사
const setup = async () => {
  const company = await setupEmptyCompany(testDb.db);
  await subscribeForTest(testDb.db, company.tenantId);
  received.length = 0;
  return company;
};
type Company = Awaited<ReturnType<typeof setup>>;

const validate = (c: Company, file: Uint8Array, baseDate = BASE_DATE) =>
  c.asAdmin((tx) => validateMigration(tx, { file, baseDate }));
const apply = (c: Company, file: Uint8Array, baseDate = BASE_DATE) =>
  c.asAdmin((tx) => applyMigration(tx, { file, baseDate }));

// 샘플을 고친 파일
async function fileWith(change: (d: SampleData) => void, n = 50) {
  const data = sampleData(n);
  change(data);
  return makeFile(data);
}

const at = (errors: Issue[], sheet: string, row: number) =>
  errors.filter((e) => e.sheet === sheet && e.row === row);

// 아무것도 반영되지 않았는지(회사 최상위 조직만 있고 사원·코드·이관 건 없음)
async function expectNothing(c: Company) {
  const state = await c.run(async (tx) => ({
    people: await employeesAsOf(tx, TODAY),
    orgs: flattenOrgChart(await orgChartAsOf(tx, TODAY)).length,
    codes: (await listCodes(tx)).length,
    changes: (await tx.select().from(changes)).filter((ch) => ch.kind !== "system").length,
  }));
  expect(state).toEqual({ people: [], orgs: 1, codes: 0, changes: 0 });
}

describe("가. 템플릿", () => {
  it("내려받은 템플릿에는 안내·코드표·조직·사원·겸직 시트가 있고, 사원 시트의 직급·직위·직책·직무·고용형태·재직 상태 열에 드롭다운이 있다", async () => {
    const c = await setup();
    const file = await c.asAdmin((tx) => migrationTemplate(tx));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["안내", "코드표", "조직", "사원", "겸직"]);

    const ws = wb.getWorksheet("사원") as ExcelJS.Worksheet;
    const header = (ws.getRow(1).values as string[])
      .slice(1)
      .map((v) => String(v ?? "").split("\n")[0]);
    for (const column of ["직급", "직위", "직책", "직무", "고용형태", "재직 상태"]) {
      const cell = ws.getCell(2, header.indexOf(column) + 1);
      expect(cell.dataValidation?.type, column).toBe("list");
    }
    // 직급 드롭다운은 코드표의 직급 이름 열을 가리킨다
    const grade = ws.getCell(2, header.indexOf("직급") + 1).dataValidation;
    // 값이 있는 칸까지만 가리켜 목록이 맨 위부터 열린다
    expect(grade?.formulae?.[0]).toBe(
      `OFFSET('코드표'!$D$3,0,0,MAX(1,COUNTIF('코드표'!$D$3:$D$1000,"?*")),1)`,
    );
    expect(ws.getCell(2, header.indexOf("재직 상태") + 1).dataValidation?.formulae?.[0]).toBe(
      '"재직,휴직"',
    );
  });

  it("템플릿을 그대로 채운 샘플 파일(조직 8개, 50명)은 오류 없이 통과한다", async () => {
    const c = await setup();
    const result = await validate(c, await makeFile(sampleData(50)));
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result).toMatchObject({
      ok: true,
      summary: { codes: 17, orgs: 8, employees: 50, onLeave: 1, concurrents: 1 },
    });
    // 검증만 하면 아무것도 반영되지 않는다
    await expectNothing(c);
  });
});

describe("가-2. 조직 코드와 이름으로 고르기, 양식 편의 (PRD v1.14·v1.15)", () => {
  it("조직 칸은 전체 경로 드롭다운이고 옆 칸에 VLOOKUP으로 조직 코드가 나타나며, 날짜 칸은 날짜 서식이다", async () => {
    const c = await setup();
    const file = await c.asAdmin((tx) => migrationTemplate(tx));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as unknown as ArrayBuffer);
    const orgList = `OFFSET('조직'!$H$2,0,0,MAX(1,COUNTIF('조직'!$H$2:$H$5001,"?*")),1)`;
    const orgs = wb.getWorksheet("조직") as ExcelJS.Worksheet;
    expect(
      (orgs.getRow(1).values as string[]).slice(1).map((v) => String(v ?? "").split("\n")[0]),
    ).toEqual([
      "조직 코드",
      "조직 이름",
      "상위 조직",
      "상위 조직 코드",
      "조직 단위",
      "조직 유형",
      "종료일",
      "고르는 이름",
      "코드 표시",
    ]);
    // 조직 코드 머리말에 "기본은 비워 두세요" 안내
    expect(JSON.stringify(orgs.getCell(1, 1).note)).toContain("비워 두세요");
    // 고르는 이름은 전체 경로, 코드 표시는 비우면 "자동 부여"
    expect(orgs.getColumn(8).hidden).toBe(true);
    expect((orgs.getCell(2, 8).value as { formula: string }).formula).toBe(
      'IF(B2="","",IF(C2="",B2,C2&" > "&B2))',
    );
    expect((orgs.getCell(2, 9).value as { formula: string }).formula).toBe(
      'IF(H2="","",IF(A2="","자동 부여",A2))',
    );
    expect(orgs.getCell(2, 3).dataValidation?.formulae?.[0]).toBe(orgList);
    const lookup = (ref: string) =>
      `IF(${ref}="","",IFERROR(VLOOKUP(${ref},'조직'!$H$2:$I$5001,2,FALSE),"목록에 없음"))`;
    expect((orgs.getCell(2, 4).value as { formula: string }).formula).toBe(lookup("C2"));
    const employees = wb.getWorksheet("사원") as ExcelJS.Worksheet;
    expect(employees.getCell(1, 5).value).toBe("소속 조직 코드\n[자동]\n예) HR01 / 자동 부여");
    expect(employees.getCell(2, 4).dataValidation?.formulae?.[0]).toBe(orgList);
    expect((employees.getCell(2, 5).value as { formula: string }).formula).toBe(lookup("D2"));
    expect(employees.getColumn(3).numFmt).toBe("yyyy-mm-dd");
    expect(employees.getColumn(12).numFmt).toBe("yyyy-mm-dd");
    const concurrents = wb.getWorksheet("겸직") as ExcelJS.Worksheet;
    expect(concurrents.getCell(2, 2).dataValidation?.formulae?.[0]).toBe(orgList);
    expect((concurrents.getCell(2, 3).value as { formula: string }).formula).toBe(lookup("B2"));
    expect(concurrents.getColumn(5).numFmt).toBe("yyyy-mm-dd");
  });

  it("모든 입력 시트의 머리말에 필수·선택·자동과 예시가 있고 칸 색으로 구분되며, 안내 시트에 색 설명이 있다 (v1.16)", async () => {
    const c = await setup();
    const file = await c.asAdmin((tx) => migrationTemplate(tx));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as unknown as ArrayBuffer);
    const fill = (cell: ExcelJS.Cell) =>
      (cell.fill as ExcelJS.FillPattern | undefined)?.fgColor?.argb;
    const employees = wb.getWorksheet("사원") as ExcelJS.Worksheet;
    expect(employees.getCell(1, 2).value).toBe("이름\n[필수]\n예) 김민준");
    expect(employees.getCell(1, 6).value).toBe("직급\n[선택]\n예) 과장");
    expect([2, 6, 5].map((c) => fill(employees.getCell(1, c)))).toEqual([
      "FFFCE4D6",
      "FFDDEBF7",
      "FFE7E6E6",
    ]);
    // 자동 칸은 데이터 칸도 회색
    expect(fill(employees.getCell(2, 5))).toBe("FFF2F2F2");
    // 조직 코드는 선택(비우면 자동)
    const orgs = wb.getWorksheet("조직") as ExcelJS.Worksheet;
    expect(String(orgs.getCell(1, 1).value)).toContain("[선택]\n예) 비우면 자동 부여");
    // 코드표 머리말(2행)도 같은 방식
    const codes = wb.getWorksheet("코드표") as ExcelJS.Worksheet;
    expect(codes.getCell(2, 1).value).toBe("코드\n[선택]\n예) 비우면 자동 UNT001 (UNT=Unit)");
    // 안내 시트 맨 위 색 설명
    const guide = wb.getWorksheet("안내") as ExcelJS.Worksheet;
    expect([4, 5, 6].map((r) => [guide.getCell(r, 1).value, fill(guide.getCell(r, 1))])).toEqual([
      ["필수", "FFFCE4D6"],
      ["선택", "FFDDEBF7"],
      ["자동", "FFE7E6E6"],
    ]);
    // 머리말이 여러 줄이어도 그대로 채워 올리면 통과한다
    const result = await validate(c, await makeFile(sampleData(10)));
    expect(result.errors).toEqual([]);
  });

  it("조직 코드를 적은 조직은 그 코드로, 비운 조직은 ORG0001부터 자동 코드로 들어간다", async () => {
    const c = await setup();
    const result = await apply(c, await makeFile(sampleData(10)));
    expect(result.errors).toEqual([]);
    const codes = await c.run(async (tx) =>
      Object.fromEntries(
        flattenOrgChart(await orgChartAsOf(tx, BASE_DATE)).map((o) => [o.name, o.code]),
      ),
    );
    // 회사는 ORG0000, 인사팀은 직접 적은 HR01, 나머지는 위에서부터 차례로
    expect(codes).toEqual({
      이관회사: "ORG0000",
      경영지원본부: "ORG0001",
      인사팀: "HR01",
      재무팀: "ORG0002",
      영업본부: "ORG0003",
      영업1팀: "ORG0004",
      영업2팀: "ORG0005",
      개발실: "ORG0006",
      신사업TFT: "ORG0007",
    });
  });

  it("조직 코드가 겹치거나 형식이 맞지 않으면 오류가 난다", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      d.orgs[0][5] = "HR01"; // 인사팀과 같은 코드
      d.orgs[2][5] = "ORG0000"; // 회사 최상위 조직 코드
      d.orgs[3][5] = "영업 본부"; // 한글·공백
    });
    const result = await validate(c, file);
    expect(result.errors.map((e) => [e.row, e.column, e.message.split(":")[0]])).toEqual([
      [2, "조직 코드", "조직 코드 중복"],
      [3, "조직 코드", "조직 코드 중복"],
      [4, "조직 코드", "조직 코드 중복"],
      [5, "조직 코드", "값 오류"],
    ]);
  });

  it("고른 조직과 옆 칸의 조직 코드가 맞지 않으면 오류가 난다", async () => {
    const c = await setup();
    const file = await makeFile(sampleData(10), (wb) => {
      const ws = wb.getWorksheet("사원") as ExcelJS.Worksheet;
      ws.getCell(2, 5).value = "ORG0099"; // 수식 칸을 손으로 덮어씀
      ws.getCell(3, 5).value = "자동 부여"; // 재무팀(코드 비움) = 맞음
      ws.getCell(4, 5).value = "목록에 없음"; // 소속 오류는 소속 칸에서 따로 알림
    });
    const result = await validate(c, file);
    expect(result.errors.map((e) => [e.row, e.column, e.message.split(":")[0]])).toEqual([
      [2, "소속 조직 코드", "코드 불일치"],
    ]);
    expect(result.errors[0].message).toContain("HR01");
  });

  it("조직 이름을 바꾸거나 코드를 정정해도 과거 이력은 그대로 이어진다", async () => {
    const c = await setup();
    await apply(c, await makeFile(sampleData(10)));
    const hr = await c.run(async (tx) => {
      const orgs = flattenOrgChart(await orgChartAsOf(tx, BASE_DATE));
      return orgs.find((o) => o.name === "인사팀") as (typeof orgs)[0];
    });
    await c.run((tx) => correctOrgCode(tx, hr.id, "HR-100", { reason: "관리 코드 변경" }));
    const after = await c.run(async (tx) => {
      const orgs = flattenOrgChart(await orgChartAsOf(tx, BASE_DATE));
      return orgs.find((o) => o.id === hr.id);
    });
    expect(after).toMatchObject({ code: "HR-100", name: "인사팀", headcount: hr.headcount });
    const corrections = await c.run((tx) => listCorrections(tx, hr.id));
    expect(corrections).toMatchObject([
      { field: "code", beforeValue: "HR01", afterValue: "HR-100" },
    ]);
    // 이미 쓰는 코드로는 바꿀 수 없다
    await expect(
      c.run((tx) => correctOrgCode(tx, hr.id, "ORG0001", { reason: "시험" })),
    ).rejects.toThrow("이미 사용 중인 조직 코드입니다");
  });

  it('이름이 같은 조직은 "상위 조직 > 이름"으로 골라 각각 맞는 조직에 들어간다', async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      d.orgs.push(["영업팀", "영업본부", "팀", "정규", null]);
      d.orgs.push(["영업팀", "개발실", "팀", "정규", null]);
      d.employees[10][3] = "영업본부 > 영업팀";
      d.employees[11][3] = "개발실 > 영업팀";
      d.concurrents.push(["E0013", "개발실 > 영업팀", null, null]);
    });
    const result = await apply(c, file);
    expect(result.errors).toEqual([]);
    await c.run(async (tx) => {
      const root = await orgChartAsOf(tx, BASE_DATE);
      const all = flattenOrgChart(root);
      const parentOf = (name: string, member: string) => {
        const org = all.find((o) => o.name === name && o.members.some((m) => m.name === member));
        return all.find((o) => o.id === org?.parentId)?.name;
      };
      // 조회 순서는 정해져 있지 않으므로 사번으로 찾는다
      const people = await employeesAsOf(tx, BASE_DATE);
      const byNo = (empNo: string) => people.find((p) => p.empNo === empNo) as (typeof people)[0];
      const [e11, e12] = [byNo("E0011"), byNo("E0012")];
      expect(parentOf("영업팀", e11.name)).toBe("영업본부");
      expect(parentOf("영업팀", e12.name)).toBe("개발실");
      const dev = all.find(
        (o) => o.name === "영업팀" && o.parentId === all.find((x) => x.name === "개발실")?.id,
      );
      expect(dev?.concurrentMembers).toHaveLength(1);
    });
  });

  it("같은 상위 조직 아래 같은 이름 조직이 두 개면 오류가 난다", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      d.orgs.push(["영업팀", "영업본부", "팀", null, null]);
      d.orgs.push(["영업팀", "영업본부", "팀", null, null]);
    });
    const result = await validate(c, file);
    expect(
      result.errors.filter((e) => e.message.startsWith("조직 이름 중복")).map((e) => e.row),
    ).toEqual([10, 11]);
  });
});

describe("가-3. 코드·사번 자동 부여 (PRD v1.17)", () => {
  it("코드표의 코드를 비우면 종류별 접두어 + 순번으로 자동으로 붙는다", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      // 조직 단위는 모두 비우고, 직급은 대리(G2)만 남기고 비운다
      for (const row of d.codes) {
        if (row[0] === "조직 단위" || (row[0] === "직급" && row[2] !== "대리")) row[1] = "";
      }
    });
    const result = await apply(c, file);
    expect(result.errors).toEqual([]);
    const codes = await c.run(async (tx) =>
      Object.fromEntries(
        (await listCodes(tx))
          .filter((x) => x.kind === "org_unit" || x.kind === "grade")
          .map((x) => [x.name, x.code]),
      ),
    );
    expect(codes).toEqual({
      본부: "UNT001",
      실: "UNT002",
      팀: "UNT003",
      사원: "GRD001",
      대리: "G2",
      과장: "GRD002",
      부장: "GRD003",
    });
  });

  it("사번을 비우면 입사연도 4자리 + 그 해 순번으로 만들고, 겸직에서 그 사번을 쓸 수 있다", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      // 첫 세 사원의 사번을 비운다. 둘째 사원은 첫 사원과 같은 2015년 입사
      d.employees[1][2] = "2015-03-01";
      for (const i of [0, 1, 2]) d.employees[i][0] = null;
      d.concurrents[0][0] = "20150001"; // 첫 사원의 겸직
    }, 10);
    const result = await apply(c, file);
    expect(result.errors).toEqual([]);
    const people = await c.run((tx) => employeesAsOf(tx, BASE_DATE));
    const byNo = (no: string) => people.find((p) => p.empNo === no);
    expect(byNo("20150001")?.concurrents).toHaveLength(1);
    expect(byNo("20150002")?.hireDate).toBe("2015-03-01");
    expect(byNo("20170001")).toBeDefined(); // 셋째 사원(2017년 입사)
    expect(byNo("E0004")).toBeDefined(); // 적은 사번은 그대로
  });

  it("사번은 같은 해 안에서 입사일 순서로 매기고, 입사일이 같으면 행 순서로 매긴다 (v1.18)", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      // 2024년 입사자 넷을 행 순서와 다른 입사일로: 3번째 행이 가장 빠르고, 1·4번째 행은 같은 날
      const dates = ["2024-05-01", "2024-09-01", "2024-01-15", "2024-05-01"];
      dates.forEach((date, i) => {
        d.employees[i][2] = date;
        d.employees[i][0] = null;
      });
      d.concurrents[0][0] = "20240002"; // 첫 사원(5월 1일, 같은 날 중 위쪽)
    }, 10);
    const result = await apply(c, file);
    expect(result.errors).toEqual([]);
    const people = await c.run((tx) => employeesAsOf(tx, BASE_DATE));
    const no = (name: string) => people.find((p) => p.name === name)?.empNo;
    const data = sampleData(10);
    expect([0, 1, 2, 3].map((i) => no(data.employees[i][1] as string))).toEqual([
      "20240002",
      "20240004",
      "20240001",
      "20240003",
    ]);
    expect(people.find((p) => p.empNo === "20240002")?.concurrents).toHaveLength(1);
  });

  it('겸직 시트에서 "사번 이름"으로 고르면 이름을 확인하고, 사번이 밀려 이름이 다르면 사번 불일치 오류가 난다 (v1.18)', async () => {
    const c = await setup();
    const data = sampleData(10);
    const first = data.employees[0][1] as string;
    const second = data.employees[1][1] as string;
    const good = await validate(
      c,
      await fileWith((d) => {
        d.concurrents[0][0] = `E0001 ${first}`;
      }, 10),
    );
    expect(good.errors).toEqual([]);
    const bad = await validate(
      c,
      await fileWith((d) => {
        d.concurrents[0][0] = `E0001 ${second}`;
      }, 10),
    );
    expect(bad.errors.map((e) => [e.sheet, e.row, e.column, e.message.split(":")[0]])).toEqual([
      ["겸직", 2, "사번", "사번 불일치"],
    ]);
    expect(bad.errors[0].message).toContain(`이름은 ${first}인데 "${second}"`);
  });

  it("템플릿의 사번 칸에는 입사일로 사번을 만드는 수식이 있고, 코드 머리말에 접두어의 영문 뜻이, 안내 시트에 자동 번호 규칙이 있으며 글씨는 9포인트다", async () => {
    const c = await setup();
    const file = await c.asAdmin((tx) => migrationTemplate(tx));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as unknown as ArrayBuffer);
    const employees = wb.getWorksheet("사원") as ExcelJS.Worksheet;
    expect(String(employees.getCell(1, 1).value)).toContain("[선택]");
    expect(employees.getCell(1, 13).value).toBe("입사연도");
    expect(employees.getColumn(13).hidden).toBe(true);
    expect((employees.getCell(2, 13).value as { formula: string }).formula).toBe(
      'IF(C2="","",IFERROR(YEAR(C2),""))',
    );
    expect((employees.getCell(3, 1).value as { formula: string }).formula).toBe(
      'IF(M3="","",M3&TEXT(COUNTIFS($M$2:$M$5001,M3,$C$2:$C$5001,"<"&C3)+COUNTIFS($M$2:M3,M3,$C$2:C3,C3),"0000"))',
    );
    // 다른 시트에서 사원을 고르는 "사번 이름"(숨김)과 겸직 시트의 드롭다운
    expect(employees.getCell(1, 14).value).toBe("고르는 사원");
    expect(employees.getColumn(14).hidden).toBe(true);
    expect((employees.getCell(2, 14).value as { formula: string }).formula).toBe(
      'IF(OR(A2="",B2=""),"",A2&" "&B2)',
    );
    const concurrentSheet = wb.getWorksheet("겸직") as ExcelJS.Worksheet;
    expect(concurrentSheet.getCell(2, 1).dataValidation?.formulae?.[0]).toBe(
      `OFFSET('사원'!$N$2,0,0,MAX(1,COUNTIF('사원'!$N$2:$N$5001,"?*")),1)`,
    );
    expect(employees.getCell(1, 2).font?.size).toBe(9);
    const codes = wb.getWorksheet("코드표") as ExcelJS.Worksheet;
    const headers = (codes.getRow(2).values as string[]).filter((v) =>
      String(v).startsWith("코드"),
    );
    expect(headers.map((h) => String(h).split("\n")[2])).toEqual([
      "예) 비우면 자동 UNT001 (UNT=Unit)",
      "예) 비우면 자동 GRD001 (GRD=Grade)",
      "예) 비우면 자동 POS001 (POS=Position)",
      "예) 비우면 자동 DTY001 (DTY=Duty)",
      "예) 비우면 자동 JOB001 (JOB=Job)",
      "예) 비우면 자동 EMP001 (EMP=Employment type)",
    ]);
    const guide = wb.getWorksheet("안내") as ExcelJS.Worksheet;
    const lines: string[] = [];
    guide.eachRow((row) => {
      lines.push(String(row.getCell(1).value ?? ""));
    });
    expect(lines.join("\n")).toContain("ORG = Organization");
    expect(lines.join("\n")).toContain("GRD = Grade");
    expect(lines.join("\n")).toContain("20260001");
    expect(guide.getCell(10, 1).font?.size).toBe(9);
  });
});

describe("나. 검증 (오류가 있으면 아무것도 반영되지 않는다)", () => {
  it('사번·이름·입사일·소속이 빈 행은 시트·행 번호·열과 함께 "필수값 없음" 오류가 난다', async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      // 3번째 사원(엑셀 4행)의 사번·이름·입사일·소속을 비운다.
      // 사번은 비우면 입사일로 자동으로 만들지만(v1.17) 입사일도 비어 있으면 입사일 오류로 알린다
      d.employees[2].splice(0, 4, null, null, null, null);
    });
    const result = await validate(c, file);
    expect(result.ok).toBe(false);
    expect(at(result.errors, "사원", 4).map((e) => [e.column, e.message.split(":")[0]])).toEqual([
      ["이름", "필수값 없음"],
      ["입사일", "필수값 없음"],
      ["소속 조직", "필수값 없음"],
    ]);
    await expectNothing(c);
  });

  it('파일 안에서 사번이 겹치면 겹친 행 모두에 "사번 중복" 오류가 난다', async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      d.employees[9][0] = "E0003";
      d.employees[19][0] = "E0003";
    });
    const result = await validate(c, file);
    const dup = result.errors.filter((e) => e.message.startsWith("사번 중복"));
    expect(dup.map((e) => e.row)).toEqual([4, 11, 21]);
    await expectNothing(c);
  });

  it('코드표에 없는 직급 이름, 조직 시트에 없는 조직은 "코드 없음" 오류가 난다', async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      d.employees[0][4] = "이사";
      d.employees[1][3] = "없는팀";
      d.orgs.push(["신규팀", "없는본부", "팀", null, null]);
    });
    const result = await validate(c, file);
    expect(result.errors.map((e) => [e.sheet, e.row, e.column, e.message])).toEqual([
      [
        "조직",
        10,
        "상위 조직",
        '코드 없음: 조직 시트에 없는 조직입니다("없는본부"). 드롭다운에서 고르세요.',
      ],
      ["사원", 2, "직급", '코드 없음: 코드표에 없는 직급입니다("이사").'],
      [
        "사원",
        3,
        "소속 조직",
        '코드 없음: 조직 시트에 없는 조직입니다("없는팀"). 드롭다운에서 고르세요.',
      ],
    ]);
  });

  it("같은 종류 안에서 코드 이름이 겹치면 오류가 난다", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      d.codes.push(["직급", "G9", "대리"]);
      // 다른 종류의 같은 이름은 괜찮다
      d.codes.push(["직위", "P9", "사원"]);
    });
    const result = await validate(c, file);
    expect(result.errors.map((e) => [e.sheet, e.row, e.column, e.message])).toEqual([
      ["코드표", 4, "직급 이름", '코드 이름 중복: "대리"'],
      ["코드표", 7, "직급 이름", '코드 이름 중복: "대리"'],
    ]);
  });

  it('날짜는 엑셀 날짜와 2024-03-01, 2024.03.01, 2024/03/01을 받고, 2024-13-01이나 "작년 3월"은 "날짜 형식" 오류가 난다', async () => {
    const c = await setup();
    const hireDates = [
      new Date(Date.UTC(2024, 2, 1)),
      "2024-03-01",
      "2024.03.01",
      "2024/03/01",
      "2024-13-01",
      "작년 3월",
    ];
    const file = await fileWith((d) => {
      hireDates.forEach((v, i) => {
        d.employees[10 + i][2] = v;
      });
    });
    const result = await validate(c, file);
    expect(result.errors.map((e) => [e.row, e.column, e.message.split(":")[0]])).toEqual([
      [16, "입사일", "날짜 형식"],
      [17, "입사일", "날짜 형식"],
    ]);
  });

  it("입사일이 이관 기준일보다 늦으면 오류가 난다", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      d.employees[5][2] = "2026-10-02";
      d.employees[6][2] = BASE_DATE; // 기준일 당일 입사는 괜찮다
    });
    const result = await validate(c, file);
    expect(result.errors.map((e) => [e.row, e.column])).toEqual([[7, "입사일"]]);
    expect(result.errors[0].message).toContain("이관 기준일(2026-10-01)보다 늦습니다");
  });

  it("휴직자의 복직 예정일이 기준일 이전이면 오류가 나고, 재직자에게 복직 예정일이 있으면 오류가 난다", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      d.employees[49][10] = "2026-09-30"; // 휴직자, 기준일 이전
      d.employees[3][10] = "2027-01-01"; // 재직자
    });
    const result = await validate(c, file);
    expect(result.errors.map((e) => [e.row, e.column, e.message.split(":")[0]])).toEqual([
      [5, "복직 예정일", "구조"],
      [51, "복직 예정일", "날짜"],
    ]);
  });

  it("상위 조직이 서로를 가리키는 순환이 있으면 오류가 난다", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      // 경영지원본부의 상위가 인사팀, 인사팀의 상위가 경영지원본부. 상위 조직을 전체 경로로 고르므로
      // 서로를 가리키면 경로가 맞지 않아 인사팀·재무팀 행의 상위 조직이 "목록에 없는 조직"이 된다
      d.orgs[0][1] = "경영지원본부 > 인사팀";
    });
    const result = await validate(c, file);
    expect(result.ok).toBe(false);
    expect(
      result.errors.filter((e) => e.sheet === "조직").map((e) => [e.row, e.message.split(":")[0]]),
    ).toEqual([
      [3, "코드 없음"],
      [4, "코드 없음"],
    ]);
  });

  it("오류가 여러 개면 모두 한 번에 보여준다(첫 오류에서 멈추지 않음)", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      d.codes.push(["직급", "G1", "주임"]); // 코드 중복
      d.orgs.push([null, "영업본부", "팀", null, null]); // 조직 이름 없음
      d.employees[0][2] = "2030-01-01"; // 입사일이 기준일 뒤
      d.employees[1][9] = "퇴사"; // 표준 이관 대상 아님
      d.concurrents.push(["X999", "영업본부 > 영업1팀", null, null]); // 없는 사번
    });
    const result = await validate(c, file);
    expect(result.errors.map((e) => [e.sheet, e.message.split(":")[0]])).toEqual([
      ["코드표", "코드 중복"],
      ["코드표", "코드 중복"],
      ["조직", "필수값 없음"],
      ["사원", "날짜"],
      ["사원", "값 오류"],
      ["겸직", "코드 없음"],
    ]);
  });

  it("오류 표시 파일에는 원본 내용과 함께 각 행의 오류 사유 열이 붙는다", async () => {
    const c = await setup();
    const file = await fileWith((d) => {
      d.employees[0][4] = "이사";
      d.employees[0][2] = "작년 3월";
    });
    const result = await validate(c, file);
    const annotated = await errorFile(file, result.errors);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(annotated as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("사원") as ExcelJS.Worksheet;
    // 숨긴 입사연도·고르는 사원 열(13·14열) 다음에 붙는다
    expect(ws.getCell(1, 15).value).toBe("오류");
    expect(ws.getCell(2, 1).value).toBe("E0001"); // 원본 내용 그대로
    expect(String(ws.getCell(2, 15).value).split("\n")).toEqual([
      "[입사일] 날짜 형식: 2024-03-01처럼 실제 있는 날짜로 적으세요.",
      '[직급] 코드 없음: 코드표에 없는 직급입니다("이사").',
    ]);
    expect(ws.getCell(3, 15).value).toBeNull();
    const list = wb.getWorksheet("오류 목록") as ExcelJS.Worksheet;
    expect(list.rowCount).toBe(3);

    // 고친 오류 표시 파일을 다시 올리면 "오류" 열·시트는 무시하고 통과한다
    ws.getCell(2, 3).value = "2020-03-01";
    ws.getCell(2, 6).value = "과장";
    const fixed = new Uint8Array(await wb.xlsx.writeBuffer());
    const again = await validate(c, fixed);
    expect(again.errors).toEqual([]);
    expect(again.warnings).toEqual([]);
  });

  it("템플릿에 없는 열은 저장되지 않고 경고로 보여준다", async () => {
    const c = await setup();
    const file = await makeFile(sampleData(10), (wb) => {
      const ws = wb.getWorksheet("사원") as ExcelJS.Worksheet;
      ws.getCell(1, 16).value = "메모";
      ws.getCell(2, 16).value = "비고 내용";
    });
    const result = await validate(c, file);
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([
      { sheet: "사원", row: 1, column: "메모", message: '저장하지 않은 열: "메모"' },
    ]);
    const applied = await apply(c, file);
    expect(applied.ok).toBe(true);
    const view = await c.run(async (tx) => {
      const e = await findEmployeeByEmpNo(tx, "E0001");
      return e && employeeAsOf(tx, e.id, TODAY);
    });
    expect(JSON.stringify(view)).not.toContain("비고 내용");
  });
});

describe("다. 반영", () => {
  it("검증을 통과한 파일을 반영하면 코드·조직·사원·겸직이 모두 들어가고, 이관 기준일의 조직도와 인원이 파일과 같다", async () => {
    const c = await setup();
    const result = await apply(c, await makeFile(sampleData(50)));
    expect(result.ok).toBe(true);
    expect(result.changeId).toBeTruthy();

    await c.run(async (tx) => {
      expect((await listCodes(tx)).length).toBe(17);
      const chart = await orgChartAsOf(tx, BASE_DATE);
      const byName = new Map(flattenOrgChart(chart).map((n) => [n.name, n]));
      expect(byName.size).toBe(9); // 회사 + 8개
      expect(chart.children.map((n) => n.name)).toEqual(
        expect.arrayContaining(["경영지원본부", "영업본부", "개발실", "신사업TFT"]),
      );
      expect(byName.get("인사팀")?.parentId).toBe(byName.get("경영지원본부")?.id);
      expect(byName.get("영업1팀")?.unit?.name).toBe("팀");
      expect(byName.get("신사업TFT")?.kind).toBe("temporary");
      // 사원 50명이 5개 팀에 10명씩, 휴직 1명(개발실)
      for (const team of ["인사팀", "재무팀", "영업1팀", "영업2팀", "개발실"]) {
        expect(byName.get(team)?.headcount, team).toBe(10);
      }
      expect(byName.get("개발실")?.leaveCount).toBe(1);
      expect(chart.totalHeadcount).toBe(50);
      // 팀장 직책과 겸직
      expect(byName.get("영업1팀")?.leaders.map((l) => l.name)).toEqual(["박민준"]);
      expect(byName.get("신사업TFT")?.leaders).toEqual([
        expect.objectContaining({ name: "김민준", concurrent: true }),
      ]);
      const e = await findEmployeeByEmpNo(tx, "E0007");
      const view = await employeeAsOf(tx, e?.id as string, BASE_DATE);
      expect(view).toMatchObject({
        org: { name: "재무팀" },
        grade: { name: "사원" },
        position: { name: "매니저" },
        job: { name: "인사" },
        employmentType: { name: "계약직" },
        status: "active",
      });
    });
  });

  it("반영한 사원의 입사일은 파일의 입사일이고, 기준일 이전 날짜의 조직도는 비어 있다", async () => {
    const c = await setup();
    await apply(c, await makeFile(sampleData(50)));
    await c.run(async (tx) => {
      const e = await findEmployeeByEmpNo(tx, "E0001");
      expect(e?.hireDate).toBe("2015-01-01");
      const before = await orgChartAsOf(tx, "2026-09-30");
      expect(before.children).toEqual([]);
      expect(before.totalHeadcount).toBe(0);
      expect(await migrationInfo(tx)).toMatchObject({ baseDate: BASE_DATE });
    });
  });

  it("휴직자는 기준일에 휴직 상태이고, 복직 예정일 다음 날 재직으로 바뀐다", async () => {
    const c = await setup();
    await apply(c, await makeFile(sampleData(50)));
    await c.run(async (tx) => {
      const e = await findEmployeeByEmpNo(tx, "E0050");
      const id = e?.id as string;
      expect((await employeeAsOf(tx, id, BASE_DATE))?.status).toBe("leave");
      expect((await employeeAsOf(tx, id, "2026-12-31"))?.status).toBe("leave");
      // 복직 예정일(2027-01-01)부터 재직
      expect((await employeeAsOf(tx, id, "2027-01-01"))?.status).toBe("active");
    });
  });

  it('반영은 "데이터 이관" 일괄 건 1개로 확정되고 작성자와 확정자가 기록된다', async () => {
    const c = await setup();
    await apply(c, await makeFile(sampleData(50)));
    const rows = await c.run(async (tx) =>
      (await tx.select().from(changes)).filter((ch) => ch.kind !== "system"),
    );
    expect(rows).toEqual([
      expect.objectContaining({
        kind: "migration",
        title: "데이터 이관",
        status: "confirmed",
        effectiveDate: BASE_DATE,
        createdBy: c.adminId,
        decidedBy: c.adminId,
      }),
    ]);
  });

  it("반영 중 규칙 위반이 생기면 전부 되돌려지고 아무것도 남지 않는다", async () => {
    const c = await setup();
    // 한시 조직(신사업TFT, 2027-06-30 종료)에 주 소속 사원을 둔다: 끝나는 날 인원이 남아 확정 규칙 위반
    const file = await fileWith((d) => {
      d.employees[20][3] = "신사업TFT";
    });
    const result = await apply(c, file);
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([
      expect.objectContaining({
        message: expect.stringMatching(
          /^반영 규칙: 조직이 끝나는 날\(2027-07-01\)에 주 소속 인원 1명/,
        ),
      }),
    ]);
    await expectNothing(c);
    // 같은 위반은 검증 단계에서도 미리 알려 준다
    expect((await validate(c, file)).errors[0].message).toMatch(/^반영 규칙/);
  });

  it("이미 사원이나 조직이 있는 고객사는 이관할 수 없다", async () => {
    const c = await setup();
    const file = await makeFile(sampleData(10));
    expect((await apply(c, file)).ok).toBe(true);
    const again = await apply(c, file);
    expect(again.ok).toBe(false);
    expect(again.errors[0].message).toMatch(/^이관 불가: 이미 사원이나 조직이 있는 고객사/);
  });
});

describe("라. 이벤트", () => {
  it('반영하면 사원별 입사 이벤트는 나가지 않고 "데이터 이관 완료" 이벤트 1건이 받는 모듈마다 한 번 전달된다', async () => {
    const c = await setup();
    const result = await apply(c, await makeFile(sampleData(50)));
    await deliverEvents(testDb.db, { tenantId: c.tenantId });
    await deliverEvents(testDb.db, { tenantId: c.tenantId });
    expect(received.map((e) => [e.kind, e.phase, e.subjectType])).toEqual([
      ["migration", "effective", "tenant"],
      ["migration", "effective", "tenant"],
    ]);
    expect(received[0]).toMatchObject({
      subjectId: c.tenantId,
      changeId: result.changeId,
      effectiveDate: BASE_DATE,
      payload: { employees: 50, orgs: 8 },
    });
    // 이관 뒤에 일어날 자동 종료(휴직자 복직, 겸직 종료, 한시 조직 종료)는 예정으로 남는다
    const scheduled = await c.run((tx) => listEvents(tx, { status: "scheduled" }));
    expect(scheduled.map((e) => [e.kind, e.effectiveDate]).sort()).toEqual([
      ["org", "2027-07-01"],
      ["personnel", "2027-07-01"],
      ["return", "2027-01-01"],
    ]);
  });
});

describe("마. 권한·보관", () => {
  it("시스템 관리자만 업로드·반영할 수 있다. HR 담당자, 경영진, 구성원은 거부되고 감사 로그에 남는다", async () => {
    const company = await setupAuthCompany(testDb.db);
    const file = await makeFile(sampleData(10));
    for (const user of ["hrAll", "hrSales", "exec", "a1"] as const) {
      await expect(
        company.as(user, (tx) => applyMigration(tx, { file, baseDate: BASE_DATE })),
        user,
      ).rejects.toThrow("시스템 관리자만 할 수 있습니다.");
      await expect(company.as(user, (tx) => migrationTemplate(tx))).rejects.toThrow();
    }
    const denied = await company.as("admin", (tx) =>
      listAuditLogs(tx, { action: "access.denied" }),
    );
    expect(
      denied.filter((d) => (d.detail as { attempted: string }).attempted === "migration.apply"),
    ).toHaveLength(4);
    // 시스템 관리자도 이미 데이터가 있는 고객사에는 이관할 수 없다
    const byAdmin = await company.as("admin", (tx) =>
      applyMigration(tx, { file, baseDate: BASE_DATE }),
    );
    expect(byAdmin.errors[0].message).toMatch(/^이관 불가/);
  });

  it("업로드·검증·반영이 감사 로그에 남고, 원본 파일 내용은 DB에 남지 않는다", async () => {
    const c = await setup();
    const bad = await fileWith((d) => {
      d.employees[0][4] = "이사";
    });
    await validate(c, bad);
    await validate(c, await makeFile(sampleData(50)));
    // 검증만 한 상태: 사원·조직·코드 모두 없음
    await expectNothing(c);
    const result = await apply(c, await makeFile(sampleData(50)));

    const logs = await c.asAdmin((tx) => listAuditLogs(tx, {}));
    const migration = logs.filter((l) => l.action.startsWith("migration.")).reverse();
    expect(
      migration.map((l) => [l.action, l.actorUserId, (l.detail as { errors: number }).errors]),
    ).toEqual([
      ["migration.validate", c.adminId, 1],
      ["migration.validate", c.adminId, 0],
      ["migration.apply", c.adminId, 0],
    ]);
    expect(migration[2].targetId).toBe(result.changeId);
    // 감사 로그에는 건수만 있고 사원 이름·사번은 없다
    const text = JSON.stringify(migration);
    expect(text).not.toContain("김민준");
    expect(text).not.toContain("E0001");
  });

  it("이관 데이터는 다른 고객사에서 보이지 않는다", async () => {
    const c = await setup();
    await apply(c, await makeFile(sampleData(10)));
    const other = await setup();
    await other.run(async (tx) => {
      expect(await employeesAsOf(tx, TODAY)).toEqual([]);
      expect(await listCodes(tx)).toEqual([]);
      expect(await findEmployeeByEmpNo(tx, "E0001")).toBeNull();
    });
    // 다른 고객사 시스템 관리자로 지정해도 보이지 않는다
    const cross = await withContext(
      testDb.db,
      other.tenantId,
      { kind: "user", userId: c.adminId },
      (tx) => tx.select().from(changes),
    );
    expect(cross).toEqual([]);
  });

  it("10MB를 넘거나 사원이 5,000명을 넘는 파일은 거부된다", async () => {
    const c = await setup();
    const huge = new Uint8Array(10 * 1024 * 1024 + 1);
    const tooBig = await validate(c, huge);
    expect(tooBig.errors.map((e) => e.message)).toEqual([
      "크기 제한: 파일은 10MB까지 올릴 수 있습니다.",
    ]);
    const many = await validate(c, await makeFile(sampleData(5001)));
    expect(many.ok).toBe(false);
    expect(many.errors.map((e) => e.message)).toEqual([
      "크기 제한: 사원은 5,000명까지 올릴 수 있습니다.",
    ]);
  });
});

describe("바. 성능 (참고 측정)", () => {
  it("1,000명 파일의 검증 시간과 반영 시간을 측정한다", async () => {
    const c = await setup();
    const file = await makeFile(sampleData(1000));
    let started = performance.now();
    const checked = await validate(c, file);
    const validateMs = performance.now() - started;
    started = performance.now();
    const applied = await apply(c, file);
    const applyMs = performance.now() - started;
    expect(checked.ok && applied.ok).toBe(true);
    console.log(
      `[참고] 1,000명 이관: 검증 ${(validateMs / 1000).toFixed(1)}초, 반영 ${(applyMs / 1000).toFixed(1)}초 (파일 ${Math.round(file.byteLength / 1024)}KB)`,
    );
  });
});
