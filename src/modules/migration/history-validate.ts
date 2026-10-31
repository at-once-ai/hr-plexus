import { LIMITS, tooLongMessage } from "@/lib/input";
import { orgCodeProblem } from "@/modules/core-hr";
import { fillCodes, fillEmpNos, personMismatch, splitPersons } from "./auto-numbers";
import { AUTO_CODE, NOT_IN_LIST, pastOrgLabels } from "./org-labels";
import {
  APPOINTMENT_KIND,
  type CodeKind,
  DUTY_RELEASE,
  EMPLOYEE_CODE_COLUMNS,
  HISTORY_SHEET,
  MAX_APPOINTMENTS,
  MAX_PAST_ORGS,
  MAX_RETIREES,
  MIN_HISTORY_DATE,
  ORG_ACTION,
} from "./sheets";
import { dateValue, type Issue, type ParsedHistory, type Row, text } from "./workbook";

// 과거 이력 이관 검증(PRD 14.4-12, 0-5b). 표준 이관과 같은 검증(필수값·중복·코드·날짜)에
// 시점 규칙(입사 전·퇴사 후 발령 불가, 주 소속 1개, 폐지 조직·사용 종료 코드 불가, 조직이 끝나는 날
// 남은 인원·하위 조직 불가)을 더한다. 파일 내용을 날짜순으로 따라가며 메모리에서 확인하므로 행 번호를
// 알려 줄 수 있다. 통과한 계획은 반영 단계에서 DB 기준 규칙 검사를 한 번 더 거친다.

const S = HISTORY_SHEET;

export type BaseEmployee = {
  id: string;
  empNo: string;
  name: string;
  hireDate: string;
  status: "active" | "leave" | "terminated";
  orgId: string | null;
  codes: Partial<Record<CodeKind, string | null>>;
  concurrentOrgIds: string[];
};
export type BaseOrg = {
  id: string;
  code: string;
  name: string;
  parentId: string | null;
  unitId: string | null;
};
export type KnownCode = {
  id: string;
  kind: CodeKind;
  code: string;
  name: string;
  validFrom: string;
  validTo: string | null;
};

export type HistoryContext = {
  baseDate: string;
  rootOrgId: string;
  codes: KnownCode[];
  // 기준일의 조직(회사 제외)과 사원
  orgs: Map<string, BaseOrg>;
  employees: BaseEmployee[];
  // 고객사에서 이미 쓰는 사번(기준일 뒤 입사자 포함)
  takenEmpNos: Set<string>;
  // 고객사에서 이미 쓰는 조직 코드(14.4-6)
  orgCodes: Set<string>;
  // 고객사에서 쓴 모든 사번(자동 사번 순번 계산, 14.4-9)
  empNos: Set<string>;
};

// 반영할 내용. 조직은 고르는 이름(현재 조직은 기준일 경로, 과거 조직은 "[과거] 경로"), 코드는 종류·이름으로 가리킨다.
type CodeRef = { kind: CodeKind; name: string };
export type HistoryPlan = {
  from: string;
  newCodes: {
    kind: CodeKind;
    code: string;
    name: string;
    isLeader: boolean;
    validFrom: string;
    validTo: string;
  }[];
  currentOrgIds: Map<string, string>;
  pastOrgNos: string[];
  // 과거 조직의 조직 코드. 없으면 자동 부여
  pastOrgCodes: Map<string, string | null>;
  orgFacts: {
    orgNo: string;
    dimension: "existence" | "name" | "parent" | "unit" | "kind";
    textValue?: string;
    // null이면 회사 직속
    parentNo?: string | null;
    code?: CodeRef | null;
    effectiveFrom: string;
  }[];
  retirees: { empNo: string; name: string; hireDate: string }[];
  empFacts: {
    empNo: string;
    dimension:
      | "status"
      | "primary_org"
      | "duty"
      | "grade"
      | "position"
      | "employment_type"
      | "job"
      | "concurrent";
    textValue?: string;
    orgNo?: string;
    code?: CodeRef | null;
    ended?: boolean;
    effectiveFrom: string;
    effectiveTo?: string;
  }[];
};

export type HistorySummary = {
  newCodes: number;
  pastOrgs: number;
  orgRows: number;
  retirees: number;
  employeesWithHistory: number;
  employeesWithoutHistory: number;
  appointments: number;
  concurrents: number;
};

// 고르는 이름 길이 상한: "[과거] 이름 (2016~2019)", "상위 조직 이름 > 조직 이름"
const ORG_LABEL_MAX = LIMITS.name * 2 + 16;

const LABEL: Record<CodeKind, string> = {
  org_unit: "조직 단위",
  grade: "직급",
  position: "직위",
  duty: "직책",
  job: "직무",
  employment_type: "고용형태",
};
const BEGINNING = "1900-01-01";
const dayBefore = (date: string) => addDays(date, -1);
function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

type EmpState = {
  status: "active" | "leave" | "terminated";
  orgNo: string | null;
  codes: Partial<Record<CodeKind, string | null>>;
};
type OrgState = { open: boolean; name: string; parentNo: string | null; unit: string | null };

// 날짜순 상태 목록에서 그 날 상태
function stateAt<T>(timeline: { date: string; state: T }[] | undefined, date: string) {
  let found: T | undefined;
  for (const t of timeline ?? []) {
    if (t.date > date) break;
    found = t.state;
  }
  return found;
}

