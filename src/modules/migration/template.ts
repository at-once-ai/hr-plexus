import ExcelJS from "exceljs";
import { CODE_PREFIX } from "@/modules/core-hr";
import {
  AUTO_CELL_FILL,
  AUTO_NUMBER_LINES,
  CODE_GUIDE,
  type ColumnGuide,
  codeHeaderGuide,
  GUIDES,
  headerText,
  LEGEND,
  NEED_FILL,
  type Need,
} from "./column-guide";
import { codeShowFormula, filledRange, lookupFormula, pathFormula } from "./org-labels";
import {
  CODE_BLOCKS,
  CODE_FIRST_ROW,
  CODE_MAX_ROWS,
  CODE_SHOW_COLUMN,
  CONCURRENT_COLUMNS,
  EMPLOYEE_CODE_COLUMNS,
  EMPLOYEE_COLUMNS,
  LABEL_COLUMN,
  MAX_EMPLOYEES,
  MAX_ORGS,
  ORG_COLUMNS,
  ORG_KIND,
  PERSON_COLUMN,
  SHEET,
  STATUS,
  YEAR_COLUMN,
  YES_NO,
} from "./sheets";

// 표준 이관 템플릿(PRD 14.4-12): 안내·코드표·조직·사원·겸직 시트. 코드는 이름을, 조직은 전체 경로를
// 드롭다운으로 고르고, 고른 조직 옆 칸에 VLOOKUP으로 조직 코드가 나타난다(v1.15).

const GUIDE = [
  "표준 데이터 이관 템플릿",
  "",
  "이관 기준일의 현재 상태(재직·휴직 사원)를 한 번에 올립니다. 이관 기준일은 올리는 화면에서 정합니다.",
  "퇴사자와 과거 발령 이력은 표준 이관 대상이 아닙니다(과거 이력 이관에서 따로 올립니다).",
  "",
  "작성 순서(각 시트 머리말 칸의 [필수]·[선택]·[자동]과 예시를 함께 보세요)",
  "1. 코드표: 종류별로 코드와 이름을 적습니다. 같은 종류 안에서 코드와 이름이 겹치면 안 됩니다. 직책은 조직장(팀장 등)이면 '예'.",
  "2. 조직: 조직 코드는 기본적으로 비워 두세요(올릴 때 ORG0001부터 자동으로 붙습니다). 따로 쓰는 관리 코드가 있을 때만 적습니다.",
  "   조직 이름을 적고, 상위 조직은 드롭다운에서 고릅니다(비우면 회사 바로 아래). 상위 조직부터 위쪽 행에 적으면 고르기 쉽습니다.",
  "   드롭다운에는 모든 조직이 회사 아래 전체 경로로 나옵니다(예: 개발본부, 개발본부 > 기획팀).",
  "   조직 유형은 정규 또는 한시. 종료일(마지막 날)은 한시 조직에만 넣습니다.",
  "3. 사원: 소속 조직, 직급·직위·직책·직무·고용형태는 드롭다운에서 고릅니다.",
  "   회색 '…조직 코드' 칸은 고른 조직의 코드가 자동으로 보이는 칸입니다(수식, 고치지 마세요). 코드를 비운 조직은 '자동 부여'로 보입니다.",
  "   재직 상태는 재직 또는 휴직. 복직 예정일은 휴직자에게만 넣습니다(선택).",
  "4. 겸직: 겸직하는 사원의 사번, 겸직 조직, 겸직 조직에서의 직책(선택), 종료일(마지막 날, 선택).",
  "",
  "날짜 칸은 날짜 서식입니다. 2024-03-01처럼 적습니다(2024.03.01, 2024/03/01도 받습니다).",
  "주민등록번호, 연락처 같은 열은 추가하지 마세요. 템플릿에 없는 열은 저장하지 않습니다.",
  "오류가 하나라도 있으면 아무것도 반영하지 않습니다. 오류 표시 파일을 내려받아 고친 뒤 파일 전체를 다시 올리세요.",
];

export const columnLetter = (n: number) => {
  let s = "";
  for (let i = n; i > 0; i = Math.floor((i - 1) / 26))
    s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};

