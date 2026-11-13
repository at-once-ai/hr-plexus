import ExcelJS from "exceljs";
import type { Tx } from "@/db/client";
import { asSystem, recordAudit, requirePermission, todayOf } from "@/modules/auth";
import {
  addConcurrent,
  addHires,
  addOrgCreate,
  CoreHrError,
  confirmChange,
  createChange,
  createCode,
  existingEmpNos,
  existingOrgCodes,
  hasCoreHrData,
  listCodes,
  migrationInfo,
} from "@/modules/core-hr";
import { CODE_FIRST_ROW, type CodeKind, MAX_FILE_BYTES, SHEET } from "./sheets";
import { buildTemplate } from "./template";
import { type ExistingCode, type Plan, type Summary, validatePlan } from "./validate";
import { type Issue, readFile, sortIssues } from "./workbook";
import { writeWorkbook } from "./workbook-output";

// 표준 데이터 이관(PRD 14.4-12).
// 검증: 파일을 읽고 규칙을 확인한 뒤, 오류가 없으면 실제 반영을 저장점 안에서 시험해 보고 되돌린다
//       (0-2 확정 규칙 위반도 검증 단계에서 알려 주기 위해).
// 반영: 같은 검증을 다시 하고 통과하면 "데이터 이관" 일괄 건 1개로 만들어 바로 확정한다.
// 올린 파일은 메모리에서만 읽고 저장하지 않는다. 감사 로그에는 건수만 남긴다.
// 하는 사람은 시스템 관리자다. 이관 전에는 사원이 없어 HR 담당자 계정을 만들 수 없다(PRD v1.10.1).

export type MigrationResult = {
  ok: boolean;
  errors: Issue[];
  warnings: Issue[];
  summary: Summary | null;
  // 반영한 이관 건
  changeId?: string;
};

export type MigrationInput = { file: Uint8Array; baseDate: string };

export async function migrationTemplate(tx: Tx) {
  await requirePermission(tx, "admin", { action: "migration.template" });
  return buildTemplate();
}

// 이관 화면 첫 상태: 이관했으면 기준일, 아직이면 이관할 수 있는지(비어 있는 고객사)
export async function migrationStatus(tx: Tx) {
  await requirePermission(tx, "admin", { action: "migration.status" });
  return asSystem(tx, async () => {
    const done = await migrationInfo(tx);
    return {
      baseDate: done?.baseDate ?? null,
      canMigrate: !done && !(await hasCoreHrData(tx)),
      today: await todayOf(tx),
    };
  });
}

export async function validateMigration(tx: Tx, input: MigrationInput) {
  return run(tx, input, "validate");
}

export async function applyMigration(tx: Tx, input: MigrationInput) {
  return run(tx, input, "apply");
}

class DryRun extends Error {}

async function run(tx: Tx, input: MigrationInput, mode: "validate" | "apply") {
  const action = `migration.${mode}`;
  await requirePermission(tx, "admin", { action });
  // 권한 확인 뒤에는 고객사 전체를 봐야 하므로(코드표, 비어 있는지) 시스템 문맥으로 처리한다
  const result = await asSystem(tx, () => check(tx, input));
  if (result.ok && result.plan) {
    try {
      await tx.transaction(async (sp) => {
        result.changeId = await load(sp, result.plan as Plan, input.baseDate);
        if (mode === "validate") throw new DryRun();
      });
    } catch (error) {
      if (!(error instanceof DryRun)) {
        if (!(error instanceof CoreHrError)) throw error;
        result.ok = false;
        result.changeId = undefined;
        result.errors.push(ruleIssue(error));
      }
    }
    if (mode === "validate") result.changeId = undefined;
  }
  const { plan: _plan, ...out } = result;
  out.errors = sortIssues(out.errors, Object.values(SHEET));
  out.warnings = sortIssues(out.warnings, Object.values(SHEET));
  await recordAudit(tx, {
    action,
    targetType: out.changeId ? "change" : undefined,
    targetId: out.changeId,
    detail: {
      baseDate: input.baseDate,
      ok: out.ok,
      errors: out.errors.length,
      warnings: out.warnings.length,
      summary: out.summary,
    },
  });
  return out as MigrationResult;
}

async function check(
  tx: Tx,
  input: MigrationInput,
): Promise<MigrationResult & { plan: Plan | null }> {
  const fail = (message: string, column: string | null = null) => ({
    ok: false,
    errors: [{ sheet: "", row: null, column, message }],
    warnings: [],
    summary: null,
    plan: null,
  });
  if (input.file.byteLength > MAX_FILE_BYTES) {
    return fail("크기 제한: 파일은 10MB까지 올릴 수 있습니다.");
  }
  const today = await todayOf(tx);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.baseDate)) {
    return fail("날짜 형식: 이관 기준일을 2026-11-01처럼 고르세요.", "이관 기준일");
  }
  if (input.baseDate > today) {
    return fail(`날짜: 이관 기준일은 오늘(${today})보다 늦을 수 없습니다.`, "이관 기준일");
  }
  if (await hasCoreHrData(tx)) {
    return fail(
      "이관 불가: 이미 사원이나 조직이 있는 고객사입니다. 표준 이관은 처음 한 번만 할 수 있습니다.",
    );
  }
  const { parsed, errors, warnings } = await readFile(input.file);
  if (!parsed) return { ok: false, errors, warnings, summary: null, plan: null };
  const existingCodes: ExistingCode[] = (await listCodes(tx)).map((c) => ({
    id: c.id,
    kind: c.kind,
    code: c.code,
    name: c.name,
  }));
  const validated = validatePlan(parsed, {
    baseDate: input.baseDate,
    existingCodes,
    orgCodes: await existingOrgCodes(tx),
    empNos: await existingEmpNos(tx),
  });
  const allErrors = [...errors, ...validated.errors];
  return {
    ok: allErrors.length === 0,
    errors: allErrors,
    warnings,
    summary: validated.summary,
    plan: allErrors.length === 0 ? validated.plan : null,
  };
}