export function validateHistory(
  parsed: ParsedHistory,
  ctx: HistoryContext,
): { errors: Issue[]; warnings: Issue[]; plan: HistoryPlan; summary: HistorySummary } {
  const { baseDate } = ctx;
  const lastDay = dayBefore(baseDate);
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const issue = (sheet: string, row: number | null, column: string | null, message: string) =>
    errors.push({ sheet, row, column, message });
  const plan: HistoryPlan = {
    from: lastDay,
    newCodes: [],
    currentOrgIds: new Map(),
    pastOrgNos: [],
    pastOrgCodes: new Map(),
    orgFacts: [],
    retirees: [],
    empFacts: [],
  };

  const duplicates = <T extends { row: number }>(
    rows: T[],
    key: (r: T) => string,
    report: (r: T) => void,
  ) => {
    const groups = Map.groupBy(
      rows.filter((r) => key(r) !== ""),
      key,
    );
    for (const group of groups.values()) if (group.length > 1) group.forEach(report);
  };

  // 과거 날짜: 형식, 1950-01-01 이후, 기준일 전날까지
  const pastDate = (sheet: string, r: Row, column: string, required = false) => {
    const value = dateValue(r.cells[column]);
    if (value === undefined) {
      issue(sheet, r.row, column, "날짜 형식: 2024-03-01처럼 실제 있는 날짜로 적으세요.");
      return null;
    }
    if (value === null) {
      if (required) issue(sheet, r.row, column, `필수값 없음: ${column}을(를) 적으세요.`);
      return null;
    }
    if (value < MIN_HISTORY_DATE) {
      issue(sheet, r.row, column, `날짜: ${MIN_HISTORY_DATE} 이후 날짜만 넣을 수 있습니다.`);
      return null;
    }
    if (value >= baseDate) {
      issue(
        sheet,
        r.row,
        column,
        `날짜: 과거 이력은 이관 기준일(${baseDate}) 전날까지만 넣을 수 있습니다.`,
      );
      return null;
    }
    if (value < plan.from) plan.from = value;
    return value;
  };

  // ---- 길이 상한(PRD 14.4-13) ----
  const LENGTHS: [string, Row[], [string, number][]][] = [
    [
      S.orgHistory,
      parsed.orgHistory,
      [
        ["조직", ORG_LABEL_MAX],
        ["조직 이름", LIMITS.name],
        ["상위 조직", ORG_LABEL_MAX],
      ],
    ],
    [
      S.retirees,
      parsed.retirees,
      [
        ["사번", LIMITS.code],
        ["이름", LIMITS.name],
      ],
    ],
    [
      S.appointments,
      parsed.appointments,
      [
        ["사번", LIMITS.code],
        ["소속 조직", ORG_LABEL_MAX],
      ],
    ],
    [
      S.concurrents,
      parsed.concurrents,
      [
        ["사번", LIMITS.code],
        ["겸직 조직", ORG_LABEL_MAX],
      ],
    ],
  ];
  for (const [sheet, rows, limits] of LENGTHS) {
    for (const r of rows) {
      for (const [column, max] of limits) {
        if (text(r.cells[column]).length > max) {
          issue(sheet, r.row, column, `길이 초과: ${tooLongMessage(column, max)}`);
        }
      }
    }
  }
  if (parsed.retirees.length > MAX_RETIREES) {
    issue(
      S.retirees,
      null,
      null,
      `크기 제한: 퇴사자는 ${MAX_RETIREES.toLocaleString()}명까지 올릴 수 있습니다.`,
    );
  }
  if (parsed.appointments.length > MAX_APPOINTMENTS) {
    issue(
      S.appointments,
      null,
      null,
      `크기 제한: 발령 이력은 ${MAX_APPOINTMENTS.toLocaleString()}행까지 올릴 수 있습니다.`,
    );
  }

  // ---- 코드표 ----
  // 코드마다 쓸 수 있는 기간. 지금 코드는 그대로 쓰고, 과거 코드는 파일에서 더한다.
  const usable = new Map<string, { validFrom: string; validTo: string | null }>();
  const codeKey = (kind: CodeKind, name: string) => `${kind}|${name}`;
  for (const c of ctx.codes) usable.set(codeKey(c.kind, c.name), c);
  // 빈 코드는 종류별 접두어 + 순번으로 채운다(v1.17)
  fillCodes(parsed.codes, ctx.codes);
  for (const c of parsed.codes) {
    const label = LABEL[c.kind];
    if (c.code.length > LIMITS.code) {
      issue(S.codes, c.row, `${label} 코드`, `길이 초과: ${tooLongMessage("코드", LIMITS.code)}`);
    }
    if (c.name.length > LIMITS.name) {
      issue(S.codes, c.row, `${label} 이름`, `길이 초과: ${tooLongMessage("이름", LIMITS.name)}`);
    }
    if (!c.name) issue(S.codes, c.row, `${label} 이름`, "필수값 없음: 이름을 적으세요.");
    if (c.leader && c.leader !== "예" && c.leader !== "아니오") {
      issue(S.codes, c.row, "직책 조직장", "값 오류: 조직장은 '예' 또는 '아니오'로 적으세요.");
    }
  }
  for (const kind of Object.keys(LABEL) as CodeKind[]) {
    const rows = parsed.codes.filter((c) => c.kind === kind);
    duplicates(
      rows,
      (c) => c.code,
      (c) => issue(S.codes, c.row, `${LABEL[kind]} 코드`, `코드 중복: "${c.code}"`),
    );
    duplicates(
      rows,
      (c) => c.name,
      (c) => issue(S.codes, c.row, `${LABEL[kind]} 이름`, `코드 이름 중복: "${c.name}"`),
    );
  }
  for (const c of parsed.codes) {
    if (!c.code || !c.name) continue;
    const label = LABEL[c.kind];
    const sameCode = ctx.codes.find((e) => e.kind === c.kind && e.code === c.code);
    const sameName = ctx.codes.find((e) => e.kind === c.kind && e.name === c.name);
    const fromCell = dateValue(c.from ?? null);
    const toCell = dateValue(c.to ?? null);
    if (sameCode) {
      if (sameCode.name !== c.name) {
        issue(
          S.codes,
          c.row,
          `${label} 코드`,
          `코드 중복: "${c.code}"는 이미 "${sameCode.name}"(으)로 등록돼 있습니다.`,
        );
      } else if (
        (fromCell ?? BEGINNING) !== sameCode.validFrom ||
        (toCell ?? null) !== sameCode.validTo
      ) {
        issue(
          S.codes,
          c.row,
          `${label} 사용 기간`,
          "값 오류: 이미 등록된 코드의 사용 기간은 이 파일로 바꿀 수 없습니다.",
        );
      }
      continue;
    }
    if (sameName) {
      issue(
        S.codes,
        c.row,
        `${label} 이름`,
        `코드 이름 중복: "${c.name}"은 이미 코드 "${sameName.code}"로 등록돼 있습니다. 과거 코드는 "${c.name}(구)"처럼 다른 이름을 쓰세요.`,
      );
      continue;
    }
    const where = { sheet: S.codes, row: c.row };
    const check = (value: string | null | undefined, column: string, required: boolean) => {
      if (value === undefined) {
        issue(
          where.sheet,
          where.row,
          column,
          "날짜 형식: 2024-03-01처럼 실제 있는 날짜로 적으세요.",
        );
        return null;
      }
      if (value === null) {
        if (required) {
          issue(where.sheet, where.row, column, "필수값 없음: 과거 코드는 사용 종료일을 적으세요.");
        }
        return null;
      }
      if (value < MIN_HISTORY_DATE || value >= baseDate) {
        issue(
          where.sheet,
          where.row,
          column,
          `날짜: 과거 코드의 사용 기간은 ${MIN_HISTORY_DATE}부터 이관 기준일(${baseDate}) 전날 사이여야 합니다.`,
        );
        return null;
      }
      return value;
    };
    const validFrom = check(fromCell, `${label} 사용 시작일`, false);
    const validTo = check(toCell, `${label} 사용 종료일`, true);
    if (validFrom && validTo && validFrom > validTo) {
      issue(
        S.codes,
        c.row,
        `${label} 사용 시작일`,
        "날짜: 사용 시작일이 사용 종료일보다 늦습니다.",
      );
    }
    if (validTo) {
      const code = {
        kind: c.kind,
        code: c.code,
        name: c.name,
        isLeader: c.leader === "예",
        validFrom: validFrom ?? BEGINNING,
        validTo,
      };
      plan.newCodes.push(code);
      usable.set(codeKey(c.kind, c.name), code);
    }
  }
  // 코드 이름 확인. 그 날 쓸 수 있는지는 날짜를 알 때 확인한다.
  const codeAt = (sheet: string, r: Row, column: string, kind: CodeKind, date: string | null) => {
    const name = text(r.cells[column]);
    if (!name) return null;
    const code = usable.get(codeKey(kind, name));
    if (!code) {
      issue(sheet, r.row, column, `코드 없음: 코드표에 없는 ${LABEL[kind]}입니다("${name}").`);
      return null;
    }
    if (date && (code.validFrom > date || (code.validTo && code.validTo < date))) {
      issue(
        sheet,
        r.row,
        column,
        `날짜: "${name}"은(는) ${date}에 쓰지 않던 ${LABEL[kind]}입니다.`,
      );
      return null;
    }
    return name;
  };

  // ---- 현재 조직 ----
  // 조직은 고르는 이름으로 가리킨다(PRD 14.4-12 v1.14): 현재 조직은 기준일 이름(겹치면 "상위 > 이름"),
  // 과거 조직은 "[과거] 이름"(겹치면 연도). 이름과 시스템 ID의 연결은 현재 조직 시트의 숨긴 열이다
  const orgLabel = new Map<string, string>();
  for (const r of parsed.currentOrgs) {
    const no = text(r.cells.조직);
    const id = text(r.cells["시스템 ID"]);
    const org = ctx.orgs.get(id);
    if (!no || !org) {
      issue(
        S.currentOrgs,
        r.row,
        "시스템 ID",
        "코드 없음: 이 고객사의 기준일 조직이 아닙니다. 현재 조직 시트는 고치지 말고 템플릿을 다시 내려받으세요.",
      );
      continue;
    }
    if (plan.currentOrgIds.has(no)) {
      issue(S.currentOrgs, r.row, "조직", `조직 이름 중복: "${no}"`);
      continue;
    }
    plan.currentOrgIds.set(no, id);
    orgLabel.set(no, org.name);
  }

  // ---- 과거 조직 ----
  if (parsed.pastOrgs.length > MAX_PAST_ORGS) {
    issue(
      S.pastOrgs,
      null,
      null,
      `크기 제한: 과거 조직은 ${MAX_PAST_ORGS.toLocaleString()}개까지 올릴 수 있습니다.`,
    );
  }
  const pastRows = parsed.pastOrgs.map((r) => ({
    r,
    name: text(r.cells["조직 이름"]),
    parent: text(r.cells["상위 조직"]),
    from: dateValue(r.cells.신설일) ?? null,
    to: dateValue(r.cells.폐지일) ?? null,
  }));
  const pastLabels = pastOrgLabels(pastRows);
  const pastNos = new Set(pastLabels.filter((_, i) => pastRows[i].name));
  duplicates(
    pastRows.map((p, i) => ({ row: p.r.row, label: p.name ? pastLabels[i] : "" })),
    (o) => o.label,
    (o) =>
      issue(
        S.pastOrgs,
        o.row,
        "조직 이름",
        `조직 이름 중복: "${o.label}" 조직이 두 개 있습니다. 같은 상위 조직 아래 같은 기간에 같은 이름을 두지 마세요.`,
      ),
  );
  // 조직 코드: 기본은 비워 두고(자동 부여) 관리 코드가 있으면 적는다(14.4-6)
  const codeOfLabel = new Map<string, string>();
  for (const [no, id] of plan.currentOrgIds) {
    const code = ctx.orgs.get(id)?.code;
    if (code) codeOfLabel.set(no, code);
  }
  pastRows.forEach((p, i) => {
    const code = text(p.r.cells["조직 코드"]);
    if (!p.name) return;
    plan.pastOrgCodes.set(pastLabels[i], code || null);
    if (!code) return;
    const problem = orgCodeProblem(code);
    if (problem) issue(S.pastOrgs, p.r.row, "조직 코드", `값 오류: ${problem}`);
    else if (ctx.orgCodes.has(code)) {
      issue(
        S.pastOrgs,
        p.r.row,
        "조직 코드",
        `조직 코드 중복: "${code}"는 이미 쓰고 있는 코드입니다.`,
      );
    }
    codeOfLabel.set(pastLabels[i], code);
  });
  duplicates(
    parsed.pastOrgs,
    (r) => text(r.cells["조직 코드"]),
    (r) => issue(S.pastOrgs, r.row, "조직 코드", `조직 코드 중복: "${text(r.cells["조직 코드"])}"`),
  );
  const knownOrg = (no: string) => plan.currentOrgIds.has(no) || pastNos.has(no);
  const orgRef = (sheet: string, r: Row, column: string) => {
    const no = text(r.cells[column]);
    if (no && !knownOrg(no)) {
      issue(
        sheet,
        r.row,
        column,
        `코드 없음: 조직 목록에 없는 조직입니다("${no}"). 드롭다운에서 고르세요. 현재 조직은 기준일 경로로, 없어진 조직은 [과거]가 붙은 경로로 나옵니다.`,
      );
      return "";
    }
    if (no) shownCode(sheet, r, column, no);
    return no;
  };
  // 옆 칸(VLOOKUP 수식)에 보이는 조직 코드가 고른 조직의 코드와 같은지
  function shownCode(sheet: string, r: Row, column: string, no: string) {
    const codeColumn = column === "조직" ? "조직 코드" : `${column} 코드`;
    const shown = text(r.cells[codeColumn]);
    if (!shown || shown === NOT_IN_LIST) return;
    const expected = codeOfLabel.get(no) ?? AUTO_CODE;
    if (shown !== expected) {
      issue(
        sheet,
        r.row,
        codeColumn,
        `코드 불일치: 고른 조직("${no}")의 조직 코드는 ${expected}인데 옆 칸에 "${shown}"가 있습니다. 옆 칸은 자동으로 채워지는 칸이니 고치지 마세요.`,
      );
    }
  }

  // 조직 이력과 과거 조직 시트를 한 줄씩 "신설·변경·폐지"로 모은다. 오류는 각 시트의 행에 단다
  type OrgRow = {
    sheet: string;
    r: Row;
    // 오류를 달 열: 조직 이력은 구분, 과거 조직은 신설일·폐지일
    column: string;
    date: string;
    no: string;
    action: "create" | "update" | "close";
    name: string;
    parentNo: string;
    unit: string | null;
  };
  const orgRows: OrgRow[] = [];
  pastRows.forEach((p, i) => {
    const r = p.r;
    const no = pastLabels[i];
    if (!p.name) issue(S.pastOrgs, r.row, "조직 이름", "필수값 없음: 조직 이름을 적으세요.");
    const from = pastDate(S.pastOrgs, r, "신설일", true);
    const to = pastDate(S.pastOrgs, r, "폐지일", true);
    if (from && to && to <= from) {
      issue(S.pastOrgs, r.row, "폐지일", "날짜: 폐지일은 신설일보다 뒤여야 합니다.");
      return;
    }
    const parentNo = orgRef(S.pastOrgs, r, "상위 조직");
    if (parentNo && parentNo === no) {
      issue(S.pastOrgs, r.row, "상위 조직", "구조: 자기 자신을 상위 조직으로 둘 수 없습니다.");
    }
    const unit = codeAt(S.pastOrgs, r, "조직 단위", "org_unit", from);
    if (!p.name || !from || !to) return;
    const base = { sheet: S.pastOrgs, r, no };
    orgRows.push({
      ...base,
      column: "신설일",
      date: from,
      action: "create",
      name: p.name,
      parentNo,
      unit,
    });
    orgRows.push({
      ...base,
      column: "폐지일",
      date: to,
      action: "close",
      name: "",
      parentNo: "",
      unit: null,
    });
  });

  // ---- 조직 이력 ----
  for (const r of parsed.orgHistory) {
    for (const column of ["효력일", "조직", "구분"]) {
      if (text(r.cells[column]) === "") {
        issue(S.orgHistory, r.row, column, `필수값 없음: ${column}을(를) 적으세요.`);
      }
    }
    const date = pastDate(S.orgHistory, r, "효력일");
    const no = orgRef(S.orgHistory, r, "조직");
    const actionText = text(r.cells.구분);
    const action = ORG_ACTION[actionText as keyof typeof ORG_ACTION];
    if (actionText && !action) {
      issue(
        S.orgHistory,
        r.row,
        "구분",
        "값 오류: 구분은 신설 또는 변경으로 적으세요. 과거 조직의 폐지는 과거 조직 시트의 폐지일에 적습니다.",
      );
    }
    const name = text(r.cells["조직 이름"]);
    const parentNo = orgRef(S.orgHistory, r, "상위 조직");
    if (parentNo && parentNo === no) {
      issue(S.orgHistory, r.row, "상위 조직", "구조: 자기 자신을 상위 조직으로 둘 수 없습니다.");
    }
    const unit = codeAt(S.orgHistory, r, "조직 단위", "org_unit", date);
    if (action === "create" && pastNos.has(no)) {
      issue(
        S.orgHistory,
        r.row,
        "구분",
        "구조: 과거 조직의 신설·폐지는 과거 조직 시트에 적습니다. 조직 이력의 신설 행은 현재 조직의 과거 신설일입니다.",
      );
      continue;
    }
    if (action === "create" && !name) {
      issue(S.orgHistory, r.row, "조직 이름", "필수값 없음: 신설 행에는 조직 이름을 적으세요.");
    }
    if (action === "update" && !name && !parentNo && !text(r.cells["조직 단위"])) {
      issue(
        S.orgHistory,
        r.row,
        "구분",
        "값 오류: 변경 행에 바뀐 칸(조직 이름, 상위 조직, 조직 단위)이 없습니다.",
      );
    }
    if (date && no && action) {
      orgRows.push({
        sheet: S.orgHistory,
        r,
        column: "구분",
        date,
        no,
        action,
        name,
        parentNo,
        unit,
      });
    }
  }
  duplicates(
    parsed.orgHistory,
    (r) =>
      text(r.cells.조직) && dateValue(r.cells.효력일)
        ? `${text(r.cells.조직)}|${dateValue(r.cells.효력일)}`
        : "",
    (r) =>
      issue(
        S.orgHistory,
        r.row,
        "효력일",
        "행 중복: 같은 조직·같은 효력일 행이 두 개입니다. 한 행에 함께 적으세요.",
      ),
  );

  // 조직마다 날짜순으로 따라가며 상태를 만든다. 같은 날이면 신설 → 변경 → 폐지 순서
  type Entry = { date: string; state: OrgState; o: OrgRow };
  const ORDER = { create: 0, update: 1, close: 2 };
  const orgTimeline = new Map<string, Entry[]>();
  const orgRowsByNo = Map.groupBy(
    [...orgRows].sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : ORDER[a.action] - ORDER[b.action],
    ),
    (o) => o.no,
  );
  for (const [no, rows] of orgRowsByNo) {
    const timeline: Entry[] = [];
    let state: OrgState | null = null;
    for (const o of rows) {
      if (state === null && o.action !== "create") {
        issue(o.sheet, o.r.row, o.column, "구조: 신설 전 조직은 바꾸거나 폐지할 수 없습니다.");
        continue;
      }
      if (state && o.action === "create") {
        issue(o.sheet, o.r.row, o.column, "구조: 신설 행은 조직마다 한 번만 넣을 수 있습니다.");
        continue;
      }
      if (state && !state.open) {
        issue(o.sheet, o.r.row, o.column, "구조: 폐지한 조직은 바꿀 수 없습니다.");
        continue;
      }
      const next: OrgState = state
        ? { ...state }
        : { open: true, name: o.name, parentNo: null, unit: null };
      if (o.action === "close") next.open = false;
      if (o.name) next.name = o.name;
      if (o.parentNo || o.action === "create") next.parentNo = o.parentNo || null;
      if (o.unit) next.unit = o.unit;
      state = next;
      timeline.push({ date: o.date, state: next, o });

      const base = { orgNo: no, effectiveFrom: o.date };
      if (o.action === "create") {
        plan.orgFacts.push({ ...base, dimension: "existence", textValue: "open" });
        plan.orgFacts.push({ ...base, dimension: "kind", textValue: "regular" });
      }
      if (o.action === "close") {
        plan.orgFacts.push({ ...base, dimension: "existence", textValue: "closed" });
      }
      if (o.name) plan.orgFacts.push({ ...base, dimension: "name", textValue: o.name });
      if (o.parentNo || o.action === "create") {
        plan.orgFacts.push({ ...base, dimension: "parent", parentNo: o.parentNo || null });
      }
      if (o.unit) {
        plan.orgFacts.push({
          ...base,
          dimension: "unit",
          code: { kind: "org_unit", name: o.unit },
        });
      }
    }
    orgTimeline.set(no, timeline);
    if (pastNos.has(no)) plan.pastOrgNos.push(no);
    orgLabel.set(no, state?.name ?? no);
  }
  const orgAt = (no: string, date: string) => {
    const s = stateAt(orgTimeline.get(no), date);
    return s?.open ? s : undefined;
  };
  // 조직 이력이 있는 날마다: 상위 조직이 그 날 있어야 하고, 상하 관계가 돌면 안 된다
  const orgDates = [...new Set(orgRows.map((o) => o.date))].sort();
  for (const date of orgDates) {
    for (const [no, timeline] of orgTimeline) {
      const entry = timeline.findLast((t) => t.date === date);
      const s = orgAt(no, date);
      if (!s) continue;
      if (s.parentNo && !orgAt(s.parentNo, date)) {
        // 상위 조직이 그 날 없음: 상위 조직이 그날 폐지되면 폐지 행에서, 아니면 이 조직의 행에서 알린다
        const closing = orgTimeline
          .get(s.parentNo)
          ?.find((t) => t.date === date && t.o.action === "close");
        if (closing) {
          issue(
            closing.o.sheet,
            closing.o.r.row,
            closing.o.column,
            `구조: 폐지하는 날(${date}) 하위 조직("${s.name}")이 남아 있습니다. 하위 조직을 먼저 옮기거나 폐지하세요.`,
          );
        } else if (entry) {
          issue(
            entry.o.sheet,
            entry.o.r.row,
            "상위 조직",
            `구조: 상위 조직("${orgLabel.get(s.parentNo) ?? s.parentNo}")이 ${date}에 없습니다.`,
          );
        }
      }
      if (entry) {
        const seen = new Set([no]);
        let p = s.parentNo;
        while (p) {
          if (seen.has(p)) {
            if (p === no) {
              issue(
                entry.o.sheet,
                entry.o.r.row,
                "상위 조직",
                "구조: 상위 조직이 서로를 가리켜 순환합니다.",
              );
            }
            break;
          }
          seen.add(p);
          p = orgAt(p, date)?.parentNo ?? null;
        }
      }
    }
  }
  // 기준일 전날의 현재 조직 상태가 기준일과 다르면 경고(그날 바뀐 것으로 봄), 기준일에 없는 조직 단위는 끝낸다
  for (const [no, id] of plan.currentOrgIds) {
    const past = orgAt(no, lastDay);
    const base = ctx.orgs.get(id);
    if (!past || !base) continue;
    const diff: string[] = [];
    if (past.name !== base.name) diff.push("조직 이름");
    const pastParent = past.parentNo
      ? (plan.currentOrgIds.get(past.parentNo) ?? "past")
      : ctx.rootOrgId;
    if (pastParent !== (base.parentId ?? ctx.rootOrgId)) diff.push("상위 조직");
    const baseUnit = ctx.codes.find((c) => c.id === base.unitId)?.name ?? null;
    if (past.unit !== baseUnit) diff.push("조직 단위");
    if (past.unit && !baseUnit) {
      plan.orgFacts.push({ orgNo: no, dimension: "unit", code: null, effectiveFrom: baseDate });
    }
    // 오류가 있으면 그 오류 때문에 생긴 차이일 수 있어 경고하지 않는다(고친 뒤 다시 검증하면 나옴)
    if (diff.length > 0 && errors.length === 0) {
      const last = orgTimeline.get(no)?.at(-1)?.o;
      const row = last?.r.row ?? null;
      warnings.push({
        sheet: last?.sheet ?? S.orgHistory,
        row,
        column: null,
        message: `기준일 비교: "${base.name}"의 기준일 전날 상태가 기준일 상태와 다릅니다(${diff.join(", ")}). 기준일에 바뀐 것으로 봅니다.`,
      });
    }
  }

  // ---- 퇴사자 ----
  // 빈 사번은 입사연도 + 순번으로 채운다(v1.17, 엑셀 사번 칸 수식과 같은 규칙)
  fillEmpNos(parsed.retirees, ctx.empNos);
  const current = new Map(ctx.employees.map((e) => [e.empNo, e]));
  const retirees = new Map<string, { row: number; name: string; hireDate: string | null }>();
  duplicates(
    parsed.retirees,
    (r) => text(r.cells.사번),
    (r) => issue(S.retirees, r.row, "사번", `사번 중복: "${text(r.cells.사번)}"`),
  );
  for (const r of parsed.retirees) {
    for (const column of ["이름", "입사일"]) {
      if (text(r.cells[column]) === "") {
        issue(S.retirees, r.row, column, `필수값 없음: ${column}을(를) 적으세요.`);
      }
    }
    const empNo = text(r.cells.사번);
    const hireDate = pastDate(S.retirees, r, "입사일");
    if (empNo && (current.has(empNo) || ctx.takenEmpNos.has(empNo))) {
      issue(
        S.retirees,
        r.row,
        "사번",
        `사번 중복: "${empNo}"는 재직자 사번입니다. 퇴사 후 다시 입사한 사람의 이전 재직 기간은 다른 사번으로 넣으세요.`,
      );
      continue;
    }
    if (empNo && !retirees.has(empNo)) {
      retirees.set(empNo, { row: r.row, name: text(r.cells.이름), hireDate });
    }
  }

  // 사원은 "사번 이름"으로 고를 수 있다. 사번만 남기고 이름은 확인한다(v1.18)
  const personName = (empNo: string) => current.get(empNo)?.name ?? retirees.get(empNo)?.name;
  const checkPersons = (sheet: string, rows: Row[]) => {
    const written = splitPersons(rows);
    for (const r of rows) {
      const empNo = text(r.cells.사번);
      const mismatch = personMismatch(empNo, written.get(r.row), personName(empNo));
      if (mismatch) issue(sheet, r.row, "사번", mismatch);
    }
  };
  checkPersons(S.appointments, parsed.appointments);
  checkPersons(S.concurrents, parsed.concurrents);

  // ---- 발령 이력 ----
  type AppRow = {
    r: Row;
    date: string;
    empNo: string;
    kind: (typeof APPOINTMENT_KIND)[keyof typeof APPOINTMENT_KIND];
  };
  const appRows: AppRow[] = [];
  for (const r of parsed.appointments) {
    for (const column of ["사번", "효력일", "구분"]) {
      if (text(r.cells[column]) === "") {
        issue(S.appointments, r.row, column, `필수값 없음: ${column}을(를) 적으세요.`);
      }
    }
    const empNo = text(r.cells.사번);
    const date = pastDate(S.appointments, r, "효력일");
    const kindText = text(r.cells.구분);
    const kind = APPOINTMENT_KIND[kindText as keyof typeof APPOINTMENT_KIND];
    if (kindText && !kind) {
      issue(
        S.appointments,
        r.row,
        "구분",
        "값 오류: 구분은 '입사', '발령', '휴직', '복직', '퇴사'로 적으세요.",
      );
    }
    if (empNo && !current.has(empNo) && !retirees.has(empNo)) {
      issue(
        S.appointments,
        r.row,
        "사번",
        `코드 없음: 기준일 재직자나 퇴사자 시트에 없는 사번입니다("${empNo}").`,
      );
      continue;
    }
    if (empNo && date && kind) appRows.push({ r, date, empNo, kind });
  }
  duplicates(
    parsed.appointments,
    (r) =>
      text(r.cells.사번) && dateValue(r.cells.효력일)
        ? `${text(r.cells.사번)}|${dateValue(r.cells.효력일)}`
        : "",
    (r) =>
      issue(
        S.appointments,
        r.row,
        "효력일",
        "행 중복: 같은 사원·같은 효력일 행이 두 개입니다. 한 행에 함께 적으세요.",
      ),
  );

  const empTimeline = new Map<string, { date: string; state: EmpState }[]>();
  const STATUS_OF = {
    hire: "active",
    leave: "leave",
    return: "active",
    retire: "terminated",
  } as const;
  const byEmp = Map.groupBy(
    [...appRows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
    (a) => a.empNo,
  );
  for (const [empNo, rows] of byEmp) {
    const base = current.get(empNo);
    const hireDate = base ? base.hireDate : retirees.get(empNo)?.hireDate;
    const timeline: { date: string; state: EmpState }[] = [];
    let state: EmpState | null = null;
    for (const a of rows) {
      const sheet = S.appointments;
      const row = a.r.row;
      if (state === null && a.kind !== "hire") {
        issue(
          sheet,
          row,
          "구분",
          "구조: 사원마다 입사 행이 가장 먼저 와야 합니다(입사 전 발령 불가).",
        );
        break;
      }
      if (state && a.kind === "hire") {
        issue(
          sheet,
          row,
          "구분",
          "구조: 입사 행은 한 번만 넣을 수 있습니다. 재입사자의 이전 재직 기간은 다른 사번으로 넣으세요.",
        );
        continue;
      }
      if (state?.status === "terminated") {
        issue(sheet, row, "효력일", "구조: 퇴사 후에는 발령할 수 없습니다.");
        continue;
      }
      if (a.kind === "hire" && hireDate && a.date !== hireDate) {
        issue(sheet, row, "효력일", `날짜: 입사 행의 효력일이 입사일(${hireDate})과 다릅니다.`);
      }
      if (a.kind === "retire" && base) {
        issue(
          sheet,
          row,
          "구분",
          "구조: 기준일 재직자에게는 퇴사 행을 넣을 수 없습니다. 재입사자의 이전 재직 기간은 다른 사번으로 넣으세요.",
        );
        continue;
      }
      if (a.kind === "leave" && state?.status !== "active") {
        issue(sheet, row, "구분", "구조: 재직 중인 사원만 휴직할 수 있습니다.");
      }
      if (a.kind === "return" && state?.status !== "leave") {
        issue(sheet, row, "구분", "구조: 휴직 중인 사원만 복직할 수 있습니다.");
      }

      const next: EmpState = state
        ? { ...state, codes: { ...state.codes } }
        : { status: "active", orgNo: null, codes: {} };
      next.status = STATUS_OF[a.kind as keyof typeof STATUS_OF] ?? next.status;
      const facts: HistoryPlan["empFacts"] = [];
      const fact = (f: Omit<HistoryPlan["empFacts"][number], "empNo" | "effectiveFrom">) =>
        facts.push({ ...f, empNo, effectiveFrom: a.date });
      if (a.kind !== "change") fact({ dimension: "status", textValue: next.status });

      const orgNo = text(a.r.cells["소속 조직"]);
      if (orgNo) {
        if (!knownOrg(orgNo)) {
          issue(
            sheet,
            row,
            "소속 조직",
            `코드 없음: 조직 목록에 없는 조직입니다("${orgNo}"). 드롭다운에서 고르세요. 현재 조직은 기준일 경로로, 없어진 조직은 [과거]가 붙은 경로로 나옵니다.`,
          );
        } else if (!orgAt(orgNo, a.date)) {
          issue(
            sheet,
            row,
            "소속 조직",
            `구조: "${orgLabel.get(orgNo) ?? orgNo}"은(는) ${a.date}에 없는 조직입니다(신설 전이거나 폐지됨).`,
          );
        } else {
          shownCode(sheet, a.r, "소속 조직", orgNo);
          next.orgNo = orgNo;
          fact({ dimension: "primary_org", orgNo });
        }
      }
      const dutyText = text(a.r.cells.직책);
      let changed = !!orgNo;
      for (const [column, kind] of Object.entries(EMPLOYEE_CODE_COLUMNS)) {
        if (kind === "duty" && dutyText === DUTY_RELEASE) {
          changed = true;
          next.codes.duty = null;
          fact({ dimension: "duty", ended: true });
          continue;
        }
        const name = codeAt(sheet, a.r, column, kind, a.date);
        if (text(a.r.cells[column])) changed = true;
        if (!name) continue;
        next.codes[kind] = name;
        fact({ dimension: kind as Exclude<CodeKind, "org_unit">, code: { kind, name } });
      }
      // 소속을 바꾸면서 직책을 정하지 않으면 직책 해제(PRD 14.4-9)
      if (orgNo && !dutyText && state?.codes.duty) {
        next.codes.duty = null;
        fact({ dimension: "duty", ended: true });
      }
      if (a.kind === "hire") {
        if (!orgNo) {
          issue(sheet, row, "소속 조직", "필수값 없음: 입사 행에는 소속을 적으세요.");
        }
        if (!text(a.r.cells.고용형태)) {
          issue(sheet, row, "고용형태", "필수값 없음: 입사 행에는 고용형태를 적으세요.");
        }
      }
      if (a.kind === "change" && !changed) {
        issue(sheet, row, "구분", "값 오류: 발령 행에 바뀐 칸이 없습니다.");
      }
      plan.empFacts.push(...facts);
      state = next;
      timeline.push({ date: a.date, state: next });
    }
    empTimeline.set(empNo, timeline);
  }
  const empAt = (empNo: string, date: string) => stateAt(empTimeline.get(empNo), date);
  const retireDate = (empNo: string) =>
    empTimeline.get(empNo)?.find((t) => t.state.status === "terminated")?.date ?? null;

  for (const [empNo, r] of retirees) {
    const timeline = empTimeline.get(empNo);
    if (!timeline?.length) {
      issue(S.retirees, r.row, "사번", "구조: 발령 이력에 이 사원의 입사 행이 없습니다.");
    } else if (!retireDate(empNo)) {
      issue(S.retirees, r.row, "사번", "구조: 발령 이력에 이 사원의 퇴사 행이 없습니다.");
    }
    if (r.hireDate) {
      plan.retirees.push({ empNo, name: r.name, hireDate: r.hireDate });
    }
  }

  // ---- 겸직 이력 ----
  const concurrentsBy = new Map<string, { start: string; end: string; row: number }[]>();
  for (const r of parsed.concurrents) {
    for (const column of ["사번", "겸직 조직", "시작일"]) {
      if (text(r.cells[column]) === "") {
        issue(S.concurrents, r.row, column, `필수값 없음: ${column}을(를) 적으세요.`);
      }
    }
    const empNo = text(r.cells.사번);
    const orgNo = text(r.cells["겸직 조직"]);
    const start = pastDate(S.concurrents, r, "시작일");
    const endCell = pastDate(S.concurrents, r, "종료일");
    if (empNo && !current.has(empNo) && !retirees.has(empNo)) {
      issue(
        S.concurrents,
        r.row,
        "사번",
        `코드 없음: 기준일 재직자나 퇴사자 시트에 없는 사번입니다("${empNo}").`,
      );
      continue;
    }
    if (orgNo && !knownOrg(orgNo)) {
      issue(
        S.concurrents,
        r.row,
        "겸직 조직",
        `코드 없음: 조직 목록에 없는 조직입니다("${orgNo}"). 드롭다운에서 고르세요. 현재 조직은 기준일 경로로, 없어진 조직은 [과거]가 붙은 경로로 나옵니다.`,
      );
      continue;
    }
    if (!empNo || !orgNo || !start) continue;
    shownCode(S.concurrents, r, "겸직 조직", orgNo);
    const duty = codeAt(S.concurrents, r, "직책", "duty", start);
    const s = empAt(empNo, start);
    if (!s || s.status === "terminated") {
      issue(
        S.concurrents,
        r.row,
        "시작일",
        "구조: 시작일에 재직 중이 아닌 사원입니다(입사 전이거나 퇴사 후).",
      );
      continue;
    }
    if (!orgAt(orgNo, start)) {
      issue(
        S.concurrents,
        r.row,
        "겸직 조직",
        `구조: "${orgLabel.get(orgNo) ?? orgNo}"은(는) ${start}에 없는 조직입니다(신설 전이거나 폐지됨).`,
      );
      continue;
    }
    // 종료일이 비면 퇴사자는 퇴사 전날까지, 재직자는 기준일 전날까지(기준일부터는 표준 이관 내용)
    const retired = retireDate(empNo);
    const limit = retired ? dayBefore(retired) : lastDay;
    if (endCell && endCell < start) {
      issue(S.concurrents, r.row, "종료일", "날짜: 종료일이 시작일보다 빠릅니다.");
      continue;
    }
    if (endCell && endCell > limit) {
      issue(S.concurrents, r.row, "종료일", "구조: 종료일이 퇴사일 이후입니다.");
      continue;
    }
    const end = endCell ?? limit;
    const key = `${empNo}|${orgNo}`;
    const list = concurrentsBy.get(key) ?? [];
    if (list.some((p) => p.start <= end && start <= p.end)) {
      issue(
        S.concurrents,
        r.row,
        "시작일",
        "겸직 중복: 같은 사원이 같은 조직에 겹치는 기간으로 두 번 있습니다.",
      );
      continue;
    }
    list.push({ start, end, row: r.row });
    concurrentsBy.set(key, list);
    plan.empFacts.push({
      empNo,
      dimension: "concurrent",
      orgNo,
      code: duty ? { kind: "duty", name: duty } : undefined,
      effectiveFrom: start,
      effectiveTo: end,
    });
    const base = current.get(empNo);
    const orgId = plan.currentOrgIds.get(orgNo);
    if (base && !endCell && !(orgId && base.concurrentOrgIds.includes(orgId))) {
      warnings.push({
        sheet: S.concurrents,
        row: r.row,
        column: "종료일",
        message: `기준일 비교: 기준일에는 이 겸직이 없어 ${lastDay}에 끝난 것으로 봅니다.`,
      });
    }
  }

  // ---- 조직이 끝나는 날 남은 주 소속 인원 ----
  for (const [no, timeline] of orgTimeline) {
    const closing = timeline.find((t) => !t.state.open);
    if (!closing) continue;
    const left = [...empTimeline.keys()].filter((empNo) => {
      const s = empAt(empNo, closing.date);
      return s && s.status !== "terminated" && s.orgNo === no;
    });
    if (left.length > 0) {
      issue(
        closing.o.sheet,
        closing.o.r.row,
        closing.o.column,
        `구조: 폐지하는 날(${closing.date}) 주 소속 인원 ${left.length}명이 남아 있습니다(${left.slice(0, 5).join(", ")}${left.length > 5 ? " 등" : ""}). 재배치 발령을 먼저 넣으세요.`,
      );
    }
  }

  // ---- 기준일 상태와 비교(PRD 14.4-12: 경고만), 기준일에 없는 값은 기준일에 끝낸다 ----
  const ITEMS: [keyof EmpState["codes"], string][] = [
    ["grade", "직급"],
    ["position", "직위"],
    ["duty", "직책"],
    ["job", "직무"],
    ["employment_type", "고용형태"],
  ];
  const codeName = (id: string | null | undefined) =>
    id ? (ctx.codes.find((c) => c.id === id)?.name ?? null) : null;
  let withoutHistory = 0;
  for (const base of ctx.employees) {
    const past = empAt(base.empNo, lastDay);
    if (!past) {
      withoutHistory += 1;
      continue;
    }
    const diff: string[] = [];
    if (past.status !== base.status) diff.push("재직 상태");
    if ((past.orgNo ? plan.currentOrgIds.get(past.orgNo) : null) !== base.orgId) diff.push("소속");
    for (const [kind, label] of ITEMS) {
      const pastValue = past.codes[kind] ?? null;
      const baseValue = codeName(base.codes[kind]);
      if (pastValue !== baseValue) diff.push(label);
      if (pastValue && !baseValue) {
        plan.empFacts.push({
          empNo: base.empNo,
          dimension: kind as Exclude<CodeKind, "org_unit">,
          ended: true,
          effectiveFrom: baseDate,
        });
      }
    }
    // 오류가 있으면 그 오류 때문에 생긴 차이일 수 있어 경고하지 않는다(고친 뒤 다시 검증하면 나옴)
    if (diff.length > 0 && errors.length === 0) {
      const last = byEmp.get(base.empNo)?.at(-1)?.r.row ?? null;
      warnings.push({
        sheet: S.appointments,
        row: last,
        column: null,
        message: `기준일 비교: ${base.empNo} ${base.name}의 기준일 전날 상태가 기준일 상태와 다릅니다(${diff.join(", ")}). 기준일에 바뀐 것으로 봅니다.`,
      });
    }
  }
  if (withoutHistory > 0 && empTimeline.size > 0) {
    warnings.push({
      sheet: S.appointments,
      row: null,
      column: null,
      message: `과거 이력 없음: 기준일 재직자 ${withoutHistory}명은 발령 이력이 없어 기준일 전 날짜 조회에 나오지 않습니다.`,
    });
  }

  if (orgRows.length === 0 && appRows.length === 0 && parsed.orgHistory.length === 0) {
    if (parsed.appointments.length === 0) {
      issue("", null, null, "올릴 내용 없음: 조직 이력이나 발령 이력을 한 행 이상 적으세요.");
    }
  }

  const summary: HistorySummary = {
    newCodes: plan.newCodes.length,
    pastOrgs: plan.pastOrgNos.length,
    orgRows: parsed.orgHistory.length,
    retirees: parsed.retirees.length,
    employeesWithHistory: [...empTimeline.keys()].filter((n) => current.has(n)).length,
    employeesWithoutHistory: withoutHistory,
    appointments: parsed.appointments.length,
    concurrents: parsed.concurrents.length,
  };
  return { errors, warnings, plan, summary };
}