// 코드표에서 종류별 이름 열의 위치
// extra: 과거 이력 코드표처럼 묶음마다 뒤에 붙은 열 수
export function codeNameRange(kind: string, extra = 0) {
  let col = 1;
  for (const block of CODE_BLOCKS) {
    if (block.kind === kind) {
      return filledRange(SHEET.codes, columnLetter(col + 1), CODE_FIRST_ROW, CODE_MAX_ROWS);
    }
    col += (block.leader ? 3 : 2) + extra;
  }
  throw new Error(`알 수 없는 코드 종류: ${kind}`);
}

// 범위 드롭다운(실행 시에는 있으나 exceljs 타입 정의에 빠져 있음)
export type RangeValidations = { add(range: string, validation: ExcelJS.DataValidation): void };
export const validations = (ws: ExcelJS.Worksheet) =>
  (ws as unknown as { dataValidations: RangeValidations }).dataValidations;

export const list = (values: readonly string[]) => [`"${values.join(",")}"`];
export const range = (formula: string) => [formula];

export const DATE_FORMAT = "yyyy-mm-dd";

// 날짜 칸은 날짜 서식(PRD 14.4-12 v1.14)
export function dateColumns(ws: ExcelJS.Worksheet, columns: readonly string[], names: string[]) {
  for (const name of names) {
    const col = ws.getColumn(columns.indexOf(name) + 1);
    col.numFmt = DATE_FORMAT;
    col.width = 13;
  }
}

// 수식으로 채우는 칸(고른 조직의 코드 등): 회색 글씨, 머리말에 설명 메모
export function formulaColumn(
  ws: ExcelJS.Worksheet,
  columns: readonly string[],
  name: string,
  lastRow: number,
  formula: (row: number) => string,
) {
  const col = columns.indexOf(name) + 1;
  ws.getCell(1, col).note = "자동으로 채워지는 칸입니다(수식). 고치지 마세요.";
  for (let r = 2; r <= lastRow; r++) {
    const cell = ws.getCell(r, col);
    cell.value = { formula: formula(r) };
    cell.font = { color: { argb: "FF6B7280" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AUTO_CELL_FILL } };
  }
}

// 머리말 칸: 열 이름, 필수·선택·자동, 짧은 예시를 세 줄로 보여주고 칸 색으로 구분한다(v1.16)
export function styleHeader(cell: ExcelJS.Cell, column: string, guide?: [Need, string]) {
  cell.value = headerText(column, guide);
  cell.font = { bold: true, size: 9 };
  cell.alignment = { wrapText: true, vertical: "top" };
  if (guide) {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NEED_FILL[guide[0]] } };
  }
}

// 사번 칸: 입사일을 적으면 "입사연도 + 그 해 순번"이 보이는 수식(v1.17). 직접 적으면 그 값을 쓴다.
// 순번은 같은 해 행 중 입사일이 더 빠른 행 수 + 입사일이 같은 위쪽 행 수 + 1(입사일 순서, v1.18).
// 숨긴 "입사연도" 열로 같은 해를 가린다. base: 해마다 이미 쓴 가장 큰 순번이 있는 숨긴 시트
export function empNoColumn(
  ws: ExcelJS.Worksheet,
  columns: readonly string[],
  lastRow: number,
  base?: string,
) {
  const no = columnLetter(columns.indexOf("사번") + 1);
  const name = columnLetter(columns.indexOf("이름") + 1);
  const hire = columnLetter(columns.indexOf("입사일") + 1);
  const year = columnLetter(columns.length + 1);
  const person = columnLetter(columns.length + 2);
  styleHeader(ws.getCell(`${year}1`), YEAR_COLUMN);
  styleHeader(ws.getCell(`${person}1`), PERSON_COLUMN);
  ws.getColumn(year).hidden = true;
  ws.getColumn(person).hidden = true;
  const offset = (r: number) =>
    base ? `IFERROR(VLOOKUP(${year}${r},'${base}'!$A:$B,2,FALSE),0)+` : "";
  const years = `$${year}$2:$${year}$${lastRow}`;
  const hires = `$${hire}$2:$${hire}$${lastRow}`;
  for (let r = 2; r <= lastRow; r++) {
    ws.getCell(`${year}${r}`).value = {
      formula: `IF(${hire}${r}="","",IFERROR(YEAR(${hire}${r}),""))`,
    };
    const earlier = `COUNTIFS(${years},${year}${r},${hires},"<"&${hire}${r})`;
    const sameDayAbove = `COUNTIFS($${year}$2:${year}${r},${year}${r},$${hire}$2:${hire}${r},${hire}${r})`;
    ws.getCell(`${no}${r}`).value = {
      formula: `IF(${year}${r}="","",${year}${r}&TEXT(${offset(r)}${earlier}+${sameDayAbove},"0000"))`,
    };
    ws.getCell(`${person}${r}`).value = {
      formula: `IF(OR(${no}${r}="",${name}${r}=""),"",${no}${r}&" "&${name}${r})`,
    };
  }
  // 다른 시트의 사원 드롭다운이 가리킬 범위
  return filledRange(ws.name, person, 2, lastRow);
}

