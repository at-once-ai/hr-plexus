import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { econtractKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { recordAudit, recordView, todayOf } from "@/modules/auth";
import { employeeAsOf, getTenant } from "@/modules/core-hr";
import { requireSubscribed } from "@/modules/subscription";
import { seal, unseal } from "./crypto";
import { contractDrafts, contractRevisions } from "./schema";
import {
  ContractError,
  type ContractTerms,
  contractTerms,
  expectedRevision,
  NOTICE,
  nextRevision,
  TEMPLATE,
  UUID,
} from "./terms";

type Snapshot = {
  company: string;
  employee: { name: string; empNo: string; org: string | null; hireDate: string };
  capturedOn: string;
  terms: ContractTerms;
};
const unavailable = () =>
  new ContractError("NOT_FOUND", "계약을 찾을 수 없거나 사용할 권한이 없습니다.");
const conflict = () =>
  new ContractError("CONFLICT", "계약이 변경되었거나 취소됐습니다. 다시 확인하세요.");

async function context(tx: Tx) {
  await requireSubscribed(tx, "econtract");
  const result = await tx.execute(
    sql`select app_tenant_id() as tenant, app_user_id() as actor, app_econtract_actor() as ok`,
  );
  const row = result.rows[0] as { tenant: string; actor: string; ok: boolean };
  if (!row.ok) throw unavailable();
  return row;
}
async function parties(tx: Tx, employee: string, employeeUser: string, companySigner: string) {
  if (
    ![employee, employeeUser, companySigner].every((id) => typeof id === "string" && UUID.test(id))
  )
    throw unavailable();
  const result = await tx.execute(
    sql`select app_econtract_parties(${employee}::uuid, ${employeeUser}::uuid, ${companySigner}::uuid) as ok`,
  );
  if (!(result.rows[0] as { ok: boolean }).ok) throw unavailable();
}
async function document(tx: Tx, id: string) {
  if (typeof id !== "string" || !UUID.test(id)) throw unavailable();
  const [row] = await tx.select().from(contractDrafts).where(eq(contractDrafts.id, id));
  if (!row) throw unavailable();
  return row;
}

// UI/요청/서명/발송을 아직 노출하지 않는 1-8a 기반 서비스.
export class ContractDrafts {
  constructor(private readonly keys: () => RecordKeys = econtractKeys) {}

  async create(
    tx: Tx,
    input: { employeeId: string; employeeUserId: string; companySignerId: string; terms: unknown },
  ) {
    await lockTimeline(tx);
    const c = await context(tx);
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new ContractError("INPUT", "계약 입력을 확인하세요.");
    await parties(tx, input.employeeId, input.employeeUserId, input.companySignerId);
    const terms = contractTerms(input.terms);
    const date = await todayOf(tx);
    const employee = await employeeAsOf(tx, input.employeeId, date);
    if (!employee || employee.status === "terminated") throw unavailable();
    const snapshot: Snapshot = {
      company: (await getTenant(tx)).name,
      employee: {
        name: employee.name,
        empNo: employee.empNo,
        org: employee.org?.name ?? null,
        hireDate: employee.hireDate,
      },
      capturedOn: date,
      terms,
    };
    const id = randomUUID();
    const sealed = seal(snapshot, { tenant: c.tenant, document: id, revision: 1 }, this.keys());
    await tx.transaction(async (sp) => {
      await sp.insert(contractDrafts).values({
        id,
        employeeId: input.employeeId,
        employeeUserId: input.employeeUserId,
        companySignerId: input.companySignerId,
        template: TEMPLATE,
        revision: 1,
        createdBy: c.actor,
      });
      await sp
        .insert(contractRevisions)
        .values({ documentId: id, revision: 1, sealed, createdBy: c.actor });
      await recordAudit(sp, {
        action: "econtract.create",
        targetType: "econtract",
        targetId: id,
        detail: { revision: 1 },
      });
    });
    return { id, revision: 1 };
  }

  private async snapshot(tx: Tx, tenant: string, id: string, revision: number) {
    const [row] = await tx
      .select()
      .from(contractRevisions)
      .where(and(eq(contractRevisions.documentId, id), eq(contractRevisions.revision, revision)));
    if (!row) throw unavailable();
    return unseal<Snapshot>(row.sealed, { tenant, document: id, revision }, this.keys());
  }

  async get(tx: Tx, id: string, revision?: number) {
    const c = await context(tx);
    const row = await document(tx, id);
    const number = revision ?? row.revision;
    expectedRevision(number);
    if (number > row.revision) throw unavailable();
    const snapshot = await this.snapshot(tx, c.tenant, row.id, number);
    await recordView(tx, {
      action: "econtract.view",
      targetType: "econtract",
      targetId: row.id,
      detail: { revision: number },
    });
    return {
      id: row.id,
      status: row.status,
      revision: number,
      currentRevision: row.revision,
      template: TEMPLATE,
      testOnly: true as const,
      notice: NOTICE,
      snapshot,
    };
  }

  async revise(tx: Tx, id: string, expected: number, input: unknown) {
    await lockTimeline(tx);
    const c = await context(tx);
    const row = await document(tx, id);
    expectedRevision(expected);
    if (row.status !== "draft" || row.revision !== expected) throw conflict();
    const revision = nextRevision(expected);
    await parties(tx, row.employeeId, row.employeeUserId, row.companySignerId);
    const terms = contractTerms(input);
    const previous = await this.snapshot(tx, c.tenant, row.id, expected);
    const sealed = seal(
      { ...previous, terms },
      { tenant: c.tenant, document: row.id, revision },
      this.keys(),
    );
    await tx.transaction(async (sp) => {
      await sp
        .insert(contractRevisions)
        .values({ documentId: row.id, revision, sealed, createdBy: c.actor });
      await recordAudit(sp, {
        action: "econtract.revise",
        targetType: "econtract",
        targetId: row.id,
        detail: { revision },
      });
      await sp.update(contractDrafts).set({ revision }).where(eq(contractDrafts.id, row.id));
    });
    return { id: row.id, revision };
  }

  async cancel(tx: Tx, id: string, expected: number) {
    await lockTimeline(tx);
    await context(tx);
    const row = await document(tx, id);
    expectedRevision(expected);
    if (row.status !== "draft" || row.revision !== expected) throw conflict();
    await tx.transaction(async (sp) => {
      await recordAudit(sp, {
        action: "econtract.cancel",
        targetType: "econtract",
        targetId: row.id,
        detail: { revision: expected },
      });
      await sp
        .update(contractDrafts)
        .set({ status: "cancelled" })
        .where(eq(contractDrafts.id, row.id));
    });
  }
}
