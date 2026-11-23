import { eq } from "drizzle-orm";
import { lockTimeline } from "@/db/timeline-lock";
import { LIMITS } from "@/lib/input";
import { asSystem, requireEmployeeInScope, requirePermission } from "@/modules/auth";
import { recordCorrectionEvents, recordOrgCorrectionEvents } from "./change-events";
import { DateCache, validateClosures, validateTimeline } from "./changes";
import { validateFactCodes } from "./codes";
import { CoreHrError, checkLengths } from "./errors";
import { historyFactGuard } from "./history";
import { orgCodeProblem } from "./org-codes";
import { corrections, empFacts, employees, organizations, orgFacts } from "./schema";
import type { Tx } from "./tenant";

// 정정(PRD 14.4-3): 입력 실수를 바로잡는다. 새 이력을 만들지 않고 값을 고치며,
// 변경 전후 값·수정자·사유를 정정 이력에 남긴다. 승인 절차는 없다.
// 권한(PRD 14.4-10): 사원 정정은 범위 안 사원에 대해 HR 담당자, 조직 정정은 전사 범위 HR.

type Options = { reason: string; correctedBy?: string };

function requireReason(reason: string) {
  if (!reason?.trim()) {
    throw new CoreHrError("REASON_REQUIRED", "정정 사유를 입력하세요.");
  }
  checkLengths([["정정 사유", reason, LIMITS.text]]);
}

async function record(
  tx: Tx,
  targetType: string,
  targetId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  opts: Options,
) {
  const fields = Object.keys(after).filter((k) => after[k] !== undefined && before[k] !== after[k]);
  if (fields.length === 0) throw new CoreHrError("NO_CHANGE", "바뀐 값이 없습니다.");
  await tx.insert(corrections).values(
    fields.map((field) => ({
      targetType,
      targetId,
      field,
      beforeValue: before[field] ?? null,
      afterValue: after[field] ?? null,
      reason: opts.reason,
      correctedBy: opts.correctedBy,
    })),
  );
}

function duplicateGuard(error: unknown): never {
  const text = String((error as { cause?: unknown })?.cause ?? error);
  if (text.includes("duplicate key") || text.includes("23505")) {
    throw new CoreHrError("DUPLICATE_SAME_DAY", "정정하면 같은 항목·같은 효력일 이력이 겹칩니다.");
  }
  throw error;
}

export async function correctEmployee(
  tx: Tx,
  employeeId: string,
  values: { name?: string; empNo?: string },
  opts: Options,
) {
  await requirePermission(tx, "hr", { action: "correction" });
  await lockTimeline(tx);
  await requireEmployeeInScope(tx, employeeId, { action: "correction" });
  requireReason(opts.reason);
  checkLengths([
    ["이름", values.name, LIMITS.name],
    ["사번", values.empNo, LIMITS.code],
  ]);
  const [before] = await tx.select().from(employees).where(eq(employees.id, employeeId));
  if (!before) throw new CoreHrError("NOT_FOUND", "사원을 찾을 수 없습니다.");
  await tx.transaction(async (sp) => {
    await record(sp, "employee", employeeId, before, values, opts);
    try {
      await sp.update(employees).set(values).where(eq(employees.id, employeeId));
    } catch (error) {
      duplicateGuard(error);
    }
  });
}

