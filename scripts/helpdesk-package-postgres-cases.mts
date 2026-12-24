import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { recordAudit, removeRole, withContext } from "@/modules/auth";
import { encryptPolicyBundle, encryptPolicyEvaluation } from "@/modules/helpdesk/crypto";
import { PolicyPackageDrafts } from "@/modules/helpdesk/package-drafts";
import {
  policyBundleVersions,
  policyDraftRequests,
  policyDrafts,
  policyEvaluationVersions,
} from "@/modules/helpdesk/package-schema";
import { changeEndDate, listPeriods } from "@/modules/subscription";
import { afterAuditWrite } from "@/test/audit-interleave";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import {
  afterPolicyBundleUpdate,
  nextSyntheticPolicyPackage,
  syntheticPolicyPackage,
} from "@/test/policy-package-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function helpdeskPackagePostgresCases(db: Db, race: Race) {
  const old = randomBytes(32),
    newer = randomBytes(32),
    hmac = randomBytes(32);
  const keys = { active: "old", keys: new Map([["old", old]]) };
  const service = new PolicyPackageDrafts(
    () => keys,
    () => hmac,
  );
  async function fresh() {
    const c = await setupAuthCompany(db);
    await subscribeForTest(db, c.tenantId, ["hr_ops"]);
    const input = {
      displayName: "PG 합성 묶음",
      requestId: randomUUID(),
      draftId: null as string | null,
      expectedRevision: 0,
      packageJson: JSON.stringify(syntheticPolicyPackage(c.tenantId)),
    };
    return { ...c, input };
  }
  const c = await fresh(),
    other = await fresh();
  const saved = await c.as("hrAll", (tx) => service.saveDraft(tx, c.input));
  for (const role of ["a1", "hrSales", "exec", "admin", "lead1"] as const) {
    await assert.rejects(c.as(role, (tx) => service.readEvaluation(tx, saved.id)));
    assert.deepEqual(await c.as(role, (tx) => tx.select().from(policyEvaluationVersions)), []);
  }
  await assert.rejects(other.as("hrAll", (tx) => service.readBundle(tx, saved.id)));
  await assert.rejects(c.run((tx) => service.readBundle(tx, saved.id)));
  const privilege = await db.execute(
    sql`select has_column_privilege('operator_archive_check_owner','helpdesk_policy_evaluation_versions','tenant_id','SELECT') as tenant,has_column_privilege('operator_archive_check_owner','helpdesk_policy_evaluation_versions','sealed','SELECT') as sealed`,
  );
  assert.deepEqual(privilege.rows[0], { tenant: true, sealed: false });
  console.log("규정묶음 PG1 전사HR/타회사/직접RLS·운영사tenant_id최소권한 통과");

  const sameInput = {
    ...c.input,
    requestId: randomUUID(),
    packageJson: JSON.stringify(syntheticPolicyPackage(c.tenantId, "same-request")),
  };
  const duplicate = await race(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        const v = await service.saveDraft(tx, sameInput);
        ready();
        await gate;
        return v;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        return service.saveDraft(tx, sameInput);
      }),
  );
  assert.equal(duplicate[0].status, "fulfilled");
  assert.equal(duplicate[1].status, "fulfilled");
  if (duplicate[0].status === "fulfilled" && duplicate[1].status === "fulfilled") {
    const first = duplicate[0].value as { id: string };
    const replay = duplicate[1].value as { id: string; reused: boolean };
    assert.equal(first.id, replay.id);
    assert.equal(replay.reused, true);
  }
  console.log("규정묶음 PG2 동일요청 실제잠금대기·양쪽판/요청1회 통과");

  const update = {
    ...c.input,
    draftId: saved.id,
    expectedRevision: 1,
    requestId: randomUUID(),
    packageJson: JSON.stringify(nextSyntheticPolicyPackage(c.tenantId)),
  };
  const edits = await race(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await service.saveDraft(tx, update);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        return service.saveDraft(tx, { ...update, requestId: randomUUID() });
      }),
  );
  assert.equal(edits[0].status, "fulfilled");
  assert.equal(edits[1].status, "rejected");
  if (edits[1].status === "rejected") assert.equal(edits[1].reason.code, "CONFLICT");
  assert.equal((await c.as("hrAll", (tx) => service.readBundle(tx, saved.id))).revision, 2);
  assert.equal(
    (await c.as("hrAll", (tx) => service.readBundle(tx, saved.id, 1))).bundle.revision,
    1,
  );
  console.log("규정묶음 PG3 동시개정 실제잠금·기대판충돌/과거판보존 통과");

  const removed = await fresh(),
    removalDraft = await removed.as("hrAll", (tx) => service.saveDraft(tx, removed.input));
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
        return service.readBundle(tx, removalDraft.id);
      }),
  );
  assert.equal(removal[0].status, "fulfilled");
  assert.equal(removal[1].status, "rejected");
  console.log("규정묶음 PG4 권한회수선행 실제잠금·후행조회차단 통과");

  const [v1] = await db
    .select()
    .from(policyBundleVersions)
    .where(and(eq(policyBundleVersions.draftId, saved.id), eq(policyBundleVersions.revision, 1)));
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx
        .update(policyBundleVersions)
        .set({ sealed: v1.sealed })
        .where(eq(policyBundleVersions.draftId, saved.id)),
    ),
  );
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx.insert(policyDraftRequests).values({
        requestId: randomUUID(),
        actorId: c.users.hrAll,
        draftId: saved.id,
        revision: 1,
        fingerprint: "0".repeat(64),
      }),
    ),
  );
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx.update(policyDrafts).set({ revision: 3 }).where(eq(policyDrafts.id, saved.id)),
    ),
  );
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx.execute(
        sql`update helpdesk_policy_drafts set stage='published' where id=${saved.id}::uuid`,
      ),
    ),
  );
  await c.as("hrAll", (tx) =>
    recordAudit(tx, {
      action: "helpdesk.package.snapshot.save",
      targetType: "policy-package",
      targetId: saved.id,
      detail: { revision: 3 },
    }),
  );
  // 양쪽판/요청/포인터는 정상으로 구성하고 감사만 과거 트랜잭션에 둔다.
  // 고아판 누락으로 우연히 실패하는 시험과 분리해 동일tx 감사 조건을 확인한다.
  const v3package = nextSyntheticPolicyPackage(c.tenantId);
  const v3at = { tenant: c.tenantId, document: saved.id, version: "3" };
  await assert.rejects(
    c.as("hrAll", async (tx) => {
      await tx.insert(policyBundleVersions).values({
        draftId: saved.id,
        revision: 3,
        createdBy: c.users.hrAll,
        sealed: encryptPolicyBundle(
          {
            schemaVersion: 1,
            tenantId: c.tenantId,
            displayName: "PG 합성 묶음",
            bundle: v3package.bundle,
          },
          v3at,
          keys,
        ),
      });
      await tx.insert(policyEvaluationVersions).values({
        draftId: saved.id,
        revision: 3,
        createdBy: c.users.hrAll,
        sealed: encryptPolicyEvaluation({ evaluation: v3package.evaluation }, v3at, keys),
      });
      await tx.insert(policyDraftRequests).values({
        actorId: c.users.hrAll,
        requestId: randomUUID(),
        draftId: saved.id,
        revision: 3,
        fingerprint: "b".repeat(64),
      });
      await tx.update(policyDrafts).set({ revision: 3 }).where(eq(policyDrafts.id, saved.id));
      await tx.execute(sql`set constraints all immediate`);
    }),
    (error: unknown) => {
      const e = error as { message?: string; cause?: { message?: string } };
      return /Policy paired snapshots pointer request and audit required/.test(
        e.cause?.message ?? e.message ?? "",
      );
    },
  );
  assert.equal((await c.as("hrAll", (tx) => service.readBundle(tx, saved.id))).revision, 2);
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx
        .insert(policyBundleVersions)
        .values({ draftId: saved.id, revision: 3, sealed: v1.sealed, createdBy: c.users.hrAll }),
    ),
  );
  const otherDraft = await other.as("hrAll", (tx) => service.saveDraft(tx, other.input));
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx.insert(policyDraftRequests).values({
        actorId: c.users.hrAll,
        requestId: randomUUID(),
        draftId: otherDraft.id,
        revision: 1,
        fingerprint: "a".repeat(64),
      }),
    ),
  );
  console.log("규정묶음 PG5 직접SQL불변/사전감사재사용·고아판·타사FK/게시조작거부 통과");

  await c.as("hrAll", async (tx) => {
    const broken = afterAuditWrite(tx, async () => {
      throw new Error("합성 내부실패");
    });
    await assert.rejects(
      service.saveDraft(broken, {
        ...c.input,
        requestId: randomUUID(),
        packageJson: JSON.stringify(syntheticPolicyPackage(c.tenantId, "failed")),
      }),
    );
    await service.saveDraft(tx, {
      ...c.input,
      requestId: randomUUID(),
      packageJson: JSON.stringify(syntheticPolicyPackage(c.tenantId, "recovered")),
    });
  });
  for (const table of [policyDrafts, policyDraftRequests])
    assert.equal(
      (await db.select().from(table).where(eq(table.tenantId, c.tenantId))).length,
      table === policyDrafts ? 3 : 4,
    );
  for (const table of [policyBundleVersions, policyEvaluationVersions])
    assert.equal((await db.select().from(table).where(eq(table.tenantId, c.tenantId))).length, 4);
  console.log("규정묶음 PG6 내부실패catch후외부커밋·부분행0/정상쓰기복구 통과");

  const rotating = new PolicyPackageDrafts(
    () => ({
      active: "new",
      keys: new Map([
        ["old", old],
        ["new", newer],
      ]),
    }),
    () => hmac,
  );
  const before = await c.as("hrAll", (tx) => service.readEvaluation(tx, saved.id));
  const beforeBundles = await db
    .select()
    .from(policyBundleVersions)
    .where(eq(policyBundleVersions.tenantId, c.tenantId));
  const beforeEvaluations = await db
    .select()
    .from(policyEvaluationVersions)
    .where(eq(policyEvaluationVersions.tenantId, c.tenantId));
  await c.run(async (tx) => {
    await assert.rejects(
      rotating.rotate(
        afterPolicyBundleUpdate(tx, async () => {
          throw new Error("합성 키교체 중단");
        }),
        1,
      ),
    );
    await tx.execute(sql`select 1`);
  });
  assert.deepEqual(
    await db
      .select()
      .from(policyBundleVersions)
      .where(eq(policyBundleVersions.tenantId, c.tenantId)),
    beforeBundles,
  );
  assert.deepEqual(
    await db
      .select()
      .from(policyEvaluationVersions)
      .where(eq(policyEvaluationVersions.tenantId, c.tenantId)),
    beforeEvaluations,
  );
  while ((await c.run((tx) => rotating.rotate(tx, 2))).count) {
    /* 한정 배치로 재시작 가능한 시험 키교체 */
  }
  const restored = new PolicyPackageDrafts(
    () => ({ active: "new", keys: new Map([["new", newer]]) }),
    () => hmac,
  );
  assert.equal((await c.run((tx) => restored.verifyKeys(tx))).count, 4);
  assert.deepEqual(await c.as("hrAll", (tx) => restored.readEvaluation(tx, saved.id)), before);
  console.log("규정묶음 PG7 규정/평가목적분리·키교체/옛키제거후과거판검증 통과");

  const expired = await fresh(),
    expiryDraft = await expired.as("hrAll", (tx) => service.saveDraft(tx, expired.input));
  const [period] = await expired.run((tx) => listPeriods(tx));
  await withContext(
    db,
    expired.tenantId,
    { kind: "system" },
    (tx) =>
      changeEndDate(tx, { subscriptionId: period.id, endDate: TODAY, reason: "합성 만료 검증" }),
    { today: TODAY },
  );
  await assert.rejects(
    expired.as("hrAll", (tx) => service.readEvaluation(tx, expiryDraft.id), {
      today: "2026-10-31",
    }),
  );
  console.log("규정묶음 PG8 구독종료후규정/평가원문차단 통과(신규8종/실제잠금경합3종)");
}
