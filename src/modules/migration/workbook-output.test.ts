import { inflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildHistoryTemplate } from "./history-template";
import { errorFile } from "./migrate";
import { writeWorkbook } from "./workbook-output";

type ModelSheet = ExcelJS.Worksheet & {
  dataValidations: { model: Record<string, ExcelJS.DataValidation> };
};

// 이 시험에서 만든 일반 ZIP의 XML만 읽는다. 실제 업로드 검증 코드와는 별개다.
function xmlFromZip(bytes: Buffer, name: string) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThanOrEqual(0);
  let offset = bytes.readUInt32LE(end + 16);
  const count = bytes.readUInt16LE(end + 10);
  for (let i = 0; i < count; i++) {
    expect(bytes.readUInt32LE(offset)).toBe(0x02014b50);
    const length = bytes.readUInt16LE(offset + 28);
    const entry = bytes.toString("utf8", offset + 46, offset + 46 + length);
    if (entry === name) {
      const local = bytes.readUInt32LE(offset + 42);
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      const packed = bytes.subarray(start, start + bytes.readUInt32LE(offset + 20));
      const method = bytes.readUInt16LE(offset + 10);
      expect([0, 8]).toContain(method);
      return (method === 8 ? inflateRawSync(packed) : packed).toString("utf8");
    }
    offset += 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
  }
  return undefined;
}

