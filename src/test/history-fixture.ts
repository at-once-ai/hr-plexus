import ExcelJS from "exceljs";
import type { Db, Tx } from "@/db/client";
import { assignRole, type ContextOptions, createUser, withUser } from "@/modules/auth";
import { employeesAsOf, flattenOrgChart, orgChartAsOf } from "@/modules/core-hr";
import { applyMigration, historyTemplate } from "@/modules/migration";
import {
  APPOINTMENT_COLUMNS,
  CODE_BLOCKS,
  CODE_FIRST_ROW,
  CONCURRENT_HISTORY_COLUMNS,
  HISTORY_CODE_DATES,
  HISTORY_SHEET,
  ORG_HISTORY_COLUMNS,
  RETIREE_COLUMNS,
} from "@/modules/migration/sheets";
import { writeWorkbook } from "@/modules/migration/workbook-output";
import {
  BASE_DATE,
  fillSheet,
  inputColumns,
  makeFile,
  sampleData,
  setupEmptyCompany,
  TODAY,
} from "./migration-fixture";

// 과거 조직 샘플의 열 순서. 조직 코드는 기본으로 비우므로(자동 부여) 맨 뒤에 둔다
export const PAST_DATA = ["조직 이름", "신설일", "폐지일", "상위 조직", "조직 단위", "조직 코드"];

// 0-5b 검증 시나리오용(docs/phase0-5b-plan.md): 표준 이관(기준일 2026-10-01)을 마친 회사와
// 과거 이력 샘플 파일. 실제 개인정보는 쓰지 않는다.

export { BASE_DATE, TODAY };
export const PASSWORD = "test-pass-1234";

type Cell = string | number | Date | null;
export type HistoryData = {
  // [종류 이름, 코드, 이름, 조직장, 사용 시작일, 사용 종료일]
  codes: [string, string, string, (string | null)?, Cell?, Cell?][];
  // [조직 이름, 신설일, 폐지일, 상위 조직, 조직 단위]
  pastOrgs: Cell[][];
  // [효력일, 조직, 구분, 조직 이름, 상위 조직, 조직 단위]
  orgHistory: Cell[][];
  retirees: Cell[][];
  appointments: Cell[][];
  concurrents: Cell[][];
};

let seq = 0;

// 표준 이관을 마친 회사(사원 n명)와 계정: 전사 HR, 지정 범위 HR(영업본부), 경영진, 구성원, 시스템 관리자
export async function setupMigratedCompany(db: Db, n = 50) {
  const c = await setupEmptyCompany(db);
  const migrated = await c.asAdmin(async (tx) =>
    applyMigration(tx, { file: await standardFile(n), baseDate: BASE_DATE }),
  );
  if (!migrated.ok) throw new Error(JSON.stringify(migrated.errors.slice(0, 3)));
  seq += 1;
  const domain = `h${seq}-${c.tenantId.slice(0, 8)}.test`;
  const users = await c.run(async (tx) => {
    const people = new Map((await employeesAsOf(tx, BASE_DATE)).map((p) => [p.empNo, p]));
    const orgs = flattenOrgChart(await orgChartAsOf(tx, BASE_DATE));
    const sales = orgs.find((o) => o.name === "영업본부")?.id as string;
    const account = async (local: string, empNo: string) => {
      const { userId } = await createUser(tx, {
        email: `${local}@${domain}`,
        employeeId: people.get(empNo)?.employeeId,
        password: PASSWORD,
        mustChangePassword: false,
      });
      return userId;
    };
    const hrAll = await account("hr", "E0001");
    await assignRole(tx, hrAll, { role: "hr", scope: "all" });
    const hrSales = await account("hr-sales", "E0006");
    await assignRole(tx, hrSales, { role: "hr", scope: "orgs", orgIds: [sales] });
    const exec = await account("exec", "E0011");
    await assignRole(tx, exec, { role: "executive" });
    const member = await account("member", "E0016");
    return { hrAll, hrSales, exec, member, admin: c.adminId };
  });
  const as = <T>(
    user: keyof typeof users,
    fn: (tx: Tx) => Promise<T>,
    opts: ContextOptions = { today: TODAY },
  ) => withUser(db, { tenantId: c.tenantId, userId: users[user] }, fn, opts);
  const asHr = <T>(fn: (tx: Tx) => Promise<T>) => as("hrAll", fn);
  return { ...c, users, as, asHr };
}

