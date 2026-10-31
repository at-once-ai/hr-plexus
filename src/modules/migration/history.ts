import type { Tx } from "@/db/client";
import { asSystem, recordAudit, requirePermission, todayOf } from "@/modules/auth";
import {
  addHistoryCode,
  addHistoryEmployees,
  addHistoryFacts,
  addHistoryOrgs,
  CoreHrError,
  confirmHistory,
  employeesAsOf,
  flattenOrgChart,
  historyCorrectionCount,
  historyInfo,
  listCodes,
  migrationInfo,
  orgChartAsOf,
  orgPath,
  revertHistory,
  startHistory,
} from "@/modules/core-hr";
import { buildHistoryTemplate } from "./history-template";
import {
  type HistoryContext,
  type HistoryPlan,
  type HistorySummary,
  validateHistory,
} from "./history-validate";
import { orgLabels, PATH_SEPARATOR } from "./org-labels";
import { HISTORY_SHEET, MAX_FILE_BYTES } from "./sheets";
import { type Issue, readHistoryFile, sortIssues } from "./workbook";

// 과거 이력 이관(PRD 14.4-12, 0-5b). 전사 범위 HR 담당자가 한다.
// 검증: 파일을 읽고 규칙을 확인한 뒤, 오류가 없으면 실제 반영을 저장점 안에서 시험해 보고 되돌린다.
// 반영: 책임 동의를 받고 같은 검증을 다시 한 뒤 "과거 이력 이관" 건 1개로 바로 확정한다. 이벤트는 내지 않는다.
// 되돌리기: 건 전체를 지운다(14.4-4 예외). 올린 파일은 메모리에서만 읽고 저장하지 않는다.

// 반영 전에 동의받는 안내(PRD 14.4-12). 문구를 바꾸면 판을 올린다(누가 어느 문구에 동의했는지 구분).
export const CONSENT_VERSION = "2026-10-31";
export const CONSENT_TEXT =
  "과거 이력은 표준 제공 범위가 아니며, 이 데이터로 생긴 문제는 운영사 책임이 아니고 대응은 별도 유지보수비가 발생합니다.";

export type HistoryResult = {
  ok: boolean;
  errors: Issue[];
  warnings: Issue[];
  summary: HistorySummary | null;
  changeId?: string;
};
export type HistoryInput = { file: Uint8Array; consent?: boolean };

const TITLE = "과거 이력 이관";

// 과거 이력 화면 첫 상태
export async function historyStatus(tx: Tx) {
  await requirePermission(tx, "hr.all", { action: "migration.history.status" });
  return asSystem(tx, async () => {
    const migration = await migrationInfo(tx);
    const history = await historyInfo(tx);
    return {
      baseDate: migration?.baseDate ?? null,
      history: history
        ? {
            changeId: history.changeId,
            from: history.from,
            corrections: await historyCorrectionCount(tx, history.changeId),
          }
        : null,
      canUpload: !!migration && !history,
      today: await todayOf(tx),
    };
  });
}

// 기준일의 조직·사원·코드(시스템 문맥에서 부른다)
async function loadContext(tx: Tx, baseDate: string) {
  const root = await orgChartAsOf(tx, baseDate);
  const orgs = flattenOrgChart(root).filter((o) => !o.isRoot);
  const codes = await listCodes(tx);
  const people = await employeesAsOf(tx, baseDate);
  const later = await employeesAsOf(tx, await todayOf(tx));
  const ctx: HistoryContext = {
    baseDate,
    rootOrgId: root.id,
    codes: codes.map((c) => ({
      id: c.id,
      kind: c.kind,
      code: c.code,
      name: c.name,
      validFrom: c.validFrom,
      validTo: c.validTo,
    })),
    orgs: new Map(
      orgs.map((o) => [
        o.id,
        {
          id: o.id,
          name: o.name,
          parentId: o.parentId === root.id ? null : o.parentId,
          unitId: o.unit?.id ?? null,
        },
      ]),
    ),
    employees: people.map((p) => ({
      id: p.employeeId,
      empNo: p.empNo,
      name: p.name,
      hireDate: p.hireDate,
      status: p.status,
      orgId: p.primaryOrgId,
      codes: {
        grade: p.gradeId,
        position: p.positionId,
        duty: p.dutyId,
        job: p.jobId,
        employment_type: p.employmentTypeId,
      },
      concurrentOrgIds: p.concurrents.map((c) => c.orgId),
    })),
    takenEmpNos: new Set([...people, ...later].map((p) => p.empNo)),
  };
  // 현재 조직은 기준일 이름으로 고른다(PRD 14.4-12 v1.14). 같은 이름이면 "상위 > 이름",
  // 그래도 겹치면 회사 아래 전체 경로. 순서는 조직도 순서
  const nameOf = new Map(orgs.map((o) => [o.id, o.name]));
  const paths = orgs.map((o) => orgPath(root, o.id) ?? [root.name, o.name]);
  const labels = orgLabels(
    orgs.map((o) => ({ name: o.name, parent: nameOf.get(o.parentId ?? "") ?? "" })),
  );
  const count = new Map<string, number>();
  for (const l of labels) count.set(l, (count.get(l) ?? 0) + 1);
  const numbered = orgs.map((o, i) => ({
    no: (count.get(labels[i]) ?? 0) > 1 ? paths[i].slice(1).join(PATH_SEPARATOR) : labels[i],
    path: paths[i].join(PATH_SEPARATOR),
    id: o.id,
  }));
  return { ctx, numbered, codes };
}

