import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { recordAudit, removeRole } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { encryptPolicyLinkManifest, encryptRegulation } from "@/modules/helpdesk/crypto";
import {
  policyClauseRegistry,
  policyDocumentOwners,
  policyLinkDocuments,
  policyLinkRequests,
  policyLinkSets,
} from "@/modules/helpdesk/link-schema";
import { PolicyPackageDrafts } from "@/modules/helpdesk/package-drafts";
import { PolicyPackageLinks } from "@/modules/helpdesk/package-links";
import { Regulations } from "@/modules/helpdesk/regulations";
import { helpdeskDocuments, helpdeskVersions } from "@/modules/helpdesk/schema";
import { afterAuditWrite } from "@/test/audit-interleave";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import {
  afterPolicyBundleUpdate,
  nextSyntheticPolicyPackage,
  syntheticPolicyPackage,
  withoutInsert,
} from "@/test/policy-package-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

const linkTables = [
  policyDocumentOwners,
  policyLinkSets,
  policyLinkDocuments,
  policyClauseRegistry,
  policyLinkRequests,
];
// 다른 누락으로 우연히 거부된 경우를 통과로 세지 않도록 DB가 알린 원인까지 확인한다.
const because = (reason: RegExp) => (error: unknown) => {
  const e = error as { message?: string; cause?: { message?: string } };
  assert.match(e.cause?.message ?? e.message ?? "", reason);
  return true;
};