// 표준 이관 파일은 인원 수마다 한 번만 만든다
const standardFiles = new Map<number, Promise<Uint8Array>>();
function standardFile(n: number) {
  if (!standardFiles.has(n)) standardFiles.set(n, makeFile(sampleData(n)));
  return standardFiles.get(n) as Promise<Uint8Array>;
}

// 내려받은 템플릿의 현재 조직 고르는 이름: 조직 이름 → 기준일 전체 경로(예: 경영지원본부 > 인사팀)
export async function currentOrgNumbers(template: Uint8Array) {
  const wb = new ExcelJS.Workbook();
  // 현재 조직의 값만 읽으므로 화면용 드롭다운을 셀마다 펼치지 않는다.
  await wb.xlsx.load(Buffer.from(template) as unknown as ArrayBuffer, {
    ignoreNodes: ["dataValidations"],
  });
  const ws = wb.getWorksheet(HISTORY_SHEET.currentOrgs) as ExcelJS.Worksheet;
  const numbers = new Map<string, string>();
  for (let r = 2; r <= ws.rowCount; r++) {
    const path = String(ws.getCell(r, 2).value ?? "");
    if (path) numbers.set(path.split(" > ").at(-1) as string, path);
  }
  return numbers;
}

const SURNAMES = ["한", "오", "서", "신", "권"];

