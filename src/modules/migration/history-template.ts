import ExcelJS from "exceljs";
import {
  APPOINTMENT_COLUMNS,
  APPOINTMENT_KIND,
  CODE_BLOCKS,
  CODE_FIRST_ROW,
  CODE_MAX_ROWS,
  CONCURRENT_HISTORY_COLUMNS,
  type CodeKind,
  CURRENT_ORG_COLUMNS,
  DUTY_RELEASE,
  EMPLOYEE_CODE_COLUMNS,
  HISTORY_CODE_DATES,
  HISTORY_SHEET,
  MAX_APPOINTMENTS,
  MAX_RETIREES,
  ORG_ACTION,
  ORG_HISTORY_COLUMNS,
  RETIREE_COLUMNS,
  YES_NO,
} from "./sheets";
import {
  addList,
  codeNameRange,
  columnLetter,
  headerSheet,
  list,
  range,
  validations,
} from "./template";

// 과거 이력 이관 템플릿(PRD 14.4-12, 0-5b). 고객사마다 만든다: 지금 코드표와 기준일의 조직을 미리 채운다.

export type TemplateCode = {
  kind: CodeKind;
  code: string;
  name: string;
  isLeader: boolean;
  validFrom: string | null;
  validTo: string | null;
};
export type TemplateOrg = { no: string; path: string; id: string };

const GUIDE = (baseDate: string) => [
  "과거 이력 이관 템플릿",
  "",
  `표준 이관 기준일(${baseDate}) 전날까지의 조직·발령 이력과 퇴사자를 올립니다. 기준일 상태는 바뀌지 않습니다.`,
  "과거 이력은 표준 제공 범위가 아니며, 이 데이터로 생긴 문제는 운영사 책임이 아니고 대응은 별도 유지보수비가 발생합니다.",
  "자세한 설명과 자주 나는 오류는 이관 화면의 '이관 가이드'를 보세요.",
  "",
  "작성 순서",
  "1. 코드표: 지금 코드가 채워져 있습니다(고치지 마세요). 과거에만 쓰던 코드를 아래에 더하고 사용 종료일(마지막 날)을 꼭 적습니다.",
  "   과거 코드 이름은 지금 코드 이름과 달라야 합니다(예: 대리(구)). 사용 시작일을 비우면 처음부터 쓴 것으로 봅니다.",
  "2. 현재 조직: 기준일의 조직과 번호입니다. 고치지 마세요. 과거 이력에서 이 번호(현-001 등)로 가리킵니다.",
  "3. 조직 이력: 조직마다 '신설' 행이 먼저 있어야 합니다. 지금 조직도 과거에 쓰려면 신설일을 적습니다.",
  "   과거에만 있던 조직은 새 번호(예: P1)를 정해 신설하고, 기준일 전에 '폐지'해야 합니다. 상위 조직 번호를 비우면 회사 직속.",
  "   '변경' 행은 바뀐 칸(조직 이름, 상위 조직 번호, 조직 단위)만 채웁니다.",
  "4. 퇴사자: 기준일 전에 퇴사한 사람의 사번, 이름, 입사일. 퇴사 후 다시 입사한 사람의 이전 재직 기간은 다른 사번으로 적습니다.",
  "5. 발령 이력: 한 행은 사원 1명·효력일 1개입니다. 구분은 입사·발령·휴직·복직·퇴사이고 바뀐 칸만 채웁니다.",
  "   사원마다 '입사' 행이 가장 먼저 오고, 효력일은 입사일과 같아야 합니다. 입사 행에는 소속과 고용형태가 꼭 있어야 합니다.",
  `   소속을 바꾸면서 직책을 비우면 직책이 해제됩니다. 소속은 그대로 두고 직책만 없애려면 직책 칸에 '${DUTY_RELEASE}'라고 적습니다.`,
  "   퇴사자는 마지막에 '퇴사' 행이 있어야 하고, 재직자에게는 퇴사 행을 넣지 않습니다. 기준일에도 이어지는 휴직은 복직 행 없이 둡니다.",
  "6. 겸직 이력: 사번, 겸직 조직 번호, 직책(선택), 시작일, 종료일(마지막 날). 기준일에도 이어지는 겸직은 종료일을 비웁니다.",
  "",
  `날짜는 엑셀 날짜 또는 2024-03-01, 2024.03.01, 2024/03/01 형식으로, ${baseDate} 전날까지 적습니다(1950-01-01 이후).`,
  "주민등록번호, 연락처 같은 열은 추가하지 마세요. 템플릿에 없는 열은 저장하지 않습니다.",
  "오류가 하나라도 있으면 아무것도 반영하지 않습니다. 오류 표시 파일을 내려받아 고친 뒤 파일 전체를 다시 올리세요.",
];