export async function historyTemplate(tx: Tx) {
  await requirePermission(tx, "hr.all", { action: "migration.history.template" });
  return asSystem(tx, async () => {
    const migration = await migrationInfo(tx);
    if (!migration) {
      throw new CoreHrError(
        "NO_MIGRATION",
        "표준 데이터 이관을 마친 고객사만 과거 이력을 올릴 수 있습니다.",
      );
    }
    const { numbered, codes } = await loadContext(tx, migration.baseDate);
    return buildHistoryTemplate({
      baseDate: migration.baseDate,
      orgs: numbered,
      codes: codes.map((c) => ({
        kind: c.kind,
        code: c.code,
        name: c.name,
        isLeader: c.isLeader,
        validFrom: c.validFrom === "1900-01-01" ? null : c.validFrom,
        validTo: c.validTo,
      })),
    });
  });
}

export async function validateHistoryMigration(tx: Tx, input: HistoryInput) {
  return run(tx, input, "validate");
}

export async function applyHistoryMigration(tx: Tx, input: HistoryInput) {
  return run(tx, input, "apply");
}

class DryRun extends Error {}

type Checked = HistoryResult & { plan: HistoryPlan | null; ctx: HistoryContext | null };

const fail = (message: string, column: string | null = null): Checked => ({
  ok: false,
  errors: [{ sheet: "", row: null, column, message }],
  warnings: [],
  summary: null,
  plan: null,
  ctx: null,
});

async function run(tx: Tx, input: HistoryInput, mode: "validate" | "apply") {
  const action = `migration.history.${mode}`;
  await requirePermission(tx, "hr.all", { action });
  const consented = mode === "apply" && input.consent === true;
  const result =
    mode === "apply" && !consented
      ? fail("책임 동의: 안내에 동의해야 반영할 수 있습니다.")
      : await asSystem(tx, () => check(tx, input));
  if (result.ok && result.plan && result.ctx) {
    const { plan, ctx } = result;
    try {
      await tx.transaction(async (sp) => {
        result.changeId = await load(sp, plan, ctx);
        if (mode === "validate") throw new DryRun();
      });
    } catch (error) {
      if (!(error instanceof DryRun)) {
        if (!(error instanceof CoreHrError)) throw error;
        result.ok = false;
        result.changeId = undefined;
        result.errors.push({
          sheet: "",
          row: null,
          column: null,
          message: `반영 규칙: ${error.message}`,
        });
      }
    }
    if (mode === "validate") result.changeId = undefined;
  }
  const { plan: _plan, ctx: _ctx, ...out } = result;
  const sheets = Object.values(HISTORY_SHEET);
  out.errors = sortIssues(out.errors, sheets);
  out.warnings = sortIssues(out.warnings, sheets);
  await recordAudit(tx, {
    action,
    targetType: out.changeId ? "change" : undefined,
    targetId: out.changeId,
    detail: {
      ok: out.ok,
      errors: out.errors.length,
      warnings: out.warnings.length,
      summary: out.summary,
      ...(consented ? { consent: { version: CONSENT_VERSION, agreedAt: new Date() } } : {}),
    },
  });
  return out as HistoryResult;
}

async function check(
  tx: Tx,
  input: HistoryInput,
): Promise<
  HistoryResult & { plan: HistoryPlan | null; ctx: HistoryContext | null; changeId?: string }
