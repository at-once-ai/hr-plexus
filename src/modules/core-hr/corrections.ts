import { eq } from "drizzle-orm";
import { DateCache, validateClosures } from "./changes";
import { CoreHrError } from "./errors";
import { corrections, empFacts, employees, orgFacts } from "./schema";
import type { Tx } from "./tenant";

// 정정(PRD 14.4-3): 입력 실수를 바로잡는다. 새 이력을 만들지 않고 값을 고치며,
// 변경 전후 값·수정자·사유를 정정 이력에 남긴다. 승인 절차는 없다.

type Options = { reason: string; correctedBy?: string };

function requireReason(reason: string) {
  if (!reason?.trim()) {
    throw new CoreHrError("REASON_REQUIRED", "정정 사유를 입력하세요.");
  }
}

async function record(
  tx: Tx,
  targetType: string,
  targetId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  opts: Options,
) {
  const fields = Object.keys(after).filter((k) => before[k] !== after[k]);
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
  requireReason(opts.reason);
  const [before] = await tx.select().from(employees).where(eq(employees.id, employeeId));
  if (!before) throw new CoreHrError("NOT_FOUND", "사원을 찾을 수 없습니다.");
  await record(tx, "employee", employeeId, before, values, opts);
  try {
    await tx.update(employees).set(values).where(eq(employees.id, employeeId));
  } catch (error) {
    duplicateGuard(error);
  }
}

export async function correctEmpFact(
  tx: Tx,
  factId: string,
  values: { orgId?: string; codeId?: string; effectiveFrom?: string; effectiveTo?: string | null },
  opts: Options,
) {
  requireReason(opts.reason);
  const [before] = await tx.select().from(empFacts).where(eq(empFacts.id, factId));
  if (!before) throw new CoreHrError("NOT_FOUND", "이력을 찾을 수 없습니다.");
  await record(tx, "emp_fact", factId, before, values, opts);
  await tx.transaction(async (sp) => {
    try {
      await sp.update(empFacts).set(values).where(eq(empFacts.id, factId));
    } catch (error) {
      duplicateGuard(error);
    }
    const orgIds = [before.orgId, values.orgId].filter((id): id is string => !!id);
    await validateClosures(sp, orgIds, new DateCache(sp));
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
  requireReason(opts.reason);
  const [before] = await tx.select().from(orgFacts).where(eq(orgFacts.id, factId));
  if (!before) throw new CoreHrError("NOT_FOUND", "이력을 찾을 수 없습니다.");
  await record(tx, "org_fact", factId, before, values, opts);
  await tx.transaction(async (sp) => {
    try {
      await sp.update(orgFacts).set(values).where(eq(orgFacts.id, factId));
    } catch (error) {
      duplicateGuard(error);
    }
    await validateClosures(sp, [before.orgId], new DateCache(sp));
  });
}

export async function listCorrections(tx: Tx, targetId: string) {
  return tx.select().from(corrections).where(eq(corrections.targetId, targetId));
}
