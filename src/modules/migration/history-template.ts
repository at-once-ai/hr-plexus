import ExcelJS from "exceljs";
import { CODE_PREFIX } from "@/modules/core-hr";
import { CODE_GUIDE, codeHeaderGuide, HISTORY_GUIDES } from "./column-guide";
import {
  CURRENT,
  codeShowFormula,
  filledRange,
  lookupFormula,
  PAST,
  pastLabelFormula,
  pastPathFormula,
} from "./org-labels";
import {
  APPOINTMENT_COLUMNS,
  APPOINTMENT_KIND,
  CODE_BLOCKS,
  CODE_FIRST_ROW,
  CODE_MAX_ROWS,
  CODE_SHOW_COLUMN,
  CONCURRENT_HISTORY_COLUMNS,
  type CodeKind,
  CURRENT_ORG_COLUMNS,
  DUTY_RELEASE,
  EMPLOYEE_CODE_COLUMNS,
  HISTORY_CODE_DATES,
  HISTORY_SHEET,
  LABEL_COLUMN,
  MAX_APPOINTMENTS,
  MAX_PAST_ORGS,
  MAX_RETIREES,
  ORG_ACTION,
  ORG_HISTORY_COLUMNS,
  ORG_SIDE,
  PAST_ORG_COLUMNS,
  PATH_COLUMN,
  RETIREE_COLUMNS,
  YES_NO,
} from "./sheets";
import {
  addList,
  codeNameRange,
  columnLetter,
  DATE_FORMAT,
  dateColumns,
  empNoColumn,
  formulaColumn,
  guideSheet,
  headerSheet,
  list,
  range,
  styleHeader,
  validations,
} from "./template";

// 과거 이력 이관 템플릿(PRD 14.4-12, 0-5b). 고객사마다 만든다: 지금 코드표와 기준일의 조직을 미리 채운다.
// 조직은 회사 아래 전체 경로로 고른다(v1.15): 현재 조직은 기준일 경로, 과거 조직은 "[과거] 경로".
// 두 목록을 숨긴 "조직 목록" 시트(고르는 이름, 조직 코드, 현재/과거)에 모아 드롭다운과 VLOOKUP이 가리킨다.

// 시트별 열 안내(필수·선택·자동, 예시)
const G = {
  currentOrgs: HISTORY_GUIDES[HISTORY_SHEET.currentOrgs],
  pastOrgs: HISTORY_GUIDES[HISTORY_SHEET.pastOrgs],
  orgHistory: HISTORY_GUIDES[HISTORY_SHEET.orgHistory],
  retirees: HISTORY_GUIDES[HISTORY_SHEET.retirees],
  appointments: HISTORY_GUIDES[HISTORY_SHEET.appointments],
  concurrents: HISTORY_GUIDES[HISTORY_SHEET.concurrents],
};

// 수식 칸(조직 코드·현재/과거)을 미리 채워 두는 행 수. 더 필요하면 위 칸을 아래로 복사한다(파일 크기 때문)
const FORMULA_ROWS = { past: 1000, orgHistory: 2000, appointments: 10000, concurrents: 5000 };

export type TemplateCode = {
  kind: CodeKind;
  code: string;
  name: string;
  isLeader: boolean;
  validFrom: string | null;
  validTo: string | null;
};
// no: 고르는 이름(기준일의 회사 아래 전체 경로), code: 조직 코드
export type TemplateOrg = { no: string; code: string; id: string };

