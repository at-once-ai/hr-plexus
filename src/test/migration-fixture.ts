import ExcelJS from "exceljs";
import type { Db, Tx } from "@/db/client";
import { assignRole, type ContextOptions, createUser, withUser } from "@/modules/auth";
import { createTenant, withTenant } from "@/modules/core-hr";
import { columnName } from "@/modules/migration/column-guide";
import {
  CODE_BLOCKS,
  CODE_FIRST_ROW,
  CONCURRENT_COLUMNS,
  EMPLOYEE_COLUMNS,
  ORG_CODE_OF,
  ORG_SIDE,
  SHEET,
} from "@/modules/migration/sheets";
import { buildTemplate } from "@/modules/migration/template";
import { writeWorkbook } from "@/modules/migration/workbook-output";

// 0-5 검증 시나리오용 샘플 이관 파일(docs/phase0-5-plan.md). 실제 개인정보는 쓰지 않는다.

export const TODAY = "2026-10-30";
export const BASE_DATE = "2026-10-01";

export type Cell = string | number | Date | null;
export type SampleData = {
  // [종류 이름, 코드, 이름, 조직장]
  codes: [string, string, string, string?][];
  orgs: Cell[][];
  employees: Cell[][];
  concurrents: Cell[][];
};

const SURNAMES = ["김", "이", "박", "최", "정", "강", "조", "윤", "장", "임"];
const GIVEN = ["민준", "서연", "도윤", "지우", "하준", "서윤", "시우", "하은", "주원", "지민"];

// 조직 8개(본부·팀·실·한시 조직)와 사원 n명. 휴직자 1명, 겸직 1건.
export function sampleData(n = 50): SampleData {
  const codes: SampleData["codes"] = [
    ["조직 단위", "DIV", "본부"],
    ["조직 단위", "OFC", "실"],
    ["조직 단위", "TEAM", "팀"],
    ["직급", "G1", "사원"],
    ["직급", "G2", "대리"],
    ["직급", "G3", "과장"],
    ["직급", "G4", "부장"],
    ["직위", "P1", "매니저"],
    ["직위", "P2", "리드"],
    ["직책", "D_DIV", "본부장", "예"],
    ["직책", "D_TEAM", "팀장", "예"],
    ["직책", "D_PART", "파트원", "아니오"],
    ["직무", "J_HR", "인사"],
    ["직무", "J_SALES", "영업"],
    ["직무", "J_DEV", "소프트웨어 개발"],
    ["고용형태", "REG", "정규직"],
    ["고용형태", "CON", "계약직"],
  ];
  // [조직 이름, 상위 조직, 조직 단위, 조직 유형, 종료일, 조직 코드]. 상위 조직은 전체 경로로 고르고(PRD 14.4-12 v1.15),
  // 조직 코드는 비워 자동 부여(인사팀만 관리 코드 HR01을 직접 적은 예)
  const orgs: Cell[][] = [
    ["경영지원본부", null, "본부", "정규", null],
    ["인사팀", "경영지원본부", "팀", "정규", null, "HR01"],
    ["재무팀", "경영지원본부", "팀", null, null],
    ["영업본부", null, "본부", "정규", null],
    ["영업1팀", "영업본부", "팀", "정규", null],
    ["영업2팀", "영업본부", "팀", "정규", null],
    ["개발실", null, "실", "정규", null],
    ["신사업TFT", null, null, "한시", "2027-06-30"],
  ];
  // 한시 조직(신사업TFT)에는 주 소속을 두지 않는다(끝나는 날 인원이 남으면 반영 규칙 위반)
  // 소속은 회사 아래 전체 경로로 고른다
  const homes = [
    "경영지원본부 > 인사팀",
    "경영지원본부 > 재무팀",
    "영업본부 > 영업1팀",
    "영업본부 > 영업2팀",
    "개발실",
  ];
  const jobs: Record<string, string> = {
    "경영지원본부 > 인사팀": "인사",
    "경영지원본부 > 재무팀": "인사",
    "영업본부 > 영업1팀": "영업",
    "영업본부 > 영업2팀": "영업",
    개발실: "소프트웨어 개발",
  };
  const employees: Cell[][] = [];
  for (let i = 0; i < n; i++) {
    const org = homes[i % homes.length];
    const lead = i < homes.length;
    const name = `${SURNAMES[i % 10]}${GIVEN[Math.floor(i / 10) % 10]}${i >= 100 ? i : ""}`;
    const hire = new Date(Date.UTC(2015 + (i % 11), i % 12, 1 + (i % 28)));
    employees.push([
      `E${String(i + 1).padStart(4, "0")}`,
      name,
      hire,
      org,
      lead ? "과장" : ["사원", "대리"][i % 2],
      "매니저",
      lead ? "팀장" : null,
      jobs[org],
      i % 7 === 6 ? "계약직" : "정규직",
      i === n - 1 ? "휴직" : "재직",
      i === n - 1 ? "2027-01-01" : null,
    ]);
  }
  // 첫 사원(인사팀장)이 신사업TFT 팀장을 겸직
  const concurrents: Cell[][] = [["E0001", "신사업TFT", "팀장", "2027-06-30"]];
  return { codes, orgs, employees, concurrents };
}

