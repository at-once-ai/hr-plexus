import { LIMITS, tooLongMessage } from "@/lib/input";
import { orgCodeProblem } from "@/modules/core-hr";
import { fillCodes, fillEmpNos, personMismatch, splitPersons } from "./auto-numbers";
import { AUTO_CODE, NOT_IN_LIST, orgPath } from "./org-labels";
import {
  type CodeKind,
  EMPLOYEE_CODE_COLUMNS,
  MAX_EMPLOYEES,
  MAX_ORGS,
  ORG_KIND,
  SHEET,
  STATUS,
} from "./sheets";
import { dateValue, type Issue, type ParsedFile, type Row, text } from "./workbook";

// 표준 이관 검증(PRD 14.4-12): 필수값, 중복, 코드, 날짜, 구조. 오류는 첫 오류에서 멈추지 않고 모두 모은다.
// 여기서 통과한 계획은 반영 단계에서 0-2 확정 규칙 검사를 한 번 더 거친다.

export type ExistingCode = { id: string; kind: CodeKind; code: string; name: string };

export type Plan = {
  codes: { kind: CodeKind; code: string; name: string; isLeader: boolean }[];
  // 상위 조직이 먼저 오도록 정렬
  orgs: {
    // 고르는 이름(회사 아래 전체 경로)
    no: string;
    // 조직 코드. null이면 자동 부여
    code: string | null;
    name: string;
    parentNo: string | null;
    unit: string | null;
    kind: "regular" | "temporary";
    endDate: string | null;
  }[];
  employees: {
    empNo: string;
    name: string;
    hireDate: string;
    orgNo: string;
    codes: Partial<Record<CodeKind, string>>;
    status: "active" | "leave";
    // 휴직 마지막 날(복직 예정일 전날)
    leaveEndDate: string | null;
  }[];
  concurrents: { empNo: string; orgNo: string; duty: string | null; endDate: string | null }[];
};

export type Summary = {
  codes: number;
  orgs: number;
  employees: number;
  onLeave: number;
  concurrents: number;
};

// 고르는 이름 길이 상한: "상위 조직 이름 > 조직 이름"
const ORG_LABEL_MAX = LIMITS.name * 2 + 3;

const LABEL: Record<CodeKind, string> = {
  org_unit: "조직 단위",
  grade: "직급",
  position: "직위",
  duty: "직책",
  job: "직무",
  employment_type: "고용형태",
};

const dayBefore = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