const validationXml = (xml: string) =>
  [...xml.matchAll(/<dataValidation\b([^>]*)>([\s\S]*?)<\/dataValidation>/g)]
    .map((match) => ({ range: /sqref="([^"]*)"/.exec(match[1])?.[1], rule: match[2] }))
    .sort((a, b) => (a.range ?? "").localeCompare(b.range ?? ""));

describe("엑셀 저장의 드롭다운 범위 묶기", () => {
  it("셀별로 펼쳐진 같은 규칙을 묶고 다시 읽어도 모든 셀의 규칙을 유지한다", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("입력");
    const list: ExcelJS.DataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"입사,발령,퇴사"'],
      showErrorMessage: true,
      error: "목록에서 고르세요.",
    };
    for (let row = 2; row <= 10001; row++) ws.getCell(row, 1).dataValidation = list;
    ws.getCell("A5").value = "발령";
    ws.getCell("A5").numFmt = "@";
    const bytes = await writeWorkbook(wb);
    expect(Object.keys((ws as ModelSheet).dataValidations.model)).toEqual(["A2:A10001"]);
    const restored = new ExcelJS.Workbook();
    await restored.xlsx.load(bytes as unknown as ArrayBuffer);
    const input = restored.getWorksheet("입력") as ExcelJS.Worksheet;
    for (const address of ["A2", "A5", "A100", "A9999", "A10001"]) {
      expect(input.getCell(address).dataValidation).toEqual(list);
    }
    expect(input.getCell("A5").value).toBe("발령");
    expect(input.getCell("A5").numFmt).toBe("@");
  });

  it("중간에 다른 규칙이 있거나 빈 구간이 있으면 넘어 묶지 않는다", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("입력");
    const first: ExcelJS.DataValidation = { type: "list", formulae: ['"가,나"'] };
    const second: ExcelJS.DataValidation = { type: "list", formulae: ['"다,라"'] };
    for (const row of [2, 3, 5, 6, 8, 9]) ws.getCell(row, 1).dataValidation = first;
    ws.getCell("A4").dataValidation = second;
    await writeWorkbook(wb);
    expect(Object.keys((ws as ModelSheet).dataValidations.model).sort()).toEqual(
      ["A2:A3", "A4", "A5:A6", "A8:A9"].sort(),
    );
  });

  it("절대 참조 목록은 묶고 상대 참조·다른 규칙은 원래 셀 주소를 유지한다", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("입력");
    const absolute: ExcelJS.DataValidation = { type: "list", formulae: ["$Z$1:$Z$3"] };
    const relative: ExcelJS.DataValidation = { type: "list", formulae: ["Z1:Z3"] };
    const mixed: ExcelJS.DataValidation = { type: "list", formulae: ["$Z1:$Z3"] };
    const custom: ExcelJS.DataValidation = { type: "custom", formulae: ["A1>0"] };
    for (const row of [2, 3]) {
      ws.getCell(row, 1).dataValidation = absolute;
      ws.getCell(row, 2).dataValidation = relative;
      ws.getCell(row, 3).dataValidation = mixed;
      ws.getCell(row, 4).dataValidation = custom;
    }
    await writeWorkbook(wb);
    expect(Object.keys((ws as ModelSheet).dataValidations.model).sort()).toEqual(
      ["A2:A3", "B2", "B3", "C2", "C3", "D2", "D3"].sort(),
    );
  });

  it("전체 행·열 상대 참조와 해석하지 않는 수식은 묶지 않는다", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("입력");
    const formulas = [
      "OFFSET(1:1,0,0,1,3)",
      "OFFSET(A:A,0,0,3,1)",
      'INDIRECT("A"&ROW())',
      '""&A1&""',
    ];
    formulas.forEach((formula, column) => {
      const rule: ExcelJS.DataValidation = { type: "list", formulae: [formula] };
      ws.getCell(2, column + 1).dataValidation = rule;
      ws.getCell(3, column + 1).dataValidation = rule;
    });
    await writeWorkbook(wb);
    expect(Object.keys((ws as ModelSheet).dataValidations.model).sort()).toEqual(
      ["A2", "A3", "B2", "B3", "C2", "C3", "D2", "D3"].sort(),
    );
  });

  it("이미 범위로 지정한 규칙과 값이 같은 별도 규칙 객체는 합치지 않는다", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("입력") as ModelSheet;
    ws.dataValidations.model["A2:A20"] = { type: "list", formulae: ['"가,나"'] };
    const model = ws.dataValidations.model;
    await writeWorkbook(wb);
    expect(ws.dataValidations.model).toBe(model);
    const other = wb.addWorksheet("별도 객체") as ModelSheet;
    other.getCell("A2").dataValidation = { type: "list", formulae: ['"가,나"'] };
    other.getCell("A3").dataValidation = { type: "list", formulae: ['"가,나"'] };
    await writeWorkbook(wb);
    expect(Object.keys(other.dataValidations.model)).toEqual(["A2", "A3"]);
  });

  it("주소 입력 순서가 뒤섞여도 규칙을 잃거나 빈 구간을 채우지 않는다", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("입력");
    const list: ExcelJS.DataValidation = { type: "list", formulae: ['"가,나"'] };
    for (const address of ["A9", "A3", "A4", "A2", "B8", "B9", "A8"]) {
      ws.getCell(address).dataValidation = list;
    }
    const bytes = await writeWorkbook(wb);
    const restored = new ExcelJS.Workbook();
    await restored.xlsx.load(bytes as unknown as ArrayBuffer);
    const input = restored.getWorksheet("입력") as ExcelJS.Worksheet;
    for (const address of ["A2", "A3", "A4", "A8", "A9", "B8", "B9"]) {
      expect(input.getCell(address).dataValidation).toEqual(list);
    }
    for (const address of ["A1", "A5", "A6", "A7", "B7", "B10"]) {
      expect(input.getCell(address).dataValidation).toBeUndefined();
    }
  });

  it("실제 오류 파일에도 드롭다운·값·수식·서식과 숨긴 시트가 남는다", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("입력");
    ws.getRow(1).values = ["조직", "계산"];
    ws.getCell("A2").value = "개발팀";
    ws.getCell("A2").numFmt = "@";
    ws.getCell("B2").value = { formula: "1+1", result: 2 };
    const list: ExcelJS.DataValidation = {
      type: "list",
      formulae: ['"개발팀,영업팀"'],
      allowBlank: true,
      showErrorMessage: true,
      errorTitle: "선택 오류",
      error: "조직을 고르세요.",
    };
    (ws as ModelSheet).dataValidations.model["A2:A10001"] = list;
    wb.addWorksheet("목록", { state: "hidden" }).getCell("A1").value = "개발팀";
    const original = new Uint8Array(await wb.xlsx.writeBuffer());
    const before = original.slice();
    const result = await errorFile(original, [
      { sheet: "입력", row: 2, column: "조직", message: "코드 없음" },
    ]);
    expect(original).toEqual(before);
    const restored = new ExcelJS.Workbook();
    await restored.xlsx.load(result as unknown as ArrayBuffer);
    const input = restored.getWorksheet("입력") as ExcelJS.Worksheet;
    expect(input.getCell("A2").value).toBe("개발팀");
    expect(input.getCell("A2").numFmt).toBe("@");
    expect(input.getCell("B2").value).toEqual({ formula: "1+1", result: 2 });
    expect(input.getCell("A2").dataValidation).toEqual(list);
    expect(input.getCell("A10001").dataValidation).toEqual(list);
    expect(input.getCell("C2").value).toBe("[조직] 코드 없음");
    expect(restored.getWorksheet("오류 목록")).toBeDefined();
    expect(restored.getWorksheet("목록")?.state).toBe("hidden");
  });

  it("실제 과거 이력 양식의 동적 목록 수식과 적용 범위가 최종 XML에도 그대로 남는다", async () => {
    const original = await buildHistoryTemplate({
      baseDate: "2026-10-01",
      codes: [],
      orgs: [{ id: "sample-org", code: "ORG0001", no: "개발팀" }],
      empNoOffsets: new Map(),
    });
    const result = await errorFile(new Uint8Array(original), [
      { sheet: "발령 이력", row: 2, column: "소속 조직", message: "코드 없음" },
    ]);
    let dynamicRules = 0;
    for (let i = 1; ; i++) {
      const name = `xl/worksheets/sheet${i}.xml`;
      const before = xmlFromZip(original, name);
      if (before === undefined) break;
      const after = xmlFromZip(result, name);
      expect(after, name).toBeDefined();
      const rules = validationXml(before);
      dynamicRules += rules.filter((rule) => rule.rule.includes("OFFSET(")).length;
      expect(validationXml(after as string), name).toEqual(rules);
    }
    expect(dynamicRules).toBeGreaterThan(0);
  });
});