// 권한 확인을 마친 뒤 시스템 문맥으로 넣는다(아직 확정 전인 사원·조직도 다뤄야 함).
// 작성자·확정자는 로그인 사용자로 기록된다.
async function load(tx: Tx, plan: Plan, baseDate: string) {
  return asSystem(tx, async () => {
    const codeIds = new Map<string, string>();
    const key = (kind: CodeKind, name: string) => `${kind}|${name}`;
    for (const c of await listCodes(tx)) codeIds.set(key(c.kind, c.name), c.id);
    for (const c of plan.codes) {
      codeIds.set(key(c.kind, c.name), await createCode(tx, c));
    }
    const codeId = (kind: CodeKind, name: string | null | undefined) =>
      name ? codeIds.get(key(kind, name)) : undefined;

    const changeId = await createChange(tx, {
      kind: "migration",
      effectiveDate: baseDate,
      title: "데이터 이관",
    });
    const orgIds = new Map<string, string>();
    for (const o of plan.orgs) {
      const id = await addOrgCreate(tx, changeId, {
        name: o.name,
        code: o.code ?? undefined,
        parentId: o.parentNo ? orgIds.get(o.parentNo) : undefined,
        unitId: codeId("org_unit", o.unit),
        kind: o.kind,
        endDate: o.endDate ?? undefined,
      });
      orgIds.set(o.no, id);
    }
    const ids = await addHires(
      tx,
      changeId,
      plan.employees.map((e) => ({
        empNo: e.empNo,
        name: e.name,
        hireDate: e.hireDate,
        orgId: orgIds.get(e.orgNo) as string,
        gradeId: codeId("grade", e.codes.grade),
        positionId: codeId("position", e.codes.position),
        dutyId: codeId("duty", e.codes.duty),
        jobId: codeId("job", e.codes.job),
        employmentTypeId: codeId("employment_type", e.codes.employment_type),
        status: e.status,
        leaveEndDate: e.leaveEndDate ?? undefined,
      })),
    );
    const employeeIds = new Map(plan.employees.map((e, i) => [e.empNo, ids[i]]));
    for (const c of plan.concurrents) {
      await addConcurrent(tx, changeId, employeeIds.get(c.empNo) as string, {
        orgId: orgIds.get(c.orgNo) as string,
        dutyId: codeId("duty", c.duty),
        endDate: c.endDate ?? undefined,
      });
    }
    await confirmChange(tx, changeId);
    return changeId;
  });
}

// 반영 단계의 규칙 위반(예: 한시 조직이 끝나는 날에 주 소속 인원이 남음)을 오류 항목으로
function ruleIssue(error: CoreHrError): Issue {
  return { sheet: "", row: null, column: null, message: `반영 규칙: ${error.message}` };
}

// 원본 파일에 "오류" 열과 "오류 목록" 시트를 붙인 파일. 다시 올릴 때 이전 오류 표시는 덮어쓴다.
export async function errorFile(file: Uint8Array, issues: Issue[]) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(file) as unknown as ArrayBuffer);
  const old = wb.getWorksheet("오류 목록");
  if (old) wb.removeWorksheet(old.id);

  for (const [sheet, list] of Map.groupBy(
    issues.filter((i) => i.row !== null),
    (i) => i.sheet,
  )) {
    const ws = wb.getWorksheet(sheet);
    if (!ws) continue;
    const headerRow = sheet === SHEET.codes ? CODE_FIRST_ROW - 1 : 1;
    let col = 0;
    ws.getRow(headerRow).eachCell((cell, c) => {
      if (cell.value === "오류") col = c;
    });
    if (col === 0) col = ws.columnCount + 1;
    for (let r = headerRow + 1; r <= ws.rowCount; r++) ws.getCell(r, col).value = null;
    ws.getCell(headerRow, col).value = "오류";
    ws.getCell(headerRow, col).font = { bold: true, color: { argb: "FFB42318" } };
    ws.getColumn(col).width = 60;
    for (const [row, rowIssues] of Map.groupBy(list, (i) => i.row as number)) {
      const cell = ws.getCell(row, col);
      cell.value = rowIssues
        .map((i) => (i.column ? `[${i.column}] ${i.message}` : i.message))
        .join("\n");
      cell.font = { color: { argb: "FFB42318" } };
      cell.alignment = { wrapText: true, vertical: "top" };
    }
  }

  const listWs = wb.addWorksheet("오류 목록");
  listWs.getRow(1).values = ["시트", "행", "열", "내용"];
  listWs.getRow(1).font = { bold: true };
  [12, 8, 16, 90].forEach((w, i) => {
    listWs.getColumn(i + 1).width = w;
  });
  for (const i of issues) listWs.addRow([i.sheet, i.row ?? "", i.column ?? "", i.message]);
  return writeWorkbook(wb);
}