export async function correctEmpFact(
  tx: Tx,
  factId: string,
  values: { orgId?: string; codeId?: string; effectiveFrom?: string; effectiveTo?: string | null },
  opts: Options,
) {
  await requirePermission(tx, "hr", { action: "correction" });
  await lockTimeline(tx);
  requireReason(opts.reason);
  const [before] = await tx.select().from(empFacts).where(eq(empFacts.id, factId));
  if (!before) throw new CoreHrError("NOT_FOUND", "이력을 찾을 수 없습니다.");
  await requireEmployeeInScope(tx, before.employeeId, { action: "correction" });
  const history = await historyFactGuard(tx, before.changeId, values);
  await tx.transaction(async (sp) => {
    const date = values.effectiveFrom ?? before.effectiveFrom;
    const codeId = values.codeId ?? before.codeId;
    await validateFactCodes(sp, [{ dimension: before.dimension, codeId, effectiveFrom: date }]);
    const orgId = values.orgId ?? before.orgId;
    if (orgId && !before.ended && !(await new DateCache(sp).orgsAt(date)).has(orgId)) {
      throw new CoreHrError("ORG_NOT_OPEN", "효력일에 쓸 수 없는 조직입니다.");
    }
    await record(sp, "emp_fact", factId, before, values, opts);
    try {
      await sp
        .update(empFacts)
        .set({
          ...values,
          ...(before.dimension === "concurrent" && values.orgId
            ? { slot: `concurrent:${values.orgId}` }
            : {}),
        })
        .where(eq(empFacts.id, factId));
    } catch (error) {
      duplicateGuard(error);
    }
    const orgIds = [before.orgId, values.orgId].filter((id): id is string => !!id);
    // 규칙 검사와 이벤트 기록은 고객사 전체를 봐야 한다
    await asSystem(sp, async () => {
      const cache = new DateCache(sp);
      await validateClosures(sp, orgIds, cache);
      if (before.active) await validateTimeline(sp, [date, before.effectiveFrom].sort()[0], cache);
      const [after] = await sp.select().from(empFacts).where(eq(empFacts.id, factId));
      // 과거 이력 건의 정정은 이벤트를 내지 않는다(PRD 14.4-11 예외)
      if (!history) await recordCorrectionEvents(sp, before, after);
    });
  });
}

// 조직 코드 정정(PRD 14.4-6 v1.15): 전사 범위 HR만, 사유 필수. 시스템 안의 연결은 조직 ID라 이력은 그대로다.
export async function correctOrgCode(tx: Tx, orgId: string, code: string, opts: Options) {
  await requirePermission(tx, "hr.all", { action: "correction" });
  await lockTimeline(tx);
  requireReason(opts.reason);
  const problem = orgCodeProblem(code);
  if (problem) throw new CoreHrError("INVALID_ORG_CODE", problem);
  const [before] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
  if (!before) throw new CoreHrError("NOT_FOUND", "조직을 찾을 수 없습니다.");
  await tx.transaction(async (sp) => {
    await record(sp, "organization", orgId, before, { code }, opts);
    try {
      await sp.update(organizations).set({ code }).where(eq(organizations.id, orgId));
    } catch (error) {
      const text = String((error as { cause?: unknown })?.cause ?? error);
      if (text.includes("duplicate key") || text.includes("23505")) {
        throw new CoreHrError("ORG_CODE_TAKEN", `이미 사용 중인 조직 코드입니다("${code}").`);
      }
      throw error;
    }
  });
}

export async function correctOrgFact(
  tx: Tx,
  factId: string,
  values: {
    textValue?: string;
    codeId?: string;
    effectiveFrom?: string;
    effectiveTo?: string | null;
  },
  opts: Options,
) {
  await requirePermission(tx, "hr.all", { action: "correction" });
  await lockTimeline(tx);
  requireReason(opts.reason);
  checkLengths([["조직 이름", values.textValue, LIMITS.name]]);
  const [before] = await tx.select().from(orgFacts).where(eq(orgFacts.id, factId));
  if (!before) throw new CoreHrError("NOT_FOUND", "이력을 찾을 수 없습니다.");
  const history = await historyFactGuard(tx, before.changeId, values);
  await tx.transaction(async (sp) => {
    const date = values.effectiveFrom ?? before.effectiveFrom;
    const codeId = values.codeId ?? before.codeId;
    await validateFactCodes(sp, [{ dimension: before.dimension, codeId, effectiveFrom: date }]);
    await record(sp, "org_fact", factId, before, values, opts);
    try {
      await sp.update(orgFacts).set(values).where(eq(orgFacts.id, factId));
    } catch (error) {
      duplicateGuard(error);
    }
    await asSystem(sp, async () => {
      const cache = new DateCache(sp);
      await validateClosures(sp, [before.orgId], cache);
      if (before.active) await validateTimeline(sp, [date, before.effectiveFrom].sort()[0], cache);
      const [after] = await sp.select().from(orgFacts).where(eq(orgFacts.id, factId));
      if (!history) await recordOrgCorrectionEvents(sp, before, after);
    });
  });
}

export async function listCorrections(tx: Tx, targetId: string) {
  await requirePermission(tx, "hr", { action: "correction.list" });
  return tx.select().from(corrections).where(eq(corrections.targetId, targetId));
}