const GUIDE = (baseDate: string) => [
  "과거 이력 이관 템플릿",
  "",
  `표준 이관 기준일(${baseDate}) 전날까지의 조직·발령 이력과 퇴사자를 올립니다. 기준일 상태는 바뀌지 않습니다.`,
  "과거 이력은 표준 제공 범위가 아니며, 이 데이터로 생긴 문제는 운영사 책임이 아니고 대응은 별도 유지보수비가 발생합니다.",
  "자세한 설명과 자주 나는 오류는 이관 화면의 '이관 가이드'를 보세요.",
  "",
  "조직 고르기",
  "- 조직 칸은 드롭다운에서 고릅니다. 지금 있는 조직은 기준일의 전체 경로(예: 개발본부 > 기획팀), 없어진 조직은 '[과거] 경로'(예: [과거] 개발본부 > 모바일팀)로 나옵니다.",
  "- 고른 조직 옆 회색 칸에 조직 코드와 현재/과거가 자동으로 보입니다(수식, 고치지 마세요). 코드를 비운 과거 조직은 '자동 부여'로 보입니다.",
  "- 지금 조직의 이름이 예전과 달랐어도 지금 경로로 고릅니다. 예전 이름은 조직 이력의 신설·변경 행에 적으면 그 날 조직도에 예전 이름으로 나옵니다.",
  "- 회색 칸 수식은 발령 이력 10,000행, 겸직 이력 5,000행, 조직 이력 2,000행까지 들어 있습니다. 더 필요하면 위 칸을 아래로 복사하세요.",
  "",
  "작성 순서(각 시트 머리말 칸의 [필수]·[선택]·[자동]과 예시를 함께 보세요)",
  "1. 코드표: 지금 코드가 채워져 있습니다(고치지 마세요). 과거에만 쓰던 코드를 아래에 더하고 사용 종료일(마지막 날)을 꼭 적습니다.",
  "   과거 코드 이름은 지금 코드 이름과 달라야 합니다(예: 대리(구)). 사용 시작일을 비우면 처음부터 쓴 것으로 봅니다.",
  "2. 현재 조직: 기준일의 조직 코드와 경로입니다. 고치지 마세요.",
  "3. 과거 조직: 기준일 전에 없어진 조직의 이름, 신설일, 폐지일, 상위 조직, 조직 단위를 적습니다. 상위 조직부터 위쪽 행에 적으면 고르기 쉽습니다.",
  "   조직 코드는 기본적으로 비워 두세요(자동으로 붙습니다). 따로 쓰던 관리 코드가 있을 때만 적습니다.",
  "   폐지일은 조직이 없어진 날입니다. 그날 그 조직에 주 소속 인원이나 하위 조직이 남아 있으면 안 됩니다.",
  "4. 조직 이력: 지금 조직을 과거에도 쓰려면 '신설' 행에 생긴 날과 그때 이름을 적습니다. 이름·상위 조직·조직 단위가 바뀐 날은 '변경' 행에 바뀐 칸만 적습니다.",
  "5. 퇴사자: 기준일 전에 퇴사한 사람의 사번, 이름, 입사일. 퇴사 후 다시 입사한 사람의 이전 재직 기간은 다른 사번으로 적습니다.",
  "6. 발령 이력: 한 행은 사원 1명·효력일 1개입니다. 구분은 입사·발령·휴직·복직·퇴사이고 바뀐 칸만 채웁니다.",
  "   사원마다 '입사' 행이 가장 먼저 오고, 효력일은 입사일과 같아야 합니다. 입사 행에는 소속과 고용형태가 꼭 있어야 합니다.",
  `   소속을 바꾸면서 직책을 비우면 직책이 해제됩니다. 소속은 그대로 두고 직책만 없애려면 직책 칸에 '${DUTY_RELEASE}'라고 적습니다.`,
  "   퇴사자는 마지막에 '퇴사' 행이 있어야 하고, 재직자에게는 퇴사 행을 넣지 않습니다. 기준일에도 이어지는 휴직은 복직 행 없이 둡니다.",
  "7. 겸직 이력: 사번, 겸직 조직, 직책(선택), 시작일, 종료일(마지막 날). 기준일에도 이어지는 겸직은 종료일을 비웁니다.",
  "",
  `날짜 칸은 날짜 서식입니다. 2024-03-01처럼 ${baseDate} 전날까지 적습니다(1950-01-01 이후).`,
  "주민등록번호, 연락처 같은 열은 추가하지 마세요. 템플릿에 없는 열은 저장하지 않습니다.",
  "오류가 하나라도 있으면 아무것도 반영하지 않습니다. 오류 표시 파일을 내려받아 고친 뒤 파일 전체를 다시 올리세요.",
];