export function headerSheet(
  wb: ExcelJS.Workbook,
  name: string,
  columns: readonly string[],
  guide: ColumnGuide = {},
) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  columns.forEach((column, i) => {
    styleHeader(ws.getCell(1, i + 1), column, guide[column]);
    ws.getColumn(i + 1).width = 20;
  });
  ws.getRow(1).height = 42;
  return ws;
}

// 안내 시트: 제목, 열 머리말 색 구분 설명, 안내 문구
export function guideSheet(wb: ExcelJS.Workbook, name: string, lines: string[]) {
  const ws = wb.addWorksheet(name);
  ws.getColumn(1).width = 14;
  ws.getColumn(2).width = 120;
  ws.getCell(1, 1).value = lines[0];
  ws.getCell(1, 1).font = { bold: true, size: 12 };
  ws.getCell(3, 1).value = "열 머리말 색";
  ws.getCell(3, 1).font = { bold: true };
  LEGEND.forEach(([need, text], i) => {
    const cell = ws.getCell(4 + i, 1);
    cell.value = need;
    cell.font = { bold: true, size: 9 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NEED_FILL[need] } };
    ws.getCell(4 + i, 2).value = text;
    ws.getCell(4 + i, 2).font = { size: 9 };
  });
  ws.getCell(3, 1).font = { bold: true, size: 9 };
  ws.getCell(7, 2).value = "머리말 칸에는 열 이름, 필수·선택·자동, 짧은 예시가 함께 있습니다.";
  ws.getCell(7, 2).font = { size: 9 };
  [...AUTO_NUMBER_LINES, "", ...lines.slice(1)].forEach((line, i) => {
    const cell = ws.getCell(9 + i, 1);
    cell.value = line;
    cell.font = { size: 9, bold: i === 0 };
  });
  return ws;
}

// strict=false면 목록에 없는 값도 적을 수 있다(예: 직책 "해제")
export function addList(
  ws: ExcelJS.Worksheet,
  column: number,
  lastRow: number,
  formulae: string[],
  strict = true,
) {
  const letter = columnLetter(column);
  validations(ws).add(`${letter}2:${letter}${lastRow}`, {
    type: "list",
    allowBlank: true,
    formulae,
    showErrorMessage: strict,
    errorTitle: "목록에 없는 값",
    error: "목록에서 고르세요.",
  });
}

