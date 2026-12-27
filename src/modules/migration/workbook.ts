import type ExcelJS from "exceljs";
import { dateValue, openWorkbook, text, unzippedSize } from "@/lib/workbook";
import { columnName } from "./column-guide";
import {
  APPOINTMENT_COLUMNS,
  CODE_BLOCKS,
  CODE_FIRST_ROW,
  CONCURRENT_COLUMNS,
  CONCURRENT_HISTORY_COLUMNS,
  type CodeKind,
  CURRENT_ORG_COLUMNS,
  EMPLOYEE_COLUMNS,
  HIDDEN_COLUMNS,
  HISTORY_CODE_DATES,
  HISTORY_SHEET,
  MAX_UNZIPPED_BYTES,
  ORG_COLUMNS,
  ORG_HISTORY_COLUMNS,
  PAST_ORG_COLUMNS,
  RETIREE_COLUMNS,
  SHEET,
} from "./sheets";

// 올린 엑셀 파일을 읽어 시트별 행으로 바꾼다. 파일은 메모리에서만 읽고 저장하지 않는다(PRD 14.4-12).

export type Issue = {
  sheet: string;
  // 엑셀 행 번호. 시트·파일 전체 문제는 null
  row: number | null;
  column: string | null;
  message: string;
};

export type Row = { row: number; cells: Record<string, ExcelJS.CellValue> };

// 오류·경고를 파일 전체 → 시트 순서 → 행 순서로 정렬한다(화면과 오류 목록 시트가 읽기 쉽게)
export function sortIssues(issues: Issue[], sheets: readonly string[]) {
  const order = (sheet: string) => (sheet === "" ? -1 : sheets.indexOf(sheet));
  return [...issues].sort((a, b) => order(a.sheet) - order(b.sheet) || (a.row ?? 0) - (b.row ?? 0));
}
export type CodeRow = {
  row: number;
  kind: CodeKind;
  code: string;
  name: string;
  leader: string;
  // 과거 이력 코드표의 사용 시작일·종료일 셀
  from?: ExcelJS.CellValue;
  to?: ExcelJS.CellValue;
};

export type ParsedFile = {
  codes: CodeRow[];
  orgs: Row[];
  employees: Row[];
  concurrents: Row[];
};

export { dateValue, text, unzippedSize };

// ignore: 템플릿이 채우는 보조 열(예: 고르는 이름). 읽지 않고 경고도 하지 않는다
export function readTable(
  ws: ExcelJS.Worksheet,
  columns: readonly string[],
  errors: Issue[],
  warnings: Issue[],
  ignore: readonly string[] = HIDDEN_COLUMNS,
): Row[] {
  const positions = new Map<string, number>();
  ws.getRow(1).eachCell((cell, col) => {
    // 머리말 칸은 열 이름·필수 여부·예시를 여러 줄로 보여준다. 첫 줄(열 이름)로 찾는다(v1.16)
    const name = columnName(text(cell.value));
    // "오류" 열은 오류 표시 파일을 고쳐 다시 올린 경우라 조용히 넘어간다
    if (!name || name === "오류" || ignore.includes(name)) return;
    if (columns.includes(name) && !positions.has(name)) positions.set(name, col);
    else
      warnings.push({
        sheet: ws.name,
        row: 1,
        column: name,
        message: `저장하지 않은 열: "${name}"`,
      });
  });
  for (const name of columns) {
    if (!positions.has(name)) {
      errors.push({
        sheet: ws.name,
        row: null,
        column: name,
        message: `열 없음: "${name}" 열이 없습니다. 템플릿의 열 이름을 바꾸거나 지우지 마세요.`,
      });
    }
  }
  const rows: Row[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const excelRow = ws.getRow(r);
    const cells: Record<string, ExcelJS.CellValue> = {};
    let filled = false;
    for (const [name, col] of positions) {
      const value = excelRow.getCell(col).value;
      cells[name] = value;
      if (text(value) !== "") filled = true;
    }
    if (filled) rows.push({ row: r, cells });
  }
  return rows;
}

