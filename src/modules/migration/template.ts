import ExcelJS from "exceljs";
import {
  CODE_BLOCKS,
  CODE_FIRST_ROW,
  CODE_MAX_ROWS,
  CONCURRENT_COLUMNS,
  EMPLOYEE_CODE_COLUMNS,
  EMPLOYEE_COLUMNS,
  MAX_EMPLOYEES,
  MAX_ORGS,
  ORG_COLUMNS,
  ORG_KIND,
  SHEET,
  STATUS,
  YES_NO,
} from "./sheets";

// 표준 이관 템플릿(PRD 14.4-12): 안내·코드표·조직·사원·겸직 시트, 코드 이름과 조직 번호 드롭다운.

const GUIDE = [
  "표준 데이터 이관 템플릿",
  "",
  "이관 기준일의 현재 상태(재직·휴직 사원)를 한 번에 올립니다. 이관 기준일은 올리는 화면에서 정합니다.",
  "퇴사자와 과거 발령 이력은 표준 이관 대상이 아닙니다(과거 이력 이관에서 따로 올립니다).",
  "",
  "작성 순서",
  "1. 코드표: 종류별로 코드와 이름을 적습니다. 같은 종류 안에서 코드와 이름이 겹치면 안 됩니다. 직책은 조직장(팀장 등)이면 '예'.",
  "2. 조직: 조직 번호는 이 파일 안에서만 쓰는 연결 번호입니다(예: 1, 2, 3). 상위 조직 번호가 비어 있으면 회사 바로 아래에 둡니다.",
  "   조직 유형은 정규 또는 한시. 종료일(마지막 날)은 한시 조직에만 넣습니다.",
  "3. 사원: 직급·직위·직책·직무·고용형태는 코드표의 이름을 고릅니다. 소속은 조직 번호로 적습니다.",
  "   재직 상태는 재직 또는 휴직. 복직 예정일은 휴직자에게만 넣습니다(선택).",
  "4. 겸직: 겸직하는 사원의 사번, 겸직 조직 번호, 겸직 조직에서의 직책(선택), 종료일(마지막 날, 선택).",
  "",
  "날짜는 엑셀 날짜 또는 2024-03-01, 2024.03.01, 2024/03/01 형식으로 적습니다.",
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
      const letter = columnLetter(col + 1);
      return `'${SHEET.codes}'!$${letter}$${CODE_FIRST_ROW}:$${letter}$${CODE_MAX_ROWS}`;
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

export function headerSheet(wb: ExcelJS.Workbook, name: string, columns: readonly string[]) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.getRow(1).values = [...columns];
  ws.getRow(1).font = { bold: true };
  columns.forEach((_, i) => {
    ws.getColumn(i + 1).width = 16;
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

  const guide = wb.addWorksheet(SHEET.guide);
  guide.getColumn(1).width = 120;
  GUIDE.forEach((line, i) => {
    guide.getCell(i + 1, 1).value = line;
  });
  guide.getCell(1, 1).font = { bold: true, size: 14 };

  const codes = wb.addWorksheet(SHEET.codes, {
    views: [{ state: "frozen", ySplit: CODE_FIRST_ROW - 1 }],
  });
  let col = 1;
  for (const block of CODE_BLOCKS) {
    const headers = block.leader ? ["코드", "이름", "조직장"] : ["코드", "이름"];
    codes.getCell(1, col).value = block.label;
    codes.getCell(1, col).font = { bold: true };
    headers.forEach((h, i) => {
      codes.getCell(2, col + i).value = h;
      codes.getCell(2, col + i).font = { bold: true };
      codes.getColumn(col + i).width = i === 1 ? 16 : 10;
    });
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

  const orgLast = MAX_ORGS + 1;
  const orgNumbers = range(`'${SHEET.orgs}'!$A$2:$A$${orgLast}`);
  const orgs = headerSheet(wb, SHEET.orgs, ORG_COLUMNS);
  orgs.getColumn(1).numFmt = "@";
  orgs.getColumn(3).numFmt = "@";
  addList(orgs, 4, orgLast, range(codeNameRange("org_unit")));
  addList(orgs, 5, orgLast, list(Object.keys(ORG_KIND)));

  const empLast = MAX_EMPLOYEES + 1;
  const employees = headerSheet(wb, SHEET.employees, EMPLOYEE_COLUMNS);
  employees.getColumn(1).numFmt = "@";
  employees.getColumn(4).numFmt = "@";
  EMPLOYEE_COLUMNS.forEach((name, i) => {
    const kind = EMPLOYEE_CODE_COLUMNS[name];
    if (kind) addList(employees, i + 1, empLast, range(codeNameRange(kind)));
  });
  addList(employees, EMPLOYEE_COLUMNS.indexOf("소속 조직 번호") + 1, empLast, orgNumbers);
  addList(employees, EMPLOYEE_COLUMNS.indexOf("재직 상태") + 1, empLast, list(Object.keys(STATUS)));

  const concurrents = headerSheet(wb, SHEET.concurrents, CONCURRENT_COLUMNS);
  concurrents.getColumn(1).numFmt = "@";
  concurrents.getColumn(2).numFmt = "@";
  addList(concurrents, 2, empLast, orgNumbers);
  addList(concurrents, 3, empLast, range(codeNameRange("duty")));

  return Buffer.from(await wb.xlsx.writeBuffer());
}