export async function helpdeskLinkPostgresCases(db: Db, race: Race) {
  const old = randomBytes(32),
    newer = randomBytes(32),
    hmac = randomBytes(32);
  const keys = { active: "old", keys: new Map([["old", old]]) };
  const drafts = new PolicyPackageDrafts(
    () => keys,
    () => hmac,
  );
  const links = new PolicyPackageLinks(() => keys);
  const regulations = new Regulations(() => keys);
  async function fresh() {
    const c = await setupAuthCompany(db);
    await subscribeForTest(db, c.tenantId, ["hr_ops"]);
    const { id } = await c.as("hrAll", (tx) =>
      drafts.saveDraft(tx, {
        displayName: "PG 연결 합성",
        requestId: randomUUID(),
        draftId: null,
        expectedRevision: 0,
        packageJson: JSON.stringify(syntheticPolicyPackage(c.tenantId)),
      }),
    );
    const revise = (tx: Tx) =>
      drafts.saveDraft(tx, {
        displayName: "PG 연결 합성",
        requestId: randomUUID(),
        draftId: id,
        expectedRevision: 1,
        packageJson: JSON.stringify(nextSyntheticPolicyPackage(c.tenantId)),
      });
    return {
      ...c,
      id,
      revise,
      input: { draftId: id, expectedRevision: 1, requestId: randomUUID() },
    };
  }
  const empty = async (tenantId: string) => {
    for (const table of [...linkTables, helpdeskDocuments, helpdeskVersions])
      assert.deepEqual(await db.select().from(table).where(eq(table.tenantId, tenantId)), []);
  };

  const c = await fresh(),
    other = await fresh();
  await c.as("hrAll", (tx) => links.linkDraft(tx, c.input));
  const state = await c.as("hrAll", (tx) => links.readLinkState(tx, c.id));
  const [linked] = state.documents;
  for (const role of ["a1", "hrSales", "exec", "admin", "lead1"] as const) {
    await assert.rejects(c.as(role, (tx) => links.readLinkState(tx, c.id)));
    for (const table of linkTables)
      assert.deepEqual(await c.as(role, (tx) => tx.select().from(table)), []);
  }
  await assert.rejects(other.as("hrAll", (tx) => links.readLinkState(tx, c.id)));
  assert.deepEqual(await other.as("hrAll", (tx) => tx.select().from(policyLinkSets)), []);
  await assert.rejects(c.run((tx) => links.readLinkState(tx, c.id)));
  await assert.rejects(c.as("a1", (tx) => regulations.read(tx, linked.versionId)));
  for (const table of [
    "helpdesk_policy_document_owners",
    "helpdesk_policy_link_sets",
    "helpdesk_policy_link_documents",
    "helpdesk_policy_clause_registry",
    "helpdesk_policy_link_requests",
  ]) {
    const { rows } = await db.execute(
      sql`select count(*) filter (where has_column_privilege('operator_archive_check_owner',${table}::regclass,attname,'SELECT'))::int as allowed, bool_or(attname='tenant_id' and has_column_privilege('operator_archive_check_owner',${table}::regclass,attname,'SELECT')) as tenant from pg_attribute where attrelid=${table}::regclass and attnum>0 and not attisdropped`,
    );
    assert.deepEqual(rows[0], { allowed: 1, tenant: true });
  }
  console.log("규정연결 PG1 전사HR/타회사/5표직접RLS·직원비공개·운영사tenant_id최소권한 통과");

  const same = await fresh();
  const duplicate = await race(
    (ready, gate) =>
      same.as("hrAll", async (tx) => {
        const result = await links.linkDraft(tx, same.input);
        ready();
        await gate;
        return result;
      }),
    (mark) =>
      same.as("hrAll", async (tx) => {
        await mark(tx);
        return links.linkDraft(tx, same.input);
      }),
  );
  assert.equal(duplicate[0].status, "fulfilled");
  assert.equal(duplicate[1].status, "fulfilled");
  if (duplicate[1].status === "fulfilled")
    assert.equal((duplicate[1].value as { reused: boolean }).reused, true);
  for (const table of linkTables)
    assert.equal(
      (await db.select().from(table).where(eq(table.tenantId, same.tenantId))).length,
      1,
    );
  console.log("규정연결 PG2 동일요청 실제잠금대기·연결1회 통과");

  const twice = await fresh();
  const competing = await race(
    (ready, gate) =>
      twice.as("hrAll", async (tx) => {
        await links.linkDraft(tx, twice.input);
        ready();
        await gate;
      }),
    (mark) =>
      twice.as("hrAll", async (tx) => {
        await mark(tx);
        return links.linkDraft(tx, { ...twice.input, requestId: randomUUID() });
      }),
  );
  assert.equal(competing[0].status, "fulfilled");
  assert.equal(competing[1].status, "rejected");
  if (competing[1].status === "rejected") assert.equal(competing[1].reason.code, "CONFLICT");
  console.log("규정연결 PG3 다른요청의 같은판 동시연결 실제잠금·후행거부 통과");

  const edited = await fresh();
  const revision = await race(
    (ready, gate) =>
      edited.as("hrAll", async (tx) => {
        await edited.revise(tx);
        ready();
        await gate;
      }),
    (mark) =>
      edited.as("hrAll", async (tx) => {
        await mark(tx);
        return links.linkDraft(tx, edited.input);
      }),
  );
  assert.equal(revision[0].status, "fulfilled");
  assert.equal(revision[1].status, "rejected");
  if (revision[1].status === "rejected") assert.equal(revision[1].reason.code, "CONFLICT");
  await empty(edited.tenantId);
  console.log("규정연결 PG4 개정선행 실제잠금·오래된판연결거부/부분행0 통과");

  const removed = await fresh();
  const removal = await race(
    (ready, gate) =>
      removed.as("admin", async (tx) => {
        await removeRole(tx, removed.users.hrAll, "hr");
        ready();
        await gate;
      }),
    (mark) =>
      removed.as("hrAll", async (tx) => {
        await mark(tx);
        return links.linkDraft(tx, removed.input);
      }),
  );
  assert.equal(removal[0].status, "fulfilled");
  assert.equal(removal[1].status, "rejected");
  if (removal[1].status === "rejected") assert.equal(removal[1].reason.code, "NOT_FOUND");
  await empty(removed.tenantId);
  console.log("규정연결 PG5 권한회수선행 실제잠금·후행연결거부 통과");

  // 감사/요청만 각각 빠뜨린 정상 연결을 DB 제약이 거부하는지 본다. 감사는 과거 트랜잭션 기록도 인정하지 않는다.
  const partial = await fresh();
  await partial.as("hrAll", (tx) =>
    recordAudit(tx, {
      action: "helpdesk.package.links.create",
      targetType: "policy-package",
      targetId: partial.id,
      detail: { revision: 1 },
    }),
  );
  for (const skipped of [
    (table: unknown, data: Record<string, unknown>) =>
      table === auditLogs && data.action === "helpdesk.package.links.create",
    (table: unknown) => table === policyLinkRequests,
  ])
    await assert.rejects(
      partial.as("hrAll", async (tx) => {
        await links.linkDraft(withoutInsert(tx, skipped), partial.input);
        await tx.execute(sql`set constraints all immediate`);
      }),
      because(/Policy link audit request and complete document set required/),
    );
  // 나머지는 정상으로 갖추고 한 가지만 어긋난 직접 SQL을 원인별로 확인한다.
  const manual = (o: { ownerOnly?: boolean; documentCount?: number; indexes?: number[] }) =>
    partial.as("hrAll", async (tx) => {
      const documentId = randomUUID(),
        versionId = randomUUID(),
        createdBy = partial.users.hrAll;
      const clauses = [0, 1].map((i) => ({ id: randomUUID(), name: `조항${i}`, body: "합성" }));
      await tx.insert(helpdeskDocuments).values({ id: documentId, createdBy });
      await tx.insert(policyDocumentOwners).values({ draftId: partial.id, documentId, createdBy });
      if (!o.ownerOnly) {
        await recordAudit(tx, { action: "helpdesk.regulation.draft", targetId: versionId });
        await tx.insert(helpdeskVersions).values({
          id: versionId,
          documentId,
          number: 1,
          effectiveFrom: TODAY,
          clauseCount: 2,
          createdBy,
          sealed: encryptRegulation(
            { title: "합성", clauses },
            { tenant: partial.tenantId, document: documentId, version: versionId },
            keys,
          ),
        });
        await tx.insert(policyLinkSets).values({
          draftId: partial.id,
          revision: 1,
          documentCount: o.documentCount ?? 1,
          clauseCount: 2,
          createdBy,
          sealed: encryptPolicyLinkManifest(
            {},
            { tenant: partial.tenantId, document: partial.id, version: "1" },
            keys,
          ),
        });
        await tx.insert(policyLinkDocuments).values({
          draftId: partial.id,
          revision: 1,
          documentIndex: 0,
          documentId,
          versionId,
          kind: "company",
          clauseCount: 2,
          createdBy,
        });
        for (const [i, clauseIndex] of (o.indexes ?? [0, 1]).entries())
          await tx
            .insert(policyClauseRegistry)
            .values({ versionId, clauseId: clauses[i].id, clauseIndex, createdBy });
        await recordAudit(tx, {
          action: "helpdesk.package.links.create",
          targetId: partial.id,
          detail: { revision: 1 },
        });
        await tx.insert(policyLinkRequests).values({
          actorId: createdBy,
          requestId: randomUUID(),
          draftId: partial.id,
          revision: 1,
        });
      }
      await tx.execute(sql`set constraints all immediate`);
      throw new Error("합성 정상대조 원복");
    });
  await assert.rejects(manual({}), /합성 정상대조 원복/);
  await assert.rejects(manual({ ownerOnly: true }), because(/Policy link set required/));
  await assert.rejects(
    manual({ documentCount: 2 }),
    because(/Policy link audit request and complete document set required/),
  );
  for (const indexes of [[0], [0, 2], []])
    await assert.rejects(
      manual({ indexes }),
      because(/Policy link version and complete clause registry required/),
    );
  await empty(partial.tenantId);
  await partial.as("hrAll", (tx) => links.linkDraft(tx, partial.input));
  console.log(
    "규정연결 PG6 과거감사/요청누락·고아소유/문서수/조항누락·순번공백 각각정확원인거부(정상대조포함)·이후정상연결 통과",
  );

  const current = await c.as("hrAll", (tx) => regulations.read(tx, linked.versionId));
  for (const action of [
    (tx: Tx) => regulations.publish(tx, linked.versionId, current.revision),
    (tx: Tx) => regulations.stop(tx, linked.versionId, current.revision),
  ])
    await assert.rejects(c.as("hrAll", action), { code: "STATE" });
  await assert.rejects(
    c.as("hrAll", async (tx) => {
      await recordAudit(tx, {
        action: "helpdesk.regulation.publish",
        targetId: linked.versionId,
      });
      await tx
        .update(helpdeskVersions)
        .set({ status: "published", publishedBy: c.users.hrAll, publishedAt: new Date() })
        .where(eq(helpdeskVersions.id, linked.versionId));
    }),
    because(/Policy owned regulations require package workflow/),
  );
  // 소유 문서에 묶음 연결 없이 새 판만 끼워 넣는 우회도 커밋할 수 없다.
  await assert.rejects(
    c.as("hrAll", async (tx) => {
      const id = randomUUID();
      await recordAudit(tx, { action: "helpdesk.regulation.draft", targetId: id });
      const [source] = await tx
        .select()
        .from(helpdeskVersions)
        .where(eq(helpdeskVersions.id, linked.versionId));
      await tx.insert(helpdeskVersions).values({
        id,
        documentId: linked.documentId,
        number: 2,
        effectiveFrom: TODAY,
        clauseCount: 1,
        createdBy: c.users.hrAll,
        sealed: source.sealed,
      });
      await tx.execute(sql`set constraints all immediate`);
    }),
    because(/Policy link set required/),
  );
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx.insert(policyClauseRegistry).values({
        versionId: linked.versionId,
        clauseId: randomUUID(),
        clauseIndex: 1,
        createdBy: c.users.hrAll,
      }),
    ),
    because(/Policy link set required/),
  );
  // 임시 표로 소유권 표를 가려도 DB 보호가 실제 표를 봐야 한다.
  await assert.rejects(
    c.as("hrAll", async (tx) => {
      await tx.execute(
        sql`create temp table helpdesk_policy_document_owners (tenant_id uuid, document_id uuid) on commit drop`,
      );
      await recordAudit(tx, {
        action: "helpdesk.regulation.publish",
        targetId: linked.versionId,
      });
      await tx
        .update(helpdeskVersions)
        .set({ status: "published", publishedBy: c.users.hrAll, publishedAt: new Date() })
        .where(eq(helpdeskVersions.id, linked.versionId));
    }),
    because(/Policy owned regulations require package workflow/),
  );
  const { rows: paths } = await db.execute(
    sql`select count(*)::int as total, count(*) filter (where 'search_path=pg_catalog, public, pg_temp' = any(proconfig))::int as safe from pg_proc where prosecdef and proname in ('app_helpdesk_package_manager','guard_policy_draft','guard_policy_version','check_policy_draft_write','app_policy_document_owned','guard_policy_owner','guard_policy_link_set','guard_owned_regulation','check_policy_links','check_policy_clause')`,
  );
  assert.deepEqual(paths[0], { total: 10, safe: 10 });
  const [currentSet] = await db
    .select()
    .from(policyLinkSets)
    .where(eq(policyLinkSets.tenantId, c.tenantId));
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx
        .update(policyLinkSets)
        .set({ sealed: currentSet.sealed })
        .where(eq(policyLinkSets.draftId, c.id)),
    ),
    because(/Policy link manifest is immutable/),
  );
  await assert.rejects(
    other.as("hrAll", (tx) =>
      tx.insert(policyDocumentOwners).values({
        draftId: other.id,
        documentId: linked.documentId,
        createdBy: other.users.hrAll,
      }),
    ),
    because(/Only new policy documents may be owned/),
  );
  assert.deepEqual(await c.as("hrAll", (tx) => links.readLinkState(tx, c.id)), state);
  console.log(
    "규정연결 PG7 소유규정 게시/중단/판끼워넣기·조항추가·봉투변경·타사편입·임시표가림 거부 통과",
  );

  const failed = await fresh();
  await failed.as("hrAll", async (tx) => {
    const broken = afterAuditWrite(
      tx,
      async () => {
        throw new Error("합성 연결 후반 실패");
      },
      policyLinkRequests,
    );
    await assert.rejects(links.linkDraft(broken, failed.input), /합성 연결 후반 실패/);
    await tx.execute(sql`select 1`);
  });
  await empty(failed.tenantId);
  await failed.as("hrAll", (tx) => links.linkDraft(tx, failed.input));
  console.log("규정연결 PG8 후반실패catch뒤외부커밋·7표부분행0/재시도성공 통과");

  await c.as("hrAll", c.revise);
  await c.as("hrAll", (tx) =>
    links.linkDraft(tx, { ...c.input, expectedRevision: 2, requestId: randomUUID() }),
  );
  const second = await c.as("hrAll", (tx) => links.readLinkState(tx, c.id));
  assert.equal(second.documents[0].documentId, linked.documentId);
  assert.notEqual(second.documents[0].versionId, linked.versionId);
  const both = {
    active: "new",
    keys: new Map([
      ["old", old],
      ["new", newer],
    ]),
  };
  const rotating = new PolicyPackageLinks(() => both);
  const sets = () =>
    db.select().from(policyLinkSets).where(eq(policyLinkSets.tenantId, c.tenantId));
  const beforeSets = await sets();
  await c.run(async (tx) => {
    const broken = afterPolicyBundleUpdate(
      tx,
      async () => {
        throw new Error("합성 연결 재봉인 중단");
      },
      policyLinkSets,
    );
    await assert.rejects(rotating.rotate(broken), /합성 연결 재봉인 중단/);
    await tx.execute(sql`select 1`);
  });
  assert.deepEqual(await sets(), beforeSets);
  await c.run((tx) => new Regulations(() => both).rotate(tx));
  await c.run((tx) =>
    new PolicyPackageDrafts(
      () => both,
      () => hmac,
    ).rotate(tx),
  );
  assert.equal((await c.run((tx) => rotating.rotate(tx, 1))).count, 1);
  assert.equal((await c.run((tx) => rotating.rotate(tx))).count, 1);
  const restored = new PolicyPackageLinks(() => ({
    active: "new",
    keys: new Map([["new", newer]]),
  }));
  assert.equal((await c.run((tx) => restored.verifyKeys(tx))).count, 2);
  assert.deepEqual(await c.as("hrAll", (tx) => restored.readLinkState(tx, c.id, 1)), state);
  assert.deepEqual(await c.as("hrAll", (tx) => restored.readLinkState(tx, c.id)), second);
  console.log(
    "규정연결 PG9 개정문서UUID유지·재봉인실패원복/옛키제거후두판복구 통과(신규9종/실제잠금경합4종)",
  );
}