export async function buildTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();

  guideSheet(wb, SHEET.guide, GUIDE);

  const codes = wb.addWorksheet(SHEET.codes, {
    views: [{ state: "frozen", ySplit: CODE_FIRST_ROW - 1 }],
  });
  let col = 1;
  for (const block of CODE_BLOCKS) {
    const headers = block.leader ? ["코드", "이름", "조직장"] : ["코드", "이름"];
    codes.getCell(1, col).value = block.label;
    codes.getCell(1, col).font = { bold: true };
    headers.forEach((h, i) => {
      const { prefix, english } = CODE_PREFIX[block.kind];
      styleHeader(
        codes.getCell(2, col + i),
        h,
        h === "코드" ? codeHeaderGuide(prefix, english) : CODE_GUIDE[h],
      );
      codes.getColumn(col + i).width = i === 1 ? 16 : 14;
    });
    codes.getRow(2).height = 42;
    codes.getColumn(col).numFmt = "@";
    if (block.leader) {
      const letter = columnLetter(col + 2);
      validations(codes).add(`${letter}${CODE_FIRST_ROW}:${letter}${CODE_MAX_ROWS}`, {
        type: "list",
        allowBlank: true,
        formulae: list(YES_NO),
      });
    }
    col += headers.length;
  }

  // 조직: 숨긴 "고르는 이름"(전체 경로)과 "코드 표시" 열을 수식으로 만들고, 드롭다운과 VLOOKUP이 가리킨다
  const orgLast = MAX_ORGS + 1;
  const orgColumns = [...ORG_COLUMNS, LABEL_COLUMN, CODE_SHOW_COLUMN];
  const orgs = headerSheet(wb, SHEET.orgs, orgColumns, GUIDES[SHEET.orgs]);
  const letter = (name: string) => columnLetter(orgColumns.indexOf(name) + 1);
  const [codeCol, nameCol, parentCol] = ["조직 코드", "조직 이름", "상위 조직"].map(letter);
  const labelCol = letter(LABEL_COLUMN);
  const showCol = letter(CODE_SHOW_COLUMN);
  for (let r = 2; r <= orgLast; r++) {
    orgs.getCell(`${labelCol}${r}`).value = { formula: pathFormula(nameCol, parentCol, r) };
    orgs.getCell(`${showCol}${r}`).value = { formula: codeShowFormula(codeCol, labelCol, r) };
  }
  orgs.getColumn(labelCol).hidden = true;
  orgs.getColumn(showCol).hidden = true;
  orgs.getColumn(codeCol).numFmt = "@";
  orgs.getCell(`${codeCol}1`).note =
    "기본적으로 비워 두세요. 올릴 때 ORG0001부터 자동으로 붙습니다. 따로 쓰는 관리 코드가 있을 때만 적습니다(영문·숫자·하이픈 50자).";
  const orgNames = range(filledRange(SHEET.orgs, labelCol, 2, orgLast));
  const codeTable = `'${SHEET.orgs}'!$${labelCol}$2:$${showCol}$${orgLast}`;
  const codeOf = (ref: string) => (r: number) => lookupFormula(`${ref}${r}`, codeTable, 2);
  addList(orgs, ORG_COLUMNS.indexOf("상위 조직") + 1, orgLast, orgNames);
  formulaColumn(orgs, ORG_COLUMNS, "상위 조직 코드", orgLast, codeOf(parentCol));
  addList(orgs, ORG_COLUMNS.indexOf("조직 단위") + 1, orgLast, range(codeNameRange("org_unit")));
  addList(orgs, ORG_COLUMNS.indexOf("조직 유형") + 1, orgLast, list(Object.keys(ORG_KIND)));
  dateColumns(orgs, ORG_COLUMNS, ["종료일"]);

  const empLast = MAX_EMPLOYEES + 1;
  const employees = headerSheet(wb, SHEET.employees, EMPLOYEE_COLUMNS, GUIDES[SHEET.employees]);
  employees.getColumn(1).numFmt = "@";
  // 이관은 비어 있는 고객사만 하므로 그 해 순번은 1부터
  const persons = range(empNoColumn(employees, EMPLOYEE_COLUMNS, empLast));
  EMPLOYEE_COLUMNS.forEach((name, i) => {
    const kind = EMPLOYEE_CODE_COLUMNS[name];
    if (kind) addList(employees, i + 1, empLast, range(codeNameRange(kind)));
  });
  const homeCol = EMPLOYEE_COLUMNS.indexOf("소속 조직") + 1;
  addList(employees, homeCol, empLast, orgNames);
  formulaColumn(
    employees,
    EMPLOYEE_COLUMNS,
    "소속 조직 코드",
    empLast,
    codeOf(columnLetter(homeCol)),
  );
  addList(employees, EMPLOYEE_COLUMNS.indexOf("재직 상태") + 1, empLast, list(Object.keys(STATUS)));
  dateColumns(employees, EMPLOYEE_COLUMNS, ["입사일", "복직 예정일"]);

  const concurrents = headerSheet(
    wb,
    SHEET.concurrents,
    CONCURRENT_COLUMNS,
    GUIDES[SHEET.concurrents],
  );
  concurrents.getColumn(1).numFmt = "@";
  // 사원은 "사번 이름"으로 고른다(사번만 적어도 됨)
  addList(concurrents, 1, empLast, persons, false);
  addList(concurrents, 2, empLast, orgNames);
  formulaColumn(concurrents, CONCURRENT_COLUMNS, "겸직 조직 코드", empLast, codeOf("B"));
  addList(
    concurrents,
    CONCURRENT_COLUMNS.indexOf("직책") + 1,
    empLast,
    range(codeNameRange("duty")),
  );
  dateColumns(concurrents, CONCURRENT_COLUMNS, ["종료일"]);

  // 수식(고르는 이름)을 파일을 열 때 계산한다
  wb.calcProperties = { fullCalcOnLoad: true };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