export async function buildHistoryTemplate(input: {
  baseDate: string;
  codes: TemplateCode[];
  orgs: TemplateOrg[];
  // 입사연도별로 이미 쓴 가장 큰 사번 순번(자동 사번이 그 다음부터)
  empNoOffsets: Map<number, number>;
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const extra = HISTORY_CODE_DATES.length;
  const codeRange = (kind: CodeKind) => range(codeNameRange(kind, extra));

  guideSheet(wb, HISTORY_SHEET.guide, GUIDE(input.baseDate));

  // 코드표: 표준 이관과 같은 묶음 + 사용 시작일·종료일. 지금 코드를 채운다.
  const codes = wb.addWorksheet(HISTORY_SHEET.codes, {
    views: [{ state: "frozen", ySplit: CODE_FIRST_ROW - 1 }],
  });
  let col = 1;
  for (const block of CODE_BLOCKS) {
    const headers = [
      ...(block.leader ? ["코드", "이름", "조직장"] : ["코드", "이름"]),
      ...HISTORY_CODE_DATES,
    ];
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
    const dateCol = col + (block.leader ? 3 : 2);
    codes.getColumn(dateCol).numFmt = DATE_FORMAT;
    codes.getColumn(dateCol + 1).numFmt = DATE_FORMAT;
    input.codes
      .filter((c) => c.kind === block.kind)
      .forEach((c, i) => {
        const r = CODE_FIRST_ROW + i;
        codes.getCell(r, col).value = c.code;
        codes.getCell(r, col + 1).value = c.name;
        if (block.leader) codes.getCell(r, col + 2).value = c.isLeader ? "예" : "아니오";
        codes.getCell(r, dateCol).value = c.validFrom;
        codes.getCell(r, dateCol + 1).value = c.validTo;
      });
    col += headers.length;
  }

  // 현재 조직: 고치지 못하게 보호하고, 시스템 ID 열은 숨긴다
  const current = headerSheet(wb, HISTORY_SHEET.currentOrgs, CURRENT_ORG_COLUMNS, G.currentOrgs);
  current.getColumn(2).width = 50;
  current.getColumn(3).hidden = true;
  input.orgs.forEach((o, i) => {
    current.getRow(i + 2).values = [o.code, o.no, o.id];
  });
  await current.protect("", { selectLockedCells: true, selectUnlockedCells: true });

  // 과거 조직: 숨긴 열이 경로, "[과거] 경로"(같은 경로가 둘이면 연도), 코드 표시를 수식으로 만든다
  const pastLast = MAX_PAST_ORGS + 1;
  const pastColumns = [...PAST_ORG_COLUMNS, PATH_COLUMN, LABEL_COLUMN, CODE_SHOW_COLUMN];
  const past = headerSheet(wb, HISTORY_SHEET.pastOrgs, pastColumns, G.pastOrgs);
  const pastLetter = (name: string) => columnLetter(pastColumns.indexOf(name) + 1);
  const [pCode, pName, pFrom, pTo, pParent] = [
    "조직 코드",
    "조직 이름",
    "신설일",
    "폐지일",
    "상위 조직",
  ].map(pastLetter);
  const [pPath, pLabel, pShow] = [PATH_COLUMN, LABEL_COLUMN, CODE_SHOW_COLUMN].map(pastLetter);
  for (let r = 2; r <= pastLast; r++) {
    past.getCell(`${pPath}${r}`).value = { formula: pastPathFormula(pName, pParent, r) };
    past.getCell(`${pLabel}${r}`).value = {
      formula: pastLabelFormula(pPath, pFrom, pTo, r, pastLast),
    };
    past.getCell(`${pShow}${r}`).value = { formula: codeShowFormula(pCode, pLabel, r) };
  }
  for (const c of [pPath, pLabel, pShow]) past.getColumn(c).hidden = true;
  past.getColumn(pCode).numFmt = "@";
  past.getCell(`${pCode}1`).note =
    "기본적으로 비워 두세요. 올릴 때 자동으로 붙습니다. 따로 쓰던 관리 코드가 있을 때만 적습니다(영문·숫자·하이픈 50자).";
  dateColumns(past, PAST_ORG_COLUMNS, ["신설일", "폐지일"]);

  // 조직 목록(숨김): 고르는 이름, 조직 코드, 현재/과거. 현재 조직 다음에 과거 조직을 수식으로 이어 붙인다
  const orgList = wb.addWorksheet(HISTORY_SHEET.orgList, { state: "hidden" });
  orgList.getRow(1).values = ["조직", "조직 코드", ORG_SIDE];
  input.orgs.forEach((o, i) => {
    orgList.getRow(i + 2).values = [o.no, o.code, CURRENT];
  });
  const firstPast = input.orgs.length + 2;
  const lastListRow = firstPast + MAX_PAST_ORGS - 1;
  const pastSheet = `'${HISTORY_SHEET.pastOrgs}'`;
  for (let i = 0; i < MAX_PAST_ORGS; i++) {
    const r = firstPast + i;
    orgList.getCell(r, 1).value = { formula: `${pastSheet}!${pLabel}${i + 2}` };
    orgList.getCell(r, 2).value = { formula: `IF(A${r}="","",${pastSheet}!${pShow}${i + 2})` };
    orgList.getCell(r, 3).value = { formula: `IF(A${r}="","","${PAST}")` };
  }
  const orgNames = range(filledRange(HISTORY_SHEET.orgList, "A", 2, lastListRow));
  const table = `'${HISTORY_SHEET.orgList}'!$A$2:$C$${lastListRow}`;
  const lookup = (ref: string, n: number) => (r: number) => lookupFormula(`${ref}${r}`, table, n);
  addList(past, PAST_ORG_COLUMNS.indexOf("상위 조직") + 1, pastLast, orgNames);
  formulaColumn(
    past,
    PAST_ORG_COLUMNS,
    "상위 조직 코드",
    FORMULA_ROWS.past + 1,
    lookup(pParent, 2),
  );
  addList(past, PAST_ORG_COLUMNS.indexOf("조직 단위") + 1, pastLast, codeRange("org_unit"));

  // 고른 조직 옆에 조직 코드와 현재/과거를 보여준다
  const sideColumns = (
    ws: ExcelJS.Worksheet,
    columns: readonly string[],
    orgColumn: string,
    lastRow: number,
    formulaRows: number,
  ) => {
    const ref = columnLetter(columns.indexOf(orgColumn) + 1);
    addList(ws, columns.indexOf(orgColumn) + 1, lastRow, orgNames);
    const codeColumn = orgColumn === "조직" ? "조직 코드" : `${orgColumn} 코드`;
    formulaColumn(ws, columns, codeColumn, formulaRows + 1, lookup(ref, 2));
    if (columns.includes(ORG_SIDE) && orgColumn !== "상위 조직") {
      formulaColumn(ws, columns, ORG_SIDE, formulaRows + 1, lookup(ref, 3));
    }
  };

  const orgLast = MAX_APPOINTMENTS + 1;
  const orgHistory = headerSheet(wb, HISTORY_SHEET.orgHistory, ORG_HISTORY_COLUMNS, G.orgHistory);
  sideColumns(orgHistory, ORG_HISTORY_COLUMNS, "조직", orgLast, FORMULA_ROWS.orgHistory);
  addList(
    orgHistory,
    ORG_HISTORY_COLUMNS.indexOf("구분") + 1,
    orgLast,
    list(Object.keys(ORG_ACTION)),
  );
  sideColumns(orgHistory, ORG_HISTORY_COLUMNS, "상위 조직", orgLast, FORMULA_ROWS.orgHistory);
  addList(orgHistory, ORG_HISTORY_COLUMNS.indexOf("조직 단위") + 1, orgLast, codeRange("org_unit"));
  dateColumns(orgHistory, ORG_HISTORY_COLUMNS, ["효력일"]);

  const retirees = headerSheet(wb, HISTORY_SHEET.retirees, RETIREE_COLUMNS, G.retirees);
  retirees.getColumn(1).numFmt = "@";
  // 사번 기준(숨김): 입사연도별로 이미 쓴 가장 큰 순번. 퇴사자 사번 수식이 그 다음 번호부터 쓴다
  const base = wb.addWorksheet(HISTORY_SHEET.empNoBase, { state: "hidden" });
  base.getRow(1).values = ["입사연도", "마지막 순번"];
  [...input.empNoOffsets].sort().forEach(([year, last], i) => {
    base.getRow(i + 2).values = [year, last];
  });
  // 발령·겸직 이력에서 퇴사자를 "사번 이름"으로 고르는 목록(재직자는 사번을 적음)
  const persons = range(
    empNoColumn(retirees, RETIREE_COLUMNS, MAX_RETIREES + 1, HISTORY_SHEET.empNoBase),
  );
  dateColumns(retirees, RETIREE_COLUMNS, ["입사일"]);

  const appLast = MAX_APPOINTMENTS + 1;
  const appointments = headerSheet(
    wb,
    HISTORY_SHEET.appointments,
    APPOINTMENT_COLUMNS,
    G.appointments,
  );
  appointments.getColumn(1).numFmt = "@";
  addList(appointments, 1, appLast, persons, false);
  addList(appointments, 3, appLast, list(Object.keys(APPOINTMENT_KIND)));
  sideColumns(appointments, APPOINTMENT_COLUMNS, "소속 조직", appLast, FORMULA_ROWS.appointments);
  APPOINTMENT_COLUMNS.forEach((name, i) => {
    const kind = EMPLOYEE_CODE_COLUMNS[name];
    // 직책은 "해제"도 적을 수 있게 목록 밖 값을 막지 않는다
    if (kind) addList(appointments, i + 1, appLast, codeRange(kind), kind !== "duty");
  });
  dateColumns(appointments, APPOINTMENT_COLUMNS, ["효력일"]);

  const concurrentLast = MAX_RETIREES * 4 + 1;
  const concurrents = headerSheet(
    wb,
    HISTORY_SHEET.concurrents,
    CONCURRENT_HISTORY_COLUMNS,
    G.concurrents,
  );
  concurrents.getColumn(1).numFmt = "@";
  addList(concurrents, 1, concurrentLast, persons, false);
  sideColumns(
    concurrents,
    CONCURRENT_HISTORY_COLUMNS,
    "겸직 조직",
    concurrentLast,
    FORMULA_ROWS.concurrents,
  );
  addList(
    concurrents,
    CONCURRENT_HISTORY_COLUMNS.indexOf("직책") + 1,
    concurrentLast,
    codeRange("duty"),
  );
  dateColumns(concurrents, CONCURRENT_HISTORY_COLUMNS, ["시작일", "종료일"]);

  // 수식(고르는 이름)을 파일을 열 때 계산한다
  wb.calcProperties = { fullCalcOnLoad: true };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