export function validatePlan(
  parsed: ParsedFile,
  opts: {
    baseDate: string;
    existingCodes: ExistingCode[];
    orgCodes?: Set<string>;
    empNos?: Set<string>;
  },
): { errors: Issue[]; plan: Plan; summary: Summary } {
  const { baseDate } = opts;
  const errors: Issue[] = [];
  const issue = (sheet: string, row: number | null, column: string | null, message: string) =>
    errors.push({ sheet, row, column, message });

  // 같은 값이 여러 행에 있으면 모든 행에 오류를 단다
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

  const date = (sheet: string, r: Row, column: string) => {
    const value = dateValue(r.cells[column]);
    if (value === undefined) {
      issue(sheet, r.row, column, "날짜 형식: 2024-03-01처럼 실제 있는 날짜로 적으세요.");
    }
    return value ?? null;
  };

  // ---- 길이 상한(PRD 14.4-13) ----
  const LENGTHS: Record<string, [string, number][]> = {
    [SHEET.orgs]: [
      ["조직 이름", LIMITS.name],
      ["상위 조직", ORG_LABEL_MAX],
    ],
    [SHEET.employees]: [
      ["사번", LIMITS.code],
      ["이름", LIMITS.name],
      ["소속 조직", ORG_LABEL_MAX],
    ],
    [SHEET.concurrents]: [
      ["사번", LIMITS.code],
      ["겸직 조직", ORG_LABEL_MAX],
    ],
  };
  const sheets: [string, Row[]][] = [
    [SHEET.orgs, parsed.orgs],
    [SHEET.employees, parsed.employees],
    [SHEET.concurrents, parsed.concurrents],
  ];
  for (const [sheet, rows] of sheets) {
    for (const r of rows) {
      for (const [column, max] of LENGTHS[sheet]) {
        if (text(r.cells[column]).length > max) {
          issue(sheet, r.row, column, `길이 초과: ${tooLongMessage(column, max)}`);
        }
      }
    }
  }
  for (const c of parsed.codes) {
    if (c.code.length > LIMITS.code) {
      issue(
        SHEET.codes,
        c.row,
        `${LABEL[c.kind]} 코드`,
        `길이 초과: ${tooLongMessage("코드", LIMITS.code)}`,
      );
    }
    if (c.name.length > LIMITS.name) {
      issue(
        SHEET.codes,
        c.row,
        `${LABEL[c.kind]} 이름`,
        `길이 초과: ${tooLongMessage("이름", LIMITS.name)}`,
      );
    }
  }

  // ---- 코드표 ----
  const plan: Plan = { codes: [], orgs: [], employees: [], concurrents: [] };
  // 빈 코드는 종류별 접두어 + 순번으로 채운다(v1.17)
  fillCodes(parsed.codes, opts.existingCodes);
  for (const c of parsed.codes) {
    if (!c.name)
      issue(SHEET.codes, c.row, `${LABEL[c.kind]} 이름`, "필수값 없음: 이름을 적으세요.");
    if (c.leader && c.leader !== "예" && c.leader !== "아니오") {
      issue(SHEET.codes, c.row, "직책 조직장", "값 오류: 조직장은 '예' 또는 '아니오'로 적으세요.");
    }
  }
  for (const kind of Object.keys(LABEL) as CodeKind[]) {
    const rows = parsed.codes.filter((c) => c.kind === kind);
    duplicates(
      rows,
      (c) => c.code,
      (c) => issue(SHEET.codes, c.row, `${LABEL[kind]} 코드`, `코드 중복: "${c.code}"`),
    );
    duplicates(
      rows,
      (c) => c.name,
      (c) => issue(SHEET.codes, c.row, `${LABEL[kind]} 이름`, `코드 이름 중복: "${c.name}"`),
    );
  }
  // 이미 등록된 코드: 코드와 이름이 같으면 그대로 쓰고, 어긋나면 오류
  const names = new Map<CodeKind, Set<string>>();
  for (const kind of Object.keys(LABEL) as CodeKind[]) names.set(kind, new Set());
  for (const e of opts.existingCodes) names.get(e.kind)?.add(e.name);
  for (const c of parsed.codes) {
    if (!c.code || !c.name) continue;
    const sameCode = opts.existingCodes.find((e) => e.kind === c.kind && e.code === c.code);
    const sameName = opts.existingCodes.find((e) => e.kind === c.kind && e.name === c.name);
    if (sameCode && sameCode.name !== c.name) {
      issue(
        SHEET.codes,
        c.row,
        `${LABEL[c.kind]} 코드`,
        `코드 중복: "${c.code}"는 이미 "${sameCode.name}"(으)로 등록돼 있습니다.`,
      );
    } else if (sameName && sameName.code !== c.code) {
      issue(
        SHEET.codes,
        c.row,
        `${LABEL[c.kind]} 이름`,
        `코드 이름 중복: "${c.name}"은 이미 코드 "${sameName.code}"로 등록돼 있습니다.`,
      );
    } else if (!sameCode) {
      plan.codes.push({ kind: c.kind, code: c.code, name: c.name, isLeader: c.leader === "예" });
    }
    names.get(c.kind)?.add(c.name);
  }
  const codeName = (sheet: string, r: Row, column: string, kind: CodeKind) => {
    const value = text(r.cells[column]);
    if (value && !names.get(kind)?.has(value)) {
      issue(sheet, r.row, column, `코드 없음: 코드표에 없는 ${LABEL[kind]}입니다("${value}").`);
    }
    return value || null;
  };

  // ---- 조직 ----
  if (parsed.orgs.length > MAX_ORGS) {
    issue(
      SHEET.orgs,
      null,
      null,
      `크기 제한: 조직은 ${MAX_ORGS.toLocaleString()}개까지 올릴 수 있습니다.`,
    );
  }
  // 조직은 회사 아래 전체 경로로 고른다(PRD 14.4-12 v1.15): "개발본부", "개발본부 > 기획팀"
  const labels = parsed.orgs.map((r) =>
    orgPath(text(r.cells["조직 이름"]), text(r.cells["상위 조직"])),
  );
  const orgNos = new Set(labels.filter((_, i) => text(parsed.orgs[i].cells["조직 이름"])));
  duplicates(
    parsed.orgs.map((r, i) => ({ row: r.row, label: labels[i] })),
    (o) => o.label,
    (o) =>
      issue(
        SHEET.orgs,
        o.row,
        "조직 이름",
        `조직 이름 중복: "${o.label}" 조직이 두 개 있습니다. 같은 상위 조직 아래에 같은 이름을 두지 마세요.`,
      ),
  );
  // 조직 코드: 기본은 비워 두고(자동 부여) 관리 코드가 있으면 적는다(14.4-6)
  const codeOfLabel = new Map<string, string>();
  parsed.orgs.forEach((r, i) => {
    const code = text(r.cells["조직 코드"]);
    if (!code) return;
    const problem = orgCodeProblem(code);
    if (problem) issue(SHEET.orgs, r.row, "조직 코드", `값 오류: ${problem}`);
    else if (opts.orgCodes?.has(code)) {
      issue(
        SHEET.orgs,
        r.row,
        "조직 코드",
        `조직 코드 중복: "${code}"는 이미 쓰고 있는 코드입니다.`,
      );
    }
    codeOfLabel.set(labels[i], code);
  });
  duplicates(
    parsed.orgs,
    (r) => text(r.cells["조직 코드"]),
    (r) => issue(SHEET.orgs, r.row, "조직 코드", `조직 코드 중복: "${text(r.cells["조직 코드"])}"`),
  );
  const orgRef = (sheet: string, r: Row, column: string) => {
    const no = text(r.cells[column]);
    if (no && !orgNos.has(no)) {
      issue(
        sheet,
        r.row,
        column,
        `코드 없음: 조직 시트에 없는 조직입니다("${no}"). 드롭다운에서 고르세요.`,
      );
    }
    // 옆 칸(VLOOKUP 수식)에 보이는 조직 코드가 고른 조직의 코드와 같은지
    const codeColumn = `${column} 코드`;
    const shown = text(r.cells[codeColumn]);
    if (no && orgNos.has(no) && shown && shown !== NOT_IN_LIST) {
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
    return no;
  };
  const orgRows: Plan["orgs"] = [];
  parsed.orgs.forEach((r, i) => {
    const no = labels[i];
    const name = text(r.cells["조직 이름"]);
    if (!name) issue(SHEET.orgs, r.row, "조직 이름", "필수값 없음: 조직 이름을 적으세요.");
    const parentNo = orgRef(SHEET.orgs, r, "상위 조직") || null;
    if (parentNo && parentNo === no) {
      issue(SHEET.orgs, r.row, "상위 조직", "구조: 자기 자신을 상위 조직으로 둘 수 없습니다.");
    }
    const unit = codeName(SHEET.orgs, r, "조직 단위", "org_unit");
    const kindText = text(r.cells["조직 유형"]);
    const kind = kindText === "" ? "regular" : ORG_KIND[kindText as keyof typeof ORG_KIND];
    if (!kind)
      issue(SHEET.orgs, r.row, "조직 유형", "값 오류: 조직 유형은 '정규' 또는 '한시'로 적으세요.");
    const endDate = date(SHEET.orgs, r, "종료일");
    if (endDate && kind !== "temporary") {
      issue(SHEET.orgs, r.row, "종료일", "구조: 종료일은 한시 조직에만 넣을 수 있습니다.");
    }
    if (endDate && endDate <= baseDate) {
      issue(
        SHEET.orgs,
        r.row,
        "종료일",
        `날짜: 한시 조직 종료일은 이관 기준일(${baseDate})보다 뒤여야 합니다.`,
      );
    }
    const code = text(r.cells["조직 코드"]) || null;
    orgRows.push({ no, code, name, parentNo, unit, kind: kind ?? "regular", endDate });
  });
  // 상위 조직 순환: 상위를 따라 올라가다 자기에게 돌아오면 오류
  const parentOf = new Map(orgRows.map((o) => [o.no, o.parentNo]));
  const rowOf = new Map(parsed.orgs.map((r, i) => [labels[i], r.row]));
  for (const o of orgRows) {
    if (!o.no || o.parentNo === o.no) continue;
    const seen = new Set([o.no]);
    let p = o.parentNo;
    while (p && parentOf.has(p)) {
      if (seen.has(p)) {
        if (p === o.no) {
          issue(
            SHEET.orgs,
            rowOf.get(o.no) ?? null,
            "상위 조직",
            "구조: 상위 조직이 서로를 가리켜 순환합니다.",
          );
        }
        break;
      }
      seen.add(p);
      p = parentOf.get(p) ?? null;
    }
  }
  // 상위 조직부터 만들도록 정렬
  const placed = new Set<string>();
  const visit = (o: Plan["orgs"][number], depth: number) => {
    if (placed.has(o.no) || depth > orgRows.length) return;
    const parent = o.parentNo ? orgRows.find((x) => x.no === o.parentNo) : undefined;
    if (parent) visit(parent, depth + 1);
    placed.add(o.no);
    plan.orgs.push(o);
  };
  for (const o of orgRows) visit(o, 0);

  // ---- 사원 ----
  if (parsed.employees.length > MAX_EMPLOYEES) {
    issue(
      SHEET.employees,
      null,
      null,
      `크기 제한: 사원은 ${MAX_EMPLOYEES.toLocaleString()}명까지 올릴 수 있습니다.`,
    );
  }
  // 빈 사번은 입사연도 + 순번으로 채운다(v1.17, 엑셀 사번 칸 수식과 같은 규칙)
  fillEmpNos(parsed.employees, opts.empNos ?? []);
  duplicates(
    parsed.employees,
    (r) => text(r.cells.사번),
    (r) => issue(SHEET.employees, r.row, "사번", `사번 중복: "${text(r.cells.사번)}"`),
  );
  const empNos = new Set<string>();
  for (const r of parsed.employees) {
    const required = ["이름", "입사일", "소속 조직", "재직 상태"];
    for (const column of required) {
      if (text(r.cells[column]) === "") {
        issue(SHEET.employees, r.row, column, `필수값 없음: ${column}을(를) 적으세요.`);
      }
    }
    const empNo = text(r.cells.사번);
    if (empNo) empNos.add(empNo);
    const hireDate = date(SHEET.employees, r, "입사일");
    if (hireDate && hireDate > baseDate) {
      issue(
        SHEET.employees,
        r.row,
        "입사일",
        `날짜: 입사일이 이관 기준일(${baseDate})보다 늦습니다. 입사 예정자는 이관 뒤 입사 등록으로 넣으세요.`,
      );
    }
    const orgNo = orgRef(SHEET.employees, r, "소속 조직");
    const codes: Partial<Record<CodeKind, string>> = {};
    for (const [column, kind] of Object.entries(EMPLOYEE_CODE_COLUMNS)) {
      const name = codeName(SHEET.employees, r, column, kind);
      if (name) codes[kind] = name;
    }
    const statusText = text(r.cells["재직 상태"]);
    const status = STATUS[statusText as keyof typeof STATUS];
    if (statusText === "퇴사") {
      issue(
        SHEET.employees,
        r.row,
        "재직 상태",
        "값 오류: 퇴사자는 표준 이관 대상이 아닙니다(과거 이력 이관에서 올립니다).",
      );
    } else if (statusText && !status) {
      issue(
        SHEET.employees,
        r.row,
        "재직 상태",
        "값 오류: 재직 상태는 '재직' 또는 '휴직'으로 적으세요.",
      );
    }
    const returnDate = date(SHEET.employees, r, "복직 예정일");
    if (returnDate && status !== "leave") {
      issue(
        SHEET.employees,
        r.row,
        "복직 예정일",
        "구조: 복직 예정일은 휴직자에게만 넣을 수 있습니다.",
      );
    } else if (returnDate && returnDate <= baseDate) {
      issue(
        SHEET.employees,
        r.row,
        "복직 예정일",
        `날짜: 복직 예정일은 이관 기준일(${baseDate})보다 뒤여야 합니다.`,
      );
    }
    plan.employees.push({
      empNo,
      name: text(r.cells.이름),
      hireDate: hireDate ?? "",
      orgNo,
      codes,
      status: status ?? "active",
      leaveEndDate: returnDate ? dayBefore(returnDate) : null,
    });
  }

  // ---- 겸직 ----
  // 사원은 "사번 이름"으로 고를 수 있다. 사번만 남기고 이름은 확인한다(v1.18)
  const writtenNames = splitPersons(parsed.concurrents);
  const nameOf = new Map(plan.employees.map((e) => [e.empNo, e.name]));
  duplicates(
    parsed.concurrents,
    (r) =>
      text(r.cells.사번) && text(r.cells["겸직 조직"])
        ? `${text(r.cells.사번)}|${text(r.cells["겸직 조직"])}`
        : "",
    (r) =>
      issue(
        SHEET.concurrents,
        r.row,
        "겸직 조직",
        "겸직 중복: 같은 사원이 같은 조직에 두 번 있습니다.",
      ),
  );
  for (const r of parsed.concurrents) {
    const empNo = text(r.cells.사번);
    const mismatch = personMismatch(empNo, writtenNames.get(r.row), nameOf.get(empNo));
    if (mismatch) issue(SHEET.concurrents, r.row, "사번", mismatch);
    if (!empNo) issue(SHEET.concurrents, r.row, "사번", "필수값 없음: 사번을 적으세요.");
    else if (!empNos.has(empNo)) {
      issue(
        SHEET.concurrents,
        r.row,
        "사번",
        `코드 없음: 사원 시트에 없는 사번입니다("${empNo}").`,
      );
    }
    if (!text(r.cells["겸직 조직"])) {
      issue(SHEET.concurrents, r.row, "겸직 조직", "필수값 없음: 겸직 조직을 고르세요.");
    }
    const orgNo = orgRef(SHEET.concurrents, r, "겸직 조직");
    const duty = codeName(SHEET.concurrents, r, "직책", "duty");
    const endDate = date(SHEET.concurrents, r, "종료일");
    if (endDate && endDate <= baseDate) {
      issue(
        SHEET.concurrents,
        r.row,
        "종료일",
        `날짜: 겸직 종료일은 이관 기준일(${baseDate})보다 뒤여야 합니다.`,
      );
    }
    plan.concurrents.push({ empNo, orgNo, duty, endDate });
  }

  if (parsed.orgs.length === 0 && parsed.employees.length === 0) {
    issue("", null, null, "올릴 내용 없음: 조직이나 사원을 한 명 이상 적으세요.");
  }

  const summary: Summary = {
    codes: parsed.codes.length,
    orgs: parsed.orgs.length,
    employees: parsed.employees.length,
    onLeave: plan.employees.filter((e) => e.status === "leave").length,
    concurrents: parsed.concurrents.length,
  };
  return { errors, plan, summary };
}
