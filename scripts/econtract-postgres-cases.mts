import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { recordAudit, removeRole, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { ContractDrafts } from "@/modules/econtract";
import { contractDrafts, contractRevisions } from "@/modules/econtract/schema";
import { changeEndDate, listPeriods } from "@/modules/subscription";
import { afterAuditWrite } from "@/test/audit-interleave";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { syntheticContractTerms } from "@/test/econtract-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function econtractPostgresCases(db: Db, race: Race) {
  const c = await setupAuthCompany(db),
    other = await setupAuthCompany(db);
  for (const company of [c, other]) await subscribeForTest(db, company.tenantId, ["econtract"]);
  const keys = { active: "pg_test", keys: new Map([["pg_test", randomBytes(32)]]) };
  const service = new ContractDrafts(() => keys);
  const input = {
    employeeId: c.people.a1,
    employeeUserId: c.users.a1,
    companySignerId: c.users.exec,
    terms: syntheticContractTerms(),
  };
  const draft = await c.as("hrAll", (tx) => service.create(tx, input));
  for (const role of ["a1", "admin", "exec", "lead1", "lead2", "m2"] as const) {
    await assert.rejects(c.as(role, (tx) => service.get(tx, draft.id)));
    assert.deepEqual(await c.as(role, (tx) => tx.select().from(contractRevisions)), []);
  }
  assert.equal(
    (await c.as("hrSales", (tx) => service.get(tx, draft.id))).snapshot.employee.name,
    "나영업",
  );
  await assert.rejects(other.as("hrAll", (tx) => service.get(tx, draft.id)));
  assert.deepEqual(await c.run((tx) => tx.select().from(contractRevisions)), []);
  console.log("전자계약 PG1 현재HR범위·타역할/시스템/타고객사 본문차단 통과");

  const updated = await race(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await service.revise(tx, draft.id, 1, { ...input.terms, monthlyWage: 4_000_000 });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        return service.revise(tx, draft.id, 1, input.terms);
      }),
  );
  assert.equal(updated[0].status, "fulfilled");
  assert.equal(updated[1].status, "rejected");
  if (updated[1].status === "rejected") assert.equal(updated[1].reason.code, "CONFLICT");
  assert.equal((await c.as("hrAll", (tx) => service.get(tx, draft.id))).revision, 2);
  assert.equal(
    (await c.as("hrAll", (tx) => service.get(tx, draft.id, 1))).snapshot.terms.monthlyWage,
    3_000_000,
  );
  console.log("전자계약 PG2 실제잠금대기 동시수정충돌·기존판보존 통과");

  const removed = await race(
    (ready, gate) =>
      c.as("admin", async (tx) => {
        await removeRole(tx, c.users.hrSales, "hr");
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        return service.revise(tx, draft.id, 2, input.terms);
      }),
  );
  assert.equal(removed[0].status, "fulfilled");
  assert.equal(removed[1].status, "rejected");
  console.log("전자계약 PG3 실제잠금대기 HR역할회수선행시수정차단 통과");

  let crossings = 0;
  const cross = async () => {
    await other.run((tx) => recordAudit(tx, { action: "synthetic.econtract.cross" }));
    crossings++;
  };
  await c.as("hrAll", (tx) => service.revise(afterAuditWrite(tx, cross), draft.id, 2, input.terms));
  assert.ok(crossings > 0);
  const [v3] = await db
    .select()
    .from(contractRevisions)
    .where(eq(contractRevisions.documentId, draft.id))
    .then((rows) => rows.filter((row) => row.revision === 3));
  const audit = await db.select().from(auditLogs).where(eq(auditLogs.targetId, draft.id));
  assert.ok(
    audit.some(
      (row) =>
        row.action === "econtract.revise" && row.writeTransactionId === v3.writeTransactionId,
    ),
  );
  assert.ok(!JSON.stringify(audit).includes("합성 직원 주소"));
  console.log("전자계약 PG4 savepoint·다른고객사 감사교차쓰기 뒤 현재트랜잭션판/감사연결 통과");

  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx
        .update(contractRevisions)
        .set({ sealed: v3.sealed })
        .where(eq(contractRevisions.documentId, draft.id)),
    ),
  );
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx.delete(contractRevisions).where(eq(contractRevisions.documentId, draft.id)),
    ),
  );
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx.update(contractDrafts).set({ status: "cancelled" }).where(eq(contractDrafts.id, draft.id)),
    ),
  );
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx
        .insert(contractRevisions)
        .values({ documentId: draft.id, revision: 4, sealed: v3.sealed, createdBy: c.users.hrAll }),
    ),
  );
  assert.equal((await c.as("hrAll", (tx) => service.get(tx, draft.id))).revision, 3);
  console.log("전자계약 PG5 직접SQL 불변판·감사없는상태/포인터없는판 커밋거부·원복 통과");

  await assert.rejects(
    c.as("hrAll", (tx) => service.create(tx, { ...input, companySignerId: other.users.exec })),
  );
  await c.as("hrAll", (tx) => service.cancel(tx, draft.id, 3));
  await withContext(
    db,
    c.tenantId,
    { kind: "system" },
    async (tx) => {
      const period = (await listPeriods(tx)).find((p) => p.module === "econtract");
      if (!period) throw new Error("합성 구독 누락");
      await changeEndDate(tx, {
        subscriptionId: period.id,
        endDate: TODAY,
        reason: "합성 종료",
        expectedVersion: period.version,
      });
    },
    { today: TODAY },
  );
  await assert.rejects(c.as("hrAll", (tx) => service.get(tx, draft.id), { today: "2026-10-31" }));
  await withContext(
    db,
    c.tenantId,
    { kind: "user", userId: c.users.hrAll },
    async (tx) => {
      const result = await tx.execute(sql`select count(*) as n from econtract_revisions`);
      assert.equal(Number(result.rows[0].n), 0);
    },
    { today: "2026-10-31" },
  );
  console.log("전자계약 PG6 당사자고객사경계·취소·구독종료후본문차단 통과");

  const nextInput = {
    employeeId: other.people.a1,
    employeeUserId: other.users.a1,
    companySignerId: other.users.exec,
    terms: syntheticContractTerms(),
  };
  const fail = async () => {
    throw new Error("합성 내부 쓰기 실패");
  };
  const recovered = await other.as("hrAll", async (tx) => {
    await assert.rejects(
      service.create(afterAuditWrite(tx, fail), nextInput),
      /합성 내부 쓰기 실패/,
    );
    const created = await service.create(tx, nextInput);
    await assert.rejects(
      service.revise(afterAuditWrite(tx, fail), created.id, 1, nextInput.terms),
      /합성 내부 쓰기 실패/,
    );
    await service.revise(tx, created.id, 1, nextInput.terms);
    await assert.rejects(
      service.cancel(afterAuditWrite(tx, fail), created.id, 2),
      /합성 내부 쓰기 실패/,
    );
    return created;
  });
  const documents = await db
    .select()
    .from(contractDrafts)
    .where(eq(contractDrafts.tenantId, other.tenantId));
  assert.equal(documents.length, 1);
  assert.equal(documents[0].revision, 2);
  assert.equal(documents[0].status, "draft");
  const versions = await db
    .select()
    .from(contractRevisions)
    .where(eq(contractRevisions.tenantId, other.tenantId));
  assert.deepEqual(versions.map((v) => v.revision).sort(), [1, 2]);
  const recoveredLogs = await db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.targetId, recovered.id));
  assert.deepEqual(recoveredLogs.map((a) => a.action).sort(), [
    "econtract.create",
    "econtract.revise",
  ]);
  console.log("전자계약 PG7 내부savepoint실패복구후외부커밋·실패본문/판/감사/포인터미잔존 통과");
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local role operator_archive_check_owner`);
    const result = await tx.execute(
      sql`select exists(select 1 from econtract_drafts where tenant_id=${other.tenantId}) as present`,
    );
    assert.equal(result.rows[0].present, true);
    const versions = await tx.execute(
      sql`select exists(select 1 from econtract_revisions where tenant_id=${other.tenantId}) as present`,
    );
    assert.equal(versions.rows[0].present, true);
  });
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select sealed from econtract_revisions`);
    }),
  );
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select employee_id from econtract_drafts`);
    }),
  );
  console.log(
    "전자계약 PG8 고객사정리검사전용역할은tenant_id만/본문·당사자열거부 통과(신규8종/실제잠금경합2종 포함)",
  );
}