export function readCodes(
  ws: ExcelJS.Worksheet,
  errors: Issue[],
  warnings: Issue[],
  dates: readonly string[] = [],
): CodeRow[] {
  const known = new Set<number>();
  const rows: CodeRow[] = [];
  const labels = new Map<string, number>();
  ws.getRow(1).eachCell((cell, col) => {
    const label = text(cell.value);
    if (label && !labels.has(label)) labels.set(label, col);
  });
  for (const block of CODE_BLOCKS) {
    const col = labels.get(block.label);
    const headers = [...(block.leader ? ["코드", "이름", "조직장"] : ["코드", "이름"]), ...dates];
    if (!col || headers.some((h, i) => columnName(text(ws.getCell(2, col + i).value)) !== h)) {
      errors.push({
        sheet: ws.name,
        row: null,
        column: block.label,
        message: `열 없음: "${block.label}" 묶음(${headers.join("·")})이 템플릿과 다릅니다.`,
      });
      continue;
    }
    headers.forEach((_, i) => {
      known.add(col + i);
    });
    for (let r = CODE_FIRST_ROW; r <= ws.rowCount; r++) {
      const code = text(ws.getCell(r, col).value);
      const name = text(ws.getCell(r, col + 1).value);
      const leader = block.leader ? text(ws.getCell(r, col + 2).value) : "";
      const at = col + (block.leader ? 3 : 2);
      const [from, to] = dates.length ? [ws.getCell(r, at).value, ws.getCell(r, at + 1).value] : [];
      if (code || name || leader || text(from ?? null) || text(to ?? null)) {
        rows.push({ row: r, kind: block.kind, code, name, leader, from, to });
      }
    }
  }
  for (const r of [1, 2]) {
    ws.getRow(r).eachCell((cell, col) => {
      const name = columnName(text(cell.value));
      if (name && name !== "오류" && !known.has(col)) {
        warnings.push({
          sheet: ws.name,
          row: r,
          column: name,
          message: `저장하지 않은 열: "${name}"`,
        });
      }
    });
  }
  return rows;
}

async function loadWorkbook(file: Uint8Array, errors: Issue[]) {
  const wb = await openWorkbook(file, MAX_UNZIPPED_BYTES / 1024 / 1024);
  if (typeof wb !== "string") return wb;
  errors.push({ sheet: "", row: null, column: null, message: wb });
  return null;
}

export async function readFile(
  file: Uint8Array,
): Promise<{ parsed: ParsedFile | null; errors: Issue[]; warnings: Issue[] }> {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const wb = await loadWorkbook(file, errors);
  if (!wb) return { parsed: null, errors, warnings };
  const sheet = (name: string) => {
    const ws = wb.getWorksheet(name);
    if (!ws) {
      errors.push({
        sheet: name,
        row: null,
        column: null,
        message: `시트 없음: "${name}" 시트가 없습니다.`,
      });
    }
    return ws;
  };
  const codesWs = sheet(SHEET.codes);
  const orgsWs = sheet(SHEET.orgs);
  const employeesWs = sheet(SHEET.employees);
  const concurrentsWs = sheet(SHEET.concurrents);
  const parsed: ParsedFile = {
    codes: codesWs ? readCodes(codesWs, errors, warnings) : [],
    orgs: orgsWs ? readTable(orgsWs, ORG_COLUMNS, errors, warnings) : [],
    employees: employeesWs ? readTable(employeesWs, EMPLOYEE_COLUMNS, errors, warnings) : [],
    concurrents: concurrentsWs
      ? readTable(concurrentsWs, CONCURRENT_COLUMNS, errors, warnings)
      : [],
  };
  return { parsed, errors, warnings };
}

// ---- 과거 이력 이관 파일(PRD 14.4-12, 0-5b) ----

export type ParsedHistory = {
  codes: CodeRow[];
  currentOrgs: Row[];
  pastOrgs: Row[];
  orgHistory: Row[];
  appointments: Row[];
  concurrents: Row[];
  retirees: Row[];
};

export async function readHistoryFile(
  file: Uint8Array,
): Promise<{ parsed: ParsedHistory | null; errors: Issue[]; warnings: Issue[] }> {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const wb = await loadWorkbook(file, errors);
  if (!wb) return { parsed: null, errors, warnings };
  const sheet = (name: string) => {
    const ws = wb.getWorksheet(name);
    if (!ws) {
      errors.push({
        sheet: name,
        row: null,
        column: null,
        message: `시트 없음: "${name}" 시트가 없습니다.`,
      });
    }
    return ws;
  };
  const table = (name: string, columns: readonly string[]) => {
    const ws = sheet(name);
    return ws ? readTable(ws, columns, errors, warnings) : [];
  };
  const codesWs = sheet(HISTORY_SHEET.codes);
  const parsed: ParsedHistory = {
    codes: codesWs ? readCodes(codesWs, errors, warnings, HISTORY_CODE_DATES) : [],
    currentOrgs: table(HISTORY_SHEET.currentOrgs, CURRENT_ORG_COLUMNS),
    pastOrgs: table(HISTORY_SHEET.pastOrgs, PAST_ORG_COLUMNS),
    orgHistory: table(HISTORY_SHEET.orgHistory, ORG_HISTORY_COLUMNS),
    retirees: table(HISTORY_SHEET.retirees, RETIREE_COLUMNS),
    appointments: table(HISTORY_SHEET.appointments, APPOINTMENT_COLUMNS),
    concurrents: table(HISTORY_SHEET.concurrents, CONCURRENT_HISTORY_COLUMNS),
  };
  return { parsed, errors, warnings };
}