// 과거 이력 샘플: 지금 조직 8개의 신설(영업1팀은 2022년까지 "국내영업팀"), 과거 조직 3개
// ([과거] 영업본부 > 영업3팀, [과거] 기획실, [과거] 기획실 > 구 개발팀), 퇴사자 10명, 재직자 n명 전원의 입사부터 기준일 전날까지 이력.
// 기준일 상태와 모두 맞아 경고가 없다(표준 이관 샘플 sampleData와 짝).
export function historyData(no: Map<string, string>, n = 50, retireeCount = 10): HistoryData {
  const num = (name: string) => no.get(name) as string;
  const codes: HistoryData["codes"] = [["직급", "G0", "주임", null, null, "2019-12-31"]];
  const orgHistory: Cell[][] = [
    ["2010-01-01", num("경영지원본부"), "신설", "경영지원본부", null, "본부"],
    ["2010-01-01", num("인사팀"), "신설", "인사팀", num("경영지원본부"), "팀"],
    ["2010-01-01", num("재무팀"), "신설", "재무팀", num("경영지원본부"), "팀"],
    ["2010-01-01", num("영업본부"), "신설", "영업본부", null, "본부"],
    ["2010-01-01", num("영업1팀"), "신설", "국내영업팀", num("영업본부"), "팀"],
    ["2022-01-01", num("영업1팀"), "변경", "영업1팀", null, null],
    ["2010-01-01", num("영업2팀"), "신설", "영업2팀", num("영업본부"), "팀"],
    ["2010-01-01", num("개발실"), "신설", "개발실", null, "실"],
    ["2026-01-01", num("신사업TFT"), "신설", "신사업TFT", null, null],
  ];
  const pastOrgs: Cell[][] = [
    ["영업3팀", "2016-01-01", "2020-01-01", num("영업본부"), "팀"],
    ["기획실", "2014-01-01", "2019-01-01", null, "실"],
    ["구 개발팀", "2014-01-01", "2018-06-01", "[과거] 기획실", "팀"],
  ];

  // 퇴사자: 앞 절반은 영업3팀(2016 입사, 2019-12-31 퇴사), 뒤 절반은 구 개발팀 → 기획실(2018 퇴사)
  const retirees: Cell[][] = [];
  const appointments: Cell[][] = [];
  const half = Math.ceil(retireeCount / 2);
  for (let i = 0; i < retireeCount; i++) {
    const empNo = `R${String(i + 1).padStart(3, "0")}`;
    const name = `${SURNAMES[i % 5]}퇴사${i + 1}`;
    if (i < half) {
      retirees.push([empNo, name, "2016-03-01"]);
      appointments.push([
        empNo,
        "2016-03-01",
        "입사",
        "[과거] 영업본부 > 영업3팀",
        "주임",
        "매니저",
        null,
        "영업",
        "정규직",
      ]);
      appointments.push([empNo, "2019-12-31", "퇴사", null, null, null, null, null, null]);
    } else {
      retirees.push([empNo, name, "2014-05-01"]);
      appointments.push([
        empNo,
        "2014-05-01",
        "입사",
        "[과거] 기획실 > 구 개발팀",
        "사원",
        "매니저",
        null,
        "소프트웨어 개발",
        "계약직",
      ]);
      appointments.push([
        empNo,
        "2018-05-01",
        "발령",
        "[과거] 기획실",
        null,
        null,
        null,
        null,
        null,
      ]);
      appointments.push([empNo, "2018-12-01", "퇴사", null, null, null, null, null, null]);
    }
  }

  // 재직자: 표준 이관 샘플과 같은 규칙으로 기준일 상태를 맞춘다
  const homes = ["인사팀", "재무팀", "영업1팀", "영업2팀", "개발실"];
  const jobs: Record<string, string> = {
    인사팀: "인사",
    재무팀: "인사",
    영업1팀: "영업",
    영업2팀: "영업",
    개발실: "소프트웨어 개발",
  };
  for (let i = 0; i < n; i++) {
    const empNo = `E${String(i + 1).padStart(4, "0")}`;
    const org = homes[i % homes.length];
    const hire = new Date(Date.UTC(2015 + (i % 11), i % 12, 1 + (i % 28)))
      .toISOString()
      .slice(0, 10);
    const lead = i < homes.length;
    const grade = lead ? "대리" : ["사원", "대리"][i % 2];
    const type = i % 7 === 6 ? "계약직" : "정규직";
    appointments.push([empNo, hire, "입사", num(org), grade, "매니저", null, jobs[org], type]);
    if (i === 0) {
      // 첫 사원: 팀장 → 재무팀 전보(직책 해제) → 인사팀 팀장·과장
      appointments.push([empNo, "2018-01-01", "발령", null, null, null, "팀장", null, null]);
      appointments.push([empNo, "2019-01-01", "발령", num("재무팀"), null, null, null, null, null]);
    }
    if (lead) {
      appointments.push([empNo, "2021-01-01", "발령", num(org), "과장", null, "팀장", null, null]);
    }
    if (i === n - 1) {
      appointments.push([empNo, "2026-09-01", "휴직", null, null, null, null, null, null]);
    }
  }
  // 첫 사원은 신사업TFT 팀장 겸직이 기준일까지 이어지고, 둘째 사원은 기획실 겸직(끝남)
  const concurrents: Cell[][] = [
    ["E0001", num("신사업TFT"), "팀장", "2026-03-01", null],
    ["E0002", "[과거] 기획실", "파트원", "2016-03-01", "2017-12-31"],
  ];
  return { codes, pastOrgs, orgHistory, retirees, appointments, concurrents };
}

const blockColumn = (label: string) => {
  let col = 1;
  for (const b of CODE_BLOCKS) {
    if (b.label === label) return col;
    col += (b.leader ? 3 : 2) + HISTORY_CODE_DATES.length;
  }
  throw new Error(label);
};

