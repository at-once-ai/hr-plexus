import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { employeesAsOf } from "@/modules/core-hr";
import { BASE_DATE, sampleHistoryFile, TODAY } from "@/test/history-fixture";
import { at, historySuite, prefixes, rowOf, S } from "@/test/history-suite";
import { errorFile } from ".";

// 과거 이력 이관 시험 나~라. 검증·시점 규칙·기준일 (docs/phase0-5b-plan.md). 공통 준비는 src/test/history-suite.ts

const { setup, validate, apply, fileWith, chart, employee, expectNoHistory } = historySuite();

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
