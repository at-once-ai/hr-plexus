import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { disableUser, enableUser, recordAudit, removeRole, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { ContractDrafts, ContractTemplates, contractViews } from "@/modules/econtract";
import { BUILTIN } from "@/modules/econtract/builtin";
import {
  contractDrafts,
  contractRequests,
  contractRevisions,
  contractTemplates,
  contractTemplateVersions,
} from "@/modules/econtract/schema";
import { changeEndDate, listPeriods } from "@/modules/subscription";
import { afterAuditWrite } from "@/test/audit-interleave";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { EMPLOYMENT, syntheticContent } from "@/test/econtract-fixture";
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
    template: EMPLOYMENT,
    content: syntheticContent(),
  };
  const draft = await c.as("hrAll", (tx) => service.create(tx, input));
  for (const role of ["a1", "admin", "exec", "lead1", "lead2", "m2"] as const) {
    await assert.rejects(c.as(role, (tx) => service.get(tx, draft.id)));
    assert.deepEqual(await c.as(role, (tx) => tx.select().from(contractRevisions)), []);
  }
  assert.equal(
    (await c.as("hrSales", (tx) => service.get(tx, draft.id))).snapshot.system["직원 이름"],
    "나영업",
  );
  await assert.rejects(other.as("hrAll", (tx) => service.get(tx, draft.id)));
  assert.deepEqual(await c.run((tx) => tx.select().from(contractRevisions)), []);
  console.log("전자계약 PG1 현재HR범위·타역할/시스템/타고객사 본문차단 통과");

  const updated = await race(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await service.revise(tx, draft.id, 1, syntheticContent({ "월 임금": "4000000" }));
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        return service.revise(tx, draft.id, 1, input.content);
      }),
  );
  assert.equal(updated[0].status, "fulfilled");
  assert.equal(updated[1].status, "rejected");
  if (updated[1].status === "rejected") assert.equal(updated[1].reason.code, "CONFLICT");
  assert.equal((await c.as("hrAll", (tx) => service.get(tx, draft.id))).revision, 2);
  assert.equal(
    (await c.as("hrAll", (tx) => service.get(tx, draft.id, 1))).snapshot.values["월 임금"],
    "3000000",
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
        return service.revise(tx, draft.id, 2, input.content);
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
  await c.as("hrAll", (tx) =>
    service.revise(afterAuditWrite(tx, cross), draft.id, 2, input.content),
  );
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
    template: EMPLOYMENT,
    content: syntheticContent(),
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
      service.revise(afterAuditWrite(tx, fail), created.id, 1, nextInput.content),
      /합성 내부 쓰기 실패/,
    );
    await service.revise(tx, created.id, 1, nextInput.content);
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
  console.log("전자계약 PG8 고객사정리검사전용역할은tenant_id만/본문·당사자열거부 통과");

  // 요청: 같은 판을 두 HR이 동시에 요청하면 하나만 남고, 요청이 먼저면 수정은 거부된다.
  const third = await setupAuthCompany(db);
  await subscribeForTest(db, third.tenantId, ["econtract"]);
  const make = () =>
    third.as("hrAll", (tx) =>
      service.create(tx, {
        employeeId: third.people.a1,
        employeeUserId: third.users.a1,
        companySignerId: third.users.exec,
        template: EMPLOYMENT,
        content: syntheticContent(),
      }),
    );
  const requestsOf = (id: string) =>
    db.select().from(contractRequests).where(eq(contractRequests.documentId, id));
  for (const second of ["request", "revise", "cancel"] as const) {
    const { id } = await make();
    const raced = await race(
      (ready, gate) =>
        third.as("hrAll", async (tx) => {
          await service.request(tx, id, 1, 7);
          ready();
          await gate;
        }),
      (mark) =>
        third.as("hrSales", async (tx) => {
          await mark(tx);
          if (second === "request") return service.request(tx, id, 1, 3);
          if (second === "revise") return service.revise(tx, id, 1, syntheticContent());
          return service.cancel(tx, id, 1);
        }),
    );
    assert.equal(raced[0].status, "fulfilled");
    assert.equal(raced[1].status, "rejected");
    if (raced[1].status === "rejected") assert.equal(raced[1].reason.code, "CONFLICT");
    const rows = await requestsOf(id);
    assert.deepEqual(
      rows.map((row) => [row.revision, row.dueOn]),
      [[1, "2026-11-06"]],
    );
  }
  console.log("전자계약 PG9 실제잠금대기 동시요청/수정/취소는 먼저 끝난 요청만 남음 통과");

  // 반대 순서: 수정이나 서명자 중지가 먼저면 옛 내용으로 요청되지 않는다.
  for (const first of ["revise", "disable"] as const) {
    const { id } = await make();
    const raced = await race(
      (ready, gate) =>
        third.as(first === "revise" ? "hrSales" : "admin", async (tx) => {
          if (first === "revise") await service.revise(tx, id, 1, syntheticContent());
          else await disableUser(tx, third.users.exec);
          ready();
          await gate;
        }),
      (mark) =>
        third.as("hrAll", async (tx) => {
          await mark(tx);
          return service.request(tx, id, 1, 7);
        }),
    );
    assert.equal(raced[0].status, "fulfilled");
    assert.equal(raced[1].status, "rejected");
    if (raced[1].status === "rejected") assert.equal(raced[1].reason.code, "CONFLICT");
    assert.deepEqual(await requestsOf(id), []);
  }
  await third.as("admin", (tx) => enableUser(tx, third.users.exec));
  console.log("전자계약 PG9b 실제잠금대기 수정/서명자중지가 먼저면 요청 거부 통과");

  const { id } = await make();
  const record = {
    documentId: id,
    revision: 1,
    dueOn: "2026-11-06",
    createdBy: third.users.hrAll,
  };
  await assert.rejects(
    third.as("hrAll", (tx) =>
      tx.update(contractDrafts).set({ status: "requested" }).where(eq(contractDrafts.id, id)),
    ),
  );
  await assert.rejects(
    third.as("hrAll", async (tx) => {
      await tx.insert(contractRequests).values(record);
      await recordAudit(tx, {
        action: "econtract.request",
        targetType: "econtract",
        targetId: id,
        detail: { revision: 1, dueOn: record.dueOn },
      });
    }),
  );
  for (const patch of [{ dueOn: "2026-11-30" }, { createdAt: new Date("2026-01-01T00:00:00Z") }])
    await assert.rejects(
      third.as("hrAll", (tx) => tx.insert(contractRequests).values({ ...record, ...patch })),
      (error: Error) => (error.cause as { code?: string })?.code === "42501",
    );
  assert.deepEqual(await requestsOf(id), []);
  await third.as("hrAll", (tx) => service.request(tx, id, 1, 7));
  await assert.rejects(third.as("hrAll", (tx) => tx.delete(contractRequests)));
  for (const role of ["a1", "exec", "admin", "lead2"] as const) {
    assert.deepEqual(await third.as(role, (tx) => tx.select().from(contractRequests)), []);
    assert.deepEqual((await third.as(role, (tx) => contractViews.list(tx, {}))).rows, []);
  }
  // lead2는 마케팅팀 담당 HR이라 계약은 못 봐도 회사 서명자는 찾을 수 있다.
  for (const role of ["a1", "exec", "admin"] as const)
    assert.deepEqual((await third.as(role, (tx) => contractViews.signers(tx, "차대"))).rows, []);
  const listed = await third.as("hrSales", (tx) => contractViews.list(tx, { query: "나영업" }));
  assert.equal(listed.rows.length, 6);
  assert.deepEqual([listed.rows[0].status, listed.rows[0].dueOn], ["requested", "2026-11-06"]);
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select due_on from econtract_requests`);
    }),
  );
  console.log("전자계약 PG10 직접SQL 요청기록/감사/기한 우회 거부·타역할 비공개·목록 통과");

  // 서식: 두 HR이 같은 판을 고치면 하나만 남고, 고친 뒤에는 옛 판으로 계약을 만들 수 없다.
  const templates = new ContractTemplates(() => keys);
  const saveTemplate = (tx: Tx, templateId: string | null, name: string) =>
    templates.save(tx, {
      id: templateId,
      kind: "employment",
      expectedRevision: 1,
      name,
      content: BUILTIN.employment,
    });
  const saved = await third.as("hrAll", (tx) => saveTemplate(tx, null, "합성 서식"));
  const contender = {
    revise: (tx: Tx) => saveTemplate(tx, saved.id, "늦은 이름"),
    create: (tx: Tx) =>
      service.create(tx, {
        employeeId: third.people.a1,
        employeeUserId: third.users.a1,
        companySignerId: third.users.exec,
        template: { id: saved.id, kind: "employment", revision: 1 },
        content: syntheticContent(),
      }),
  };
  let template = saved.id;
  for (const second of ["revise", "create"] as const) {
    if (second === "create") {
      template = (await third.as("hrAll", (tx) => saveTemplate(tx, null, "둘째 서식"))).id;
      saved.id = template;
    }
    const raced = await race(
      (ready, gate) =>
        third.as("hrAll", async (tx) => {
          await saveTemplate(tx, template, "먼저 고친 이름");
          ready();
          await gate;
        }),
      (mark) =>
        third.as("hrAll", async (tx) => {
          await mark(tx);
          return contender[second](tx);
        }),
    );
    assert.equal(raced[0].status, "fulfilled");
    assert.equal(raced[1].status, "rejected");
    if (raced[1].status === "rejected") assert.equal(raced[1].reason.code, "CONFLICT");
    const current = await third.as("hrAll", (tx) => templates.read(tx, template));
    assert.deepEqual([current.revision, current.name], [2, "먼저 고친 이름"]);
  }
  await assert.rejects(third.as("hrSales", (tx) => saveTemplate(tx, null, "권한 밖")));
  await assert.rejects(
    third.as("hrAll", (tx) =>
      tx
        .update(contractTemplates)
        .set({ status: "stopped" })
        .where(eq(contractTemplates.id, template)),
    ),
  );
  await assert.rejects(third.as("hrAll", (tx) => tx.delete(contractTemplateVersions)));
  for (const role of ["a1", "exec", "admin"] as const)
    assert.deepEqual(await third.as(role, (tx) => tx.select().from(contractTemplateVersions)), []);
  assert.deepEqual(await other.as("hrAll", (tx) => tx.select().from(contractTemplates)), []);
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select name from econtract_template_versions`);
    }),
  );
  console.log(
    "전자계약 PG11 서식 동시수정·옛판계약 거부, 직접SQL 우회·타역할/타고객사 차단 통과(신규12종/실제잠금경합9종 포함)",
  );
}