export async function buildHistoryTemplate(input: {
  baseDate: string;
  codes: TemplateCode[];
  orgs: TemplateOrg[];
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const extra = HISTORY_CODE_DATES.length;
  const codeRange = (kind: CodeKind) => range(codeNameRange(kind, extra));

  const guide = wb.addWorksheet(HISTORY_SHEET.guide);
  guide.getColumn(1).width = 130;
  GUIDE(input.baseDate).forEach((line, i) => {
    guide.getCell(i + 1, 1).value = line;
  });
  guide.getCell(1, 1).font = { bold: true, size: 14 };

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
      codes.getCell(2, col + i).value = h;
      codes.getCell(2, col + i).font = { bold: true };
      codes.getColumn(col + i).width = i === 1 ? 16 : 12;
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
    const dateCol = col + (block.leader ? 3 : 2);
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
  const current = headerSheet(wb, HISTORY_SHEET.currentOrgs, CURRENT_ORG_COLUMNS);
  current.getColumn(2).width = 60;
  current.getColumn(3).hidden = true;
  input.orgs.forEach((o, i) => {
    current.getRow(i + 2).values = [o.no, o.path, o.id];
  });
  await current.protect("", { selectLockedCells: true, selectUnlockedCells: true });

  const orgLast = MAX_APPOINTMENTS + 1;
  const orgHistory = headerSheet(wb, HISTORY_SHEET.orgHistory, ORG_HISTORY_COLUMNS);
  orgHistory.getColumn(2).numFmt = "@";
  orgHistory.getColumn(5).numFmt = "@";
  addList(orgHistory, 3, orgLast, list(Object.keys(ORG_ACTION)));
  addList(orgHistory, 6, orgLast, codeRange("org_unit"));

  const retirees = headerSheet(wb, HISTORY_SHEET.retirees, RETIREE_COLUMNS);
  retirees.getColumn(1).numFmt = "@";

  const appLast = MAX_APPOINTMENTS + 1;
  const appointments = headerSheet(wb, HISTORY_SHEET.appointments, APPOINTMENT_COLUMNS);
  appointments.getColumn(1).numFmt = "@";
  appointments.getColumn(4).numFmt = "@";
  addList(appointments, 3, appLast, list(Object.keys(APPOINTMENT_KIND)));
  APPOINTMENT_COLUMNS.forEach((name, i) => {
    const kind = EMPLOYEE_CODE_COLUMNS[name];
    // 직책은 "해제"도 적을 수 있게 목록 밖 값을 막지 않는다
    if (kind) addList(appointments, i + 1, appLast, codeRange(kind), kind !== "duty");
  });

  const concurrents = headerSheet(wb, HISTORY_SHEET.concurrents, CONCURRENT_HISTORY_COLUMNS);
  concurrents.getColumn(1).numFmt = "@";
  concurrents.getColumn(2).numFmt = "@";
  addList(concurrents, 3, MAX_RETIREES * 4 + 1, codeRange("duty"));

  return Buffer.from(await wb.xlsx.writeBuffer());
}
