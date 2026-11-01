import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { flattenOrgChart, orgChartAsOf } from "@/modules/core-hr";
import { BASE_DATE, sampleHistoryFile } from "@/test/history-fixture";
import { at, historySuite, prefixes, rowOf, S } from "@/test/history-suite";
import { historyTemplate } from ".";

// 과거 이력 이관 시험 가. 템플릿·고르기 (docs/phase0-5b-plan.md). 공통 준비는 src/test/history-suite.ts

const { setup, validate, apply, fileWith, employee, expectNoHistory } = historySuite();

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