// 내려받은 템플릿에 값을 채운 파일. 코드는 지금 코드 아래 빈 행부터 더한다.
async function makeHistoryWorkbook(
  template: Uint8Array,
  data: HistoryData,
  edit?: (wb: ExcelJS.Workbook) => void,
): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(template) as unknown as ArrayBuffer);
  const codes = wb.getWorksheet(HISTORY_SHEET.codes) as ExcelJS.Worksheet;
  for (const [label, code, name, leader, from, to] of data.codes) {
    const col = blockColumn(label);
    let row = CODE_FIRST_ROW;
    while (codes.getCell(row, col).value) row++;
    const block = CODE_BLOCKS.find((b) => b.label === label);
    const dateCol = col + (block?.leader ? 3 : 2);
    codes.getCell(row, col).value = code;
    codes.getCell(row, col + 1).value = name;
    if (block?.leader && leader) codes.getCell(row, col + 2).value = leader;
    codes.getCell(row, dateCol).value = from ?? null;
    codes.getCell(row, dateCol + 1).value = to ?? null;
  }
  // 시트에는 열 이름으로 찾아 넣는다(조직 코드·현재/과거 수식 칸은 건너뜀)
  fillSheet(wb, HISTORY_SHEET.pastOrgs, PAST_DATA, data.pastOrgs);
  fillSheet(wb, HISTORY_SHEET.orgHistory, inputColumns(ORG_HISTORY_COLUMNS), data.orgHistory);
  fillSheet(wb, HISTORY_SHEET.retirees, RETIREE_COLUMNS, data.retirees);
  fillSheet(wb, HISTORY_SHEET.appointments, inputColumns(APPOINTMENT_COLUMNS), data.appointments);
  fillSheet(
    wb,
    HISTORY_SHEET.concurrents,
    inputColumns(CONCURRENT_HISTORY_COLUMNS),
    data.concurrents,
  );
  edit?.(wb);
  return wb;
}

export async function makeHistoryFile(
  template: Uint8Array,
  data: HistoryData,
  edit?: (wb: ExcelJS.Workbook) => void,
): Promise<Uint8Array> {
  const wb = await makeHistoryWorkbook(template, data, edit);
  return new Uint8Array(await writeWorkbook(wb));
}

// 회사의 템플릿과 샘플 이력으로 파일을 만든다. change로 샘플을 고칠 수 있다.
export async function sampleHistoryFile(
  company: Awaited<ReturnType<typeof setupMigratedCompany>>,
  change?: (d: HistoryData, no: Map<string, string>) => void,
  opts: { n?: number; retirees?: number; edit?: (wb: ExcelJS.Workbook) => void } = {},
) {
  const template = new Uint8Array(await company.asHr((tx) => historyTemplate(tx)));
  const no = await currentOrgNumbers(template);
  const data = historyData(no, opts.n ?? 50, opts.retirees ?? 10);
  change?.(data, no);
  return makeHistoryFile(template, data, opts.edit);
}

// 같은 회사의 정상 파일과 오류 발령1행 파일을 만든다. 템플릿 생성/읽기는 한 번만 한다.
// 정상 바이트는 먼저 복사해 두므로 뒤의 셀 변경·직렬화가 정상 파일을 바꾸지 않는다.
export async function sampleHistoryWithExtraAppointment(
  company: Awaited<ReturnType<typeof setupMigratedCompany>>,
  appointment: HistoryData["appointments"][number],
) {
  const template = new Uint8Array(await company.asHr((tx) => historyTemplate(tx)));
  const no = await currentOrgNumbers(template);
  const data = historyData(no);
  const wb = await makeHistoryWorkbook(template, data);
  const good = new Uint8Array(await writeWorkbook(wb));
  const appointments = [...data.appointments, appointment];
  fillSheet(wb, HISTORY_SHEET.appointments, inputColumns(APPOINTMENT_COLUMNS), appointments);
  const bad = new Uint8Array(await writeWorkbook(wb));
  return { good, bad, row: appointments.length + 1 };
}
