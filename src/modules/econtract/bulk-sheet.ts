import ExcelJS from "exceljs";
import { dateValue, openWorkbook, text } from "@/lib/workbook";
import type { BulkProblem } from "./batch-view";
import { BULK_MAX } from "./batch-view";
import { type Content, FIELD_TYPES, type Field, fillable, type Kind } from "./content";
import { ContractError } from "./terms";

// 일괄 등록 엑셀의 양식과 읽기(B1). 사번·직원 이름은 서식의 칸 이름으로 쓸 수 없는 말이라 겹치지 않는다.
const SHEET = "계약";
const PEOPLE = ["사번", "직원 이름"] as const;
const UNZIPPED_MB = 20;
export type SheetRow = {
  row: number;
  empNo: string;
  name: string;
  values: Record<string, string>;
  // 읽지 못해 이미 문제로 알린 열. 같은 칸을 두 번 알리지 않는다.
  unread: Set<string>;
};

const HEAD = { required: "FFFFE4C7", optional: "FFE8EEF7" };
const letter = (n: number): string =>
  n > 26
    ? letter(Math.floor((n - 1) / 26)) + letter(((n - 1) % 26) + 1)
    : String.fromCharCode(64 + n);

export async function bulkTemplate(name: string, content: Content, kind?: Kind): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(SHEET, { views: [{ state: "frozen", xSplit: 2, ySplit: 1 }] });
  const fields = fillable(content, kind);
  const rules = (
    ws as unknown as {
      dataValidations: { add(range: string, validation: ExcelJS.DataValidation): void };
    }
  ).dataValidations;
  const header = (at: number, label: string, required: boolean) => {
    const cell = ws.getCell(1, at);
    cell.value = label;
    cell.font = { bold: true };
    cell.alignment = { wrapText: true, vertical: "top" };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: required ? HEAD.required : HEAD.optional },
    };
  };
  PEOPLE.forEach((label, i) => {
    header(i + 1, label, true);
    ws.getColumn(i + 1).width = 14;
    // 0으로 시작하는 사번이 숫자로 바뀌지 않게 글자 칸으로 둔다.
    ws.getColumn(i + 1).numFmt = "@";
  });
  fields.forEach((field, i) => {
    const at = i + PEOPLE.length + 1;
    header(at, field.name, field.required);
    const column = ws.getColumn(at);
    column.width = field.type === "long" ? 36 : 18;
    column.numFmt = field.type === "date" ? "yyyy-mm-dd" : field.type === "money" ? "#,##0" : "@";
    const list = field.options?.join(",") ?? "";
    // 엑셀 목록은 255자까지이고 쉼표로 나누므로, 담을 수 없으면 작성 방법의 설명만 쓴다.
    if (list && list.length <= 250 && !field.options?.some((o) => /[,"]/.test(o)))
      rules.add(`${letter(at)}2:${letter(at)}${BULK_MAX + 1}`, {
        type: "list",
        allowBlank: true,
        formulae: [`"${list}"`],
      });
  });
  const help = wb.addWorksheet("작성 방법");
  help.getColumn(1).width = 26;
  help.getColumn(2).width = 90;
  help.addRows([
    ["서식", name],
    ["한 줄에 한 명", `"${SHEET}" 시트의 2행부터 적습니다. 한 번에 ${BULK_MAX}명까지입니다.`],
    ["주황색 열", "꼭 있어야 하는 내용입니다. 파란색 열은 비워도 됩니다."],
    [
      "비운 칸",
      "등록 화면의 '모두 같은 내용'에 적은 값이 들어갑니다. 금액 칸은 비워 둘 수 없습니다.",
    ],
    ["하지 말아야 할 것", "열 이름을 바꾸거나 열을 더하거나 칸을 합치지 마세요."],
    [],
    ["열", "넣는 내용"],
    ["사번", "인사 정보에 있는 사번. 직원 이름과 함께 확인합니다."],
    ["직원 이름", "인사 정보에 있는 이름과 똑같이 적습니다."],
    ...fields.map((f) => [f.name, describe(f)]),
  ]);
  help.eachRow((row) => {
    row.getCell(1).font = { bold: true };
    row.alignment = { wrapText: true, vertical: "top" };
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const describe = (f: Field) =>
  [
    FIELD_TYPES[f.type],
    f.required ? "필수" : "선택",
    f.type === "date" && "예: 2027-01-04",
    f.type === "money" && "숫자만. 예: 3000000",
    f.options && `다음 중 하나: ${f.options.join(" / ")}`,
    f.after && `${f.after}보다 앞설 수 없음`,
    f.hint,
  ]
    .filter(Boolean)
    .join(" · ");

const resultOf = (value: ExcelJS.CellValue): ExcelJS.CellValue =>
  value && typeof value === "object" && ("formula" in value || "sharedFormula" in value)
    ? ((value as { result?: ExcelJS.CellValue }).result ?? null)
    : value;
// 셀 하나를 서식의 칸 값으로 바꾼다. 읽을 수 없으면 까닭을 던진다.
function cellText(cell: ExcelJS.Cell, field?: Field): string {
  if (cell.isMerged) throw new Error("합친 칸은 쓸 수 없습니다. 칸을 나눠 사람마다 적으세요.");
  const value = resultOf(cell.value);
  if (value && typeof value === "object" && "error" in value)
    throw new Error("수식 오류가 있습니다. 값으로 고쳐 적으세요.");
  // 시각·비율처럼 보이는 모양과 저장된 값이 다른 칸은 잘못된 내용이 조용히 들어가므로 받지 않는다.
  const format = cell.numFmt ?? "General";
  if (
    typeof value === "boolean" ||
    (value instanceof Date && field?.type !== "date") ||
    (typeof value === "number" &&
      (field?.type === "money"
        ? format.includes("%")
        : !(/^(General|@)$/i.test(format) || (format === "0" && Number.isInteger(value)))))
  )
    throw new Error(
      "엑셀에 보이는 모양과 저장된 값이 다릅니다. 셀 서식을 텍스트로 바꿔 다시 적으세요.",
    );
  const shown = text(value);
  if (!shown && cell.value !== value)
    throw new Error("수식의 결과를 읽을 수 없습니다. 값으로 붙여 넣으세요.");
  if (field?.type === "date") {
    const date = dateValue(value);
    if (date === undefined) throw new Error("2027-01-04처럼 실제 날짜로 입력하세요.");
    return date ?? "";
  }
  if (field?.type === "money" && /^\d{1,3}(,\d{3})+원?$|^\d+원$/.test(shown))
    return shown.replace(/\D/g, "");
  // 엑셀은 줄바꿈을 여러 방식으로 저장한다.
  return shown.replace(/\r\n?|_x000D_\n?/g, "\n");
}

export async function readBulkSheet(file: Uint8Array, content: Content, kind?: Kind) {
  const wb = await openWorkbook(file, UNZIPPED_MB);
  if (typeof wb === "string") throw new ContractError("INPUT", wb);
  const ws = wb.getWorksheet(SHEET);
  if (!ws)
    throw new ContractError(
      "INPUT",
      `"${SHEET}" 시트가 없습니다. 이 서식의 양식을 내려받아 적으세요.`,
    );
  const fields = fillable(content, kind);
  const expected: string[] = [...PEOPLE, ...fields.map((f) => f.name)];
  const at = new Map<string, number>();
  const wrong: string[] = [];
  ws.getRow(1).eachCell((cell, column) => {
    const label = text(cell.value);
    if (!label) return;
    if (!expected.includes(label) || at.has(label)) wrong.push(label.slice(0, 40));
    else at.set(label, column);
  });
  const hidden = [...at]
    .filter(([, column]) => ws.getColumn(column).hidden)
    .map(([label]) => label);
  if (hidden.length)
    throw new ContractError("INPUT", `숨긴 열을 펼친 뒤 다시 올리세요: ${hidden.join(", ")}`);
  const missing = expected.filter((label) => !at.has(label));
  if (missing.length || wrong.length)
    throw new ContractError(
      "INPUT",
      [
        "엑셀의 열이 이 서식과 다릅니다. 이 서식의 양식을 다시 내려받아 적으세요.",
        missing.length && `없는 열: ${missing.join(", ")}`,
        wrong.length && `서식에 없거나 겹친 열: ${wrong.slice(0, 10).join(", ")}`,
      ]
        .filter(Boolean)
        .join(" "),
    );
  const rows: SheetRow[] = [];
  const problems: BulkProblem[] = [];
  let count = 0;
  let formulas = 0;
  ws.eachRow({ includeEmpty: false }, (line, row) => {
    if (row === 1 || count > BULK_MAX) return;
    const cell = (label: string) => line.getCell(at.get(label) as number);
    const written = expected.map((label) => cell(label).value);
    if (!written.some((value) => text(value) !== "")) {
      // 수식을 아래로 끌어 둔 남은 행이거나, 결과가 저장되지 않은 행이다. 조용히 빼지 않고 알린다.
      if (written.some((value) => resultOf(value) !== value) && ++formulas <= 50)
        problems.push({
          row,
          column: null,
          message:
            "수식만 있는 행입니다. 등록할 사람이 아니면 행을 지우고, 맞으면 값으로 붙여 넣으세요.",
        });
      return;
    }
    count++;
    if (line.hidden)
      problems.push({
        row,
        column: null,
        message: "숨긴 행에 내용이 있습니다. 필터를 풀고 등록하지 않을 사람은 행을 지우세요.",
      });
    const unread = new Set<string>();
    const read = (label: string, field?: Field) => {
      try {
        return cellText(cell(label), field);
      } catch (error) {
        problems.push({ row, column: label, message: (error as Error).message });
        unread.add(label);
        return "";
      }
    };
    rows.push({
      row,
      empNo: read("사번"),
      name: read("직원 이름"),
      values: Object.fromEntries(fields.map((f) => [f.name, read(f.name, f)])),
      unread,
    });
  });
  if (count > BULK_MAX)
    throw new ContractError("INPUT", `한 번에 ${BULK_MAX}명까지 올릴 수 있습니다. 나눠 올리세요.`);
  if (!count && !problems.length)
    throw new ContractError("INPUT", "2행부터 직원을 한 줄에 한 명씩 적으세요.");
  return { rows, problems };
}