const blockColumn = (label: string) => {
  let col = 1;
  for (const b of CODE_BLOCKS) {
    if (b.label === label) return col;
    col += b.leader ? 3 : 2;
  }
  throw new Error(label);
};

// 템플릿에 값을 채운 파일. edit으로 내려받은 템플릿에 손을 댄 경우(열 추가 등)를 흉내 낸다.
export async function makeFile(
  data: SampleData,
  edit?: (wb: ExcelJS.Workbook) => void,
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await standardTemplate()) as unknown as ArrayBuffer);
  const codes = wb.getWorksheet(SHEET.codes) as ExcelJS.Worksheet;
  const next = new Map<string, number>();
  for (const [label, code, name, leader] of data.codes) {
    const col = blockColumn(label);
    const row = next.get(label) ?? CODE_FIRST_ROW;
    next.set(label, row + 1);
    codes.getCell(row, col).value = code;
    codes.getCell(row, col + 1).value = name;
    if (leader) codes.getCell(row, col + 2).value = leader;
  }
  fillSheet(wb, SHEET.orgs, ORG_DATA, data.orgs);
  fillSheet(wb, SHEET.employees, inputColumns(EMPLOYEE_COLUMNS), data.employees);
  fillSheet(wb, SHEET.concurrents, inputColumns(CONCURRENT_COLUMNS), data.concurrents);
  edit?.(wb);
  return new Uint8Array(await writeWorkbook(wb));
}

// 샘플 데이터의 열 순서. 시트에는 열 이름으로 찾아 넣는다(수식 칸은 건너뜀).
// 조직 코드는 기본으로 비우므로(자동 부여) 조직 행의 맨 뒤에 둔다
export const ORG_DATA = ["조직 이름", "상위 조직", "조직 단위", "조직 유형", "종료일", "조직 코드"];
export const inputColumns = (columns: readonly string[]) =>
  columns.filter((c) => !(c in ORG_CODE_OF) && c !== ORG_SIDE);

export function fillSheet(
  wb: ExcelJS.Workbook,
  sheet: string,
  columns: readonly string[],
  rows: Cell[][],
) {
  const ws = wb.getWorksheet(sheet) as ExcelJS.Worksheet;
  const position = new Map<string, number>();
  ws.getRow(1).eachCell((cell, col) => {
    position.set(columnName(String(cell.value)), col);
  });
  rows.forEach((values, i) => {
    values.forEach((v, j) => {
      const col = position.get(columns[j]);
      if (!col) throw new Error(`${sheet} 시트에 "${columns[j]}" 열이 없습니다.`);
      // 비운 칸은 그대로 둔다: 템플릿의 사번 수식 등이 남아 엑셀에서 열면 자동 값이 보인다
      if (v !== null && v !== undefined) ws.getCell(i + 2, col).value = v;
    });
  });
}

// 표준 템플릿은 고객사와 관계없이 같으므로 한 번만 만든다(수식이 많아 만들 때 1초쯤 걸림)
let template: Promise<Buffer> | null = null;
const standardTemplate = () => {
  template ??= buildTemplate();
  return template;
};

let seq = 0;

// 비어 있는 고객사와 시스템 관리자 계정(PRD 14.4-12: 표준 이관은 시스템 관리자가 한다)
export async function setupEmptyCompany(db: Db) {
  const { tenantId, rootOrgId } = await createTenant(db, { name: "이관회사" });
  seq += 1;
  const adminId = await withTenant(db, tenantId, async (tx) => {
    const { userId } = await createUser(tx, {
      email: `admin@m${seq}-${tenantId.slice(0, 8)}.test`,
      password: "test-pass-1234",
      mustChangePassword: false,
    });
    await assignRole(tx, userId, { role: "sysadmin" });
    return userId;
  });
  const asAdmin = <T>(fn: (tx: Tx) => Promise<T>, opts: ContextOptions = { today: TODAY }) =>
    withUser(db, { tenantId, userId: adminId }, fn, opts);
  const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(db, tenantId, fn);
  return { tenantId, rootOrgId, adminId, asAdmin, run };
}