> {
  if (input.file.byteLength > MAX_FILE_BYTES) {
    return fail("크기 제한: 파일은 10MB까지 올릴 수 있습니다.");
  }
  const migration = await migrationInfo(tx);
  if (!migration) {
    return fail("이관 불가: 표준 데이터 이관을 마친 고객사만 과거 이력을 올릴 수 있습니다.");
  }
  if (await historyInfo(tx)) {
    return fail("이관 불가: 이미 반영된 과거 이력이 있습니다. 다시 올리려면 먼저 되돌리세요.");
  }
  const { parsed, errors, warnings } = await readHistoryFile(input.file);
  if (!parsed) return { ok: false, errors, warnings, summary: null, plan: null, ctx: null };
  const { ctx } = await loadContext(tx, migration.baseDate);
  const validated = validateHistory(parsed, ctx);
  const allErrors = [...errors, ...validated.errors];
  return {
    ok: allErrors.length === 0,
    errors: allErrors,
    warnings: [...warnings, ...validated.warnings],
    summary: validated.summary,
    plan: allErrors.length === 0 ? validated.plan : null,
    ctx,
  };
}

// 권한 확인을 마친 뒤 시스템 문맥으로 넣는다. 작성자·확정자는 로그인 사용자로 기록된다.
async function load(tx: Tx, plan: HistoryPlan, ctx: HistoryContext) {
  return asSystem(tx, async () => {
    const changeId = await startHistory(tx, { from: plan.from, title: TITLE });

    const codeIds = new Map(ctx.codes.map((c) => [`${c.kind}|${c.name}`, c.id]));
    for (const c of plan.newCodes) {
      codeIds.set(`${c.kind}|${c.name}`, await addHistoryCode(tx, changeId, c));
    }
    const codeId = (ref: { kind: string; name: string } | null | undefined) =>
      ref === undefined ? undefined : ref === null ? null : codeIds.get(`${ref.kind}|${ref.name}`);

    const pastIds = await addHistoryOrgs(tx, changeId, plan.pastOrgNos.length);
    const orgIds = new Map(plan.currentOrgIds);
    plan.pastOrgNos.forEach((no, i) => {
      orgIds.set(no, pastIds[i]);
    });
    const orgId = (no: string) => orgIds.get(no) as string;

    const retireeIds = await addHistoryEmployees(tx, changeId, plan.retirees);
    const employeeIds = new Map(ctx.employees.map((e) => [e.empNo, e.id]));
    plan.retirees.forEach((r, i) => {
      employeeIds.set(r.empNo, retireeIds[i]);
    });

    await addHistoryFacts(tx, changeId, {
      org: plan.orgFacts.map((f) => ({
        orgId: orgId(f.orgNo),
        dimension: f.dimension,
        textValue: f.textValue,
        refOrgId:
          f.parentNo === undefined ? undefined : f.parentNo ? orgId(f.parentNo) : ctx.rootOrgId,
        codeId: codeId(f.code),
        effectiveFrom: f.effectiveFrom,
      })),
      emp: plan.empFacts.map((f) => {
        const org = f.orgNo ? orgId(f.orgNo) : undefined;
        return {
          employeeId: employeeIds.get(f.empNo) as string,
          dimension: f.dimension,
          slot: f.dimension === "concurrent" ? `concurrent:${org}` : f.dimension,
          textValue: f.textValue,
          orgId: org,
          codeId: codeId(f.code),
          ended: f.ended ?? false,
          effectiveFrom: f.effectiveFrom,
          effectiveTo: f.effectiveTo,
        };
      }),
    });
    await confirmHistory(tx, changeId);
    return changeId;
  });
}

// 건 전체 되돌리기(PRD 14.4-12). 사유가 필요하고, 그 데이터에 한 정정 건수를 감사 로그에 남긴다.
export async function revertHistoryMigration(tx: Tx, input: { reason: string }) {
  await requirePermission(tx, "hr.all", { action: "migration.history.revert" });
  const history = await asSystem(tx, () => historyInfo(tx));
  if (!history) {
    throw new CoreHrError("NO_HISTORY", "되돌릴 과거 이력이 없습니다.");
  }
  const corrections = await historyCorrectionCount(tx, history.changeId);
  await revertHistory(tx, history.changeId, { reason: input.reason });
  await recordAudit(tx, {
    action: "migration.history.revert",
    targetType: "change",
    targetId: history.changeId,
    detail: { reason: input.reason, corrections },
  });
}
