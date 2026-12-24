import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { disableUser, recordAudit, removeRole, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { afterAuditWrite } from "@/test/audit-interleave";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  afterPolicyBundleUpdate,
  nextSyntheticPolicyPackage,
  syntheticPolicyPackage,
} from "@/test/policy-package-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";
import {
  decryptPolicyBundle,
  decryptPolicyEvaluation,
  decryptRegulation,
  encryptPolicyBundle,
  encryptPolicyEvaluation,
} from "./crypto";
import { PolicyPackageDrafts } from "./package-drafts";
import {
  policyBundleVersions,
  policyDraftRequests,
  policyDrafts,
  policyEvaluationVersions,
} from "./package-schema";
import { retrieveEvidence } from "./retrieval";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
const oldKey = randomBytes(32),
  newKey = randomBytes(32),
  requestKey = randomBytes(32);
const oldKeys = { active: "old", keys: new Map([["old", oldKey]]) };
const service = new PolicyPackageDrafts(
  () => oldKeys,
  () => requestKey,
);
async function fresh(subscribed = true) {
  const c = await setupAuthCompany(t.db);
  if (subscribed) await subscribeForTest(t.db, c.tenantId, ["hr_ops"]);
  const input = {
    requestId: randomUUID(),
    draftId: null as string | null,
    expectedRevision: 0,
    displayName: "합성 복지 묶음",
    packageJson: JSON.stringify(syntheticPolicyPackage(c.tenantId)),
  };
  return { ...c, input, save: () => c.as("hrAll", (tx) => service.saveDraft(tx, input)) };
}

test("미리보기는 저장/감사0, 연결 전 초안은 규정과 평가를 나눠 보호하며 검색에 노출하지 않는다", async () => {
  const c = await fresh();
  const before = await t.db.select().from(auditLogs).where(eq(auditLogs.tenantId, c.tenantId));
  const preview = await c.as("hrAll", (tx) =>
    service.preview(tx, {
      displayName: c.input.displayName,
      packageJson: c.input.packageJson,
      draftId: null,
      expectedRevision: 0,
    }),
  );
  expect(preview).toEqual({
    displayName: "합성 복지 묶음",
    revision: 1,
    purpose: "holdout",
    documents: [{ kind: "company", title: "합성 전용 교육지원", clauses: 1, change: "added" }],
    cases: [{ question: "합성 교육비 한도는요?", change: "added" }],
  });
  expect(
    await t.db.select().from(policyDrafts).where(eq(policyDrafts.tenantId, c.tenantId)),
  ).toEqual([]);
  expect(await t.db.select().from(auditLogs).where(eq(auditLogs.tenantId, c.tenantId))).toEqual(
    before,
  );
  const saved = await c.save();
  const b = await c.as("hrAll", (tx) => service.readBundle(tx, saved.id));
  const e = await c.as("hrAll", (tx) => service.readEvaluation(tx, saved.id));
  expect(b).toMatchObject({ stage: "unlinked", publishable: false });
  expect(JSON.stringify(b)).not.toContain("mustInclude");
  expect(JSON.stringify(e)).not.toContain("clauses");
  expect(e.evaluation.cases[0].expected.mustInclude).toContain("100만원");
  const [bv] = await t.db
    .select()
    .from(policyBundleVersions)
    .where(eq(policyBundleVersions.draftId, saved.id));
  const [ev] = await t.db
    .select()
    .from(policyEvaluationVersions)
    .where(eq(policyEvaluationVersions.draftId, saved.id));
  const at = { tenant: c.tenantId, document: saved.id, version: "1" };
  expect(JSON.stringify(bv)).not.toContain("합성");
  expect(JSON.stringify(ev)).not.toContain("mustInclude");
  expect(JSON.stringify(decryptPolicyBundle(bv.sealed, at, oldKeys))).not.toContain("mustInclude");
  expect(JSON.stringify(decryptPolicyEvaluation(ev.sealed, at, oldKeys))).not.toContain("clauses");
  const evidence = await c.as("a1", (tx) => retrieveEvidence(tx, "합성 교육비", () => oldKeys));
  expect(evidence.sources).toEqual([]);
  const audits = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, saved.id));
  expect(audits.map((a) => a.action)).toContain("helpdesk.package.evaluation.view");
  expect(JSON.stringify(audits)).not.toContain("합성");
});

test("같은 요청은 한 번만 저장하고 같은ID 다른내용·같은key 새묶음은 거부한다", async () => {
  const c = await fresh();
  const first = await c.save();
  const replay = await c.save();
  expect(replay).toMatchObject({ id: first.id, revision: 1, reused: true });
  await expect(
    c.as("hrAll", (tx) => service.saveDraft(tx, { ...c.input, displayName: "바뀐 이름" })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    c.as("hrAll", (tx) => service.saveDraft(tx, { ...c.input, requestId: randomUUID() })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(
    await t.db
      .select()
      .from(policyBundleVersions)
      .where(eq(policyBundleVersions.draftId, first.id)),
  ).toHaveLength(1);
  expect(
    await t.db.select().from(policyDraftRequests).where(eq(policyDraftRequests.draftId, first.id)),
  ).toHaveLength(1);
});

test("개정은 두 불변판·현재포인터·감사·요청을 동일tx에 저장하고 과거판/기대판을 보존한다", async () => {
  const c = await fresh();
  const first = await c.save();
  const next = {
    ...c.input,
    requestId: randomUUID(),
    draftId: first.id,
    expectedRevision: 1,
    packageJson: JSON.stringify(nextSyntheticPolicyPackage(c.tenantId)),
  };
  const second = await c.as("hrAll", (tx) => service.saveDraft(tx, next));
  expect(second.revision).toBe(2);
  expect(
    (await c.as("hrAll", (tx) => service.readBundle(tx, first.id, 1))).bundle.documents[0]
      .clauses[0].body,
  ).toContain("100만원");
  expect(
    (await c.as("hrAll", (tx) => service.readBundle(tx, first.id))).bundle.documents[0].clauses[0]
      .body,
  ).toContain("120만원");
  await expect(
    c.as("hrAll", (tx) => service.saveDraft(tx, { ...next, requestId: randomUUID() })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const [b] = await t.db
    .select()
    .from(policyBundleVersions)
    .where(and(eq(policyBundleVersions.draftId, first.id), eq(policyBundleVersions.revision, 2)));
  const [e] = await t.db
    .select()
    .from(policyEvaluationVersions)
    .where(
      and(eq(policyEvaluationVersions.draftId, first.id), eq(policyEvaluationVersions.revision, 2)),
    );
  const [r] = await t.db
    .select()
    .from(policyDraftRequests)
    .where(eq(policyDraftRequests.requestId, next.requestId));
  const audits = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, first.id));
  expect(b.writeTransactionId).toBe(e.writeTransactionId);
  expect(r.writeTransactionId).toBe(b.writeTransactionId);
  expect(
    audits.some(
      (a) =>
        a.action === "helpdesk.package.snapshot.save" &&
        (a.detail as Record<string, unknown>)?.revision === 2 &&
        a.writeTransactionId === b.writeTransactionId,
    ),
  ).toBe(true);
});

test("일반·지정HR·리더·경영진·관리자·타회사·시스템 일반내용조회는 거부한다", async () => {
  const c = await fresh(),
    other = await fresh(),
    saved = await c.save();
  for (const role of [
    "a1",
    "hrSales",
    "admin",
    "lead1",
    "lead2",
    "exec",
    "m2",
    "divHead",
  ] as const) {
    await expect(c.as(role, (tx) => service.readBundle(tx, saved.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(c.as(role, (tx) => service.readEvaluation(tx, saved.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(c.as(role, (tx) => service.saveDraft(tx, c.input))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await c.as(role, (tx) => tx.select().from(policyEvaluationVersions))).toEqual([]);
  }
  await expect(other.as("hrAll", (tx) => service.readBundle(tx, saved.id))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(c.run((tx) => service.readEvaluation(tx, saved.id))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(
    withContext(t.db, c.tenantId, null, (tx) => service.readBundle(tx, saved.id), { today: TODAY }),
  ).rejects.toThrow();
});

test("미구독·중지·현재역할회수 후 과거기준일 선택으로 내용권한을 되살리지 못한다", async () => {
  const missing = await fresh(false);
  await expect(missing.save()).rejects.toMatchObject({ code: "NOT_FOUND" });
  const c = await fresh(),
    saved = await c.save();
  await c.as("admin", (tx) => removeRole(tx, c.users.hrAll, "hr"));
  await expect(
    c.as("hrAll", (tx) => service.readBundle(tx, saved.id), { today: "2025-01-01" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const disabled = await fresh(),
    d = await disabled.save();
  await disabled.as("admin", (tx) => disableUser(tx, disabled.users.hrAll));
  await expect(disabled.as("hrAll", (tx) => service.readBundle(tx, d.id))).rejects.toThrow();
});

test.each(["잘못된JSON", "타회사", "초기판", "불필요필드"])(
  "%s 입력은 부분저장 없이 거부한다",
  async (kind) => {
    const c = await fresh();
    const p = syntheticPolicyPackage(c.tenantId);
    const input = { ...c.input };
    if (kind === "잘못된JSON") input.packageJson = "{";
    if (kind === "타회사") p.tenantId = randomUUID();
    if (kind === "초기판") {
      p.bundle.revision = 2;
      p.evaluation.bundleRevision = 2;
      p.evaluation.revision = 2;
    }
    if (kind !== "잘못된JSON") input.packageJson = JSON.stringify(p);
    if (kind === "불필요필드") Object.assign(input, { published: true });
    await expect(c.as("hrAll", (tx) => service.saveDraft(tx, input))).rejects.toThrow();
    expect(
      await t.db.select().from(policyDrafts).where(eq(policyDrafts.tenantId, c.tenantId)),
    ).toEqual([]);
  },
);

test("동일판내용변경/평가목적교체/버전후퇴·잘못된개정참조를 거부한다", async () => {
  const c = await fresh(),
    saved = await c.save();
  for (const kind of ["내용", "목적", "참조"] as const) {
    const p = syntheticPolicyPackage(c.tenantId);
    if (kind === "내용") p.bundle.documents[0].clauses[0].body = "같은판 무단변경";
    if (kind === "목적") {
      p.evaluation.purpose = "adjustment";
      p.evaluation.revision = 2;
    }
    if (kind === "참조") p.evaluation.cases[0].expected.citations[0].clauseKey = "missing";
    await expect(
      c.as("hrAll", (tx) =>
        service.saveDraft(tx, {
          ...c.input,
          draftId: saved.id,
          expectedRevision: 1,
          requestId: randomUUID(),
          packageJson: JSON.stringify(p),
        }),
      ),
    ).rejects.toThrow();
  }
});

test("감사 직후 실패를 외부에서 catch해도 연결전 논리/양쪽판/요청/감사가 남지 않는다", async () => {
  const c = await fresh();
  await c.as("hrAll", async (tx) => {
    const broken = afterAuditWrite(tx, async () => {
      throw new Error("합성 저장 중단");
    });
    await expect(service.saveDraft(broken, c.input)).rejects.toThrow("합성 저장 중단");
    await service.saveDraft(tx, {
      ...c.input,
      requestId: randomUUID(),
      packageJson: JSON.stringify(syntheticPolicyPackage(c.tenantId, "recovered")),
    });
  });
  for (const table of [
    policyDrafts,
    policyBundleVersions,
    policyEvaluationVersions,
    policyDraftRequests,
  ]) {
    expect(await t.db.select().from(table).where(eq(table.tenantId, c.tenantId))).toHaveLength(1);
  }
});

test("일반HR의암호문UPDATE·직접포인터변경/부족한판/무감사요청커밋은 거부한다", async () => {
  const c = await fresh(),
    saved = await c.save();
  const [row] = await t.db
    .select()
    .from(policyBundleVersions)
    .where(eq(policyBundleVersions.draftId, saved.id));
  await expect(
    c.as("hrAll", (tx) =>
      tx
        .update(policyBundleVersions)
        .set({ sealed: row.sealed })
        .where(eq(policyBundleVersions.draftId, saved.id)),
    ),
  ).rejects.toThrow();
  await expect(
    c.as("hrAll", (tx) =>
      tx.update(policyDrafts).set({ revision: 2 }).where(eq(policyDrafts.id, saved.id)),
    ),
  ).rejects.toThrow();
  await expect(
    c.as("hrAll", (tx) =>
      tx.insert(policyDraftRequests).values({
        actorId: c.users.hrAll,
        requestId: randomUUID(),
        draftId: saved.id,
        revision: 1,
        fingerprint: "a".repeat(64),
      }),
    ),
  ).rejects.toThrow();
  await expect(
    c.as("hrAll", (tx) =>
      tx.execute(
        sql`update helpdesk_policy_drafts set stage='published' where id=${saved.id}::uuid`,
      ),
    ),
  ).rejects.toThrow();
});

test("분리보호는 목적/회사/객체/판 결합과 봉투교환/없는키를 검증한다", () => {
  const at = { tenant: randomUUID(), document: randomUUID(), version: "1" };
  const b = encryptPolicyBundle({ synthetic: "규정" }, at, oldKeys),
    e = encryptPolicyEvaluation({ synthetic: "정답" }, at, oldKeys);
  expect(() => decryptPolicyEvaluation(b, at, oldKeys)).toThrow();
  expect(() => decryptPolicyBundle(e, at, oldKeys)).toThrow();
  expect(() => decryptRegulation(b, at, oldKeys)).toThrow();
  for (const patch of [{ tenant: randomUUID() }, { document: randomUUID() }, { version: "2" }])
    expect(() => decryptPolicyBundle(b, { ...at, ...patch }, oldKeys)).toThrow();
  expect(() =>
    decryptPolicyBundle(b, at, { active: "new", keys: new Map([["new", newKey]]) }),
  ).toThrow();
});

test("키도구는 현재/과거 규정·평가를재봉인하고 옛키제거후본문/메타/평가를보존한다", async () => {
  const c = await fresh(),
    saved = await c.save();
  await c.as("hrAll", (tx) =>
    service.saveDraft(tx, {
      ...c.input,
      draftId: saved.id,
      expectedRevision: 1,
      requestId: randomUUID(),
      packageJson: JSON.stringify(nextSyntheticPolicyPackage(c.tenantId)),
    }),
  );
  const before = await c.as("hrAll", (tx) => service.readBundle(tx, saved.id));
  const evaluation = await c.as("hrAll", (tx) => service.readEvaluation(tx, saved.id));
  const rotating = new PolicyPackageDrafts(
    () => ({
      active: "new",
      keys: new Map([
        ["old", oldKey],
        ["new", newKey],
      ]),
    }),
    () => requestKey,
  );
  await expect(c.as("hrAll", (tx) => rotating.rotate(tx))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect((await c.run((tx) => rotating.rotate(tx, 1))).count).toBe(1);
  expect((await c.run((tx) => rotating.rotate(tx))).count).toBe(1);
  expect((await c.run((tx) => rotating.rotate(tx))).count).toBe(0);
  const restored = new PolicyPackageDrafts(
    () => ({ active: "new", keys: new Map([["new", newKey]]) }),
    () => requestKey,
  );
  expect((await c.run((tx) => restored.verifyKeys(tx))).count).toBe(2);
  expect(await c.as("hrAll", (tx) => restored.readBundle(tx, saved.id))).toEqual(before);
  expect(await c.as("hrAll", (tx) => restored.readEvaluation(tx, saved.id))).toEqual(evaluation);
  expect((await c.as("hrAll", (tx) => restored.readBundle(tx, saved.id, 1))).bundle.revision).toBe(
    1,
  );
});

test("새표의 운영사존재검사역할은tenant_id만, 평가원문/암호문은 읽지 못한다", async () => {
  const c = await fresh();
  await c.save();
  const result = await t.db.execute(
    sql`select has_column_privilege('operator_archive_check_owner','helpdesk_policy_evaluation_versions','tenant_id','SELECT') as tenant, has_column_privilege('operator_archive_check_owner','helpdesk_policy_evaluation_versions','sealed','SELECT') as sealed`,
  );
  expect(result.rows[0]).toEqual({ tenant: true, sealed: false });
});

test("회사 논리묶음50개까지 저장하고51번째는 부분행없이거부한다", async () => {
  const c = await fresh();
  let firstId = "";
  for (let i = 0; i < 50; i++) {
    const saved = await c.as("hrAll", (tx) =>
      service.saveDraft(tx, {
        ...c.input,
        requestId: randomUUID(),
        packageJson: JSON.stringify(syntheticPolicyPackage(c.tenantId, `bundle-${i}`)),
      }),
    );
    if (i === 0) firstId = saved.id;
  }
  await expect(
    c.as("hrAll", (tx) =>
      service.saveDraft(tx, {
        ...c.input,
        requestId: randomUUID(),
        packageJson: JSON.stringify(syntheticPolicyPackage(c.tenantId, "over-limit")),
      }),
    ),
  ).rejects.toMatchObject({ code: "LIMIT" });
  expect(
    await t.db.select().from(policyDrafts).where(eq(policyDrafts.tenantId, c.tenantId)),
  ).toHaveLength(50);
  expect(
    (
      await c.as("hrAll", (tx) =>
        service.saveDraft(tx, {
          ...c.input,
          draftId: firstId,
          expectedRevision: 1,
          requestId: randomUUID(),
          packageJson: JSON.stringify(nextSyntheticPolicyPackage(c.tenantId, "bundle-0")),
        }),
      )
    ).revision,
  ).toBe(2);
});

test("새 초안 반영후 누적용량도 검사해검증용량을넘는상태로만들지않는다", async () => {
  const c = await fresh();
  const large = (key: string, documents = 4) => {
    const p = syntheticPolicyPackage(c.tenantId, key);
    const base = p.bundle.documents[0];
    p.bundle.documents = Array.from({ length: documents }, (_, i) => ({
      ...base,
      key: i === 0 ? "education" : `doc-${i}`,
      clauses: Array.from({ length: 100 }, (_, j) => ({
        key: j === 0 ? "limit" : `clause-${j}`,
        name: "합성 기준",
        body: "a".repeat(2000),
      })),
    }));
    return JSON.stringify(p);
  };
  let firstId = "";
  for (let i = 0; i < 5; i++) {
    const saved = await c.as("hrAll", (tx) =>
      service.saveDraft(tx, {
        ...c.input,
        requestId: randomUUID(),
        packageJson: large(`large-${i}`),
      }),
    );
    if (i === 0) firstId = saved.id;
  }
  await expect(
    c.as("hrAll", (tx) =>
      service.saveDraft(tx, {
        ...c.input,
        requestId: randomUUID(),
        packageJson: large("too-large"),
      }),
    ),
  ).rejects.toMatchObject({ code: "LIMIT" });
  expect(
    await t.db.select().from(policyDrafts).where(eq(policyDrafts.tenantId, c.tenantId)),
  ).toHaveLength(5);
  const growing = JSON.parse(large("large-0", 5));
  growing.bundle.revision = 2;
  growing.evaluation.revision = 2;
  growing.evaluation.bundleRevision = 2;
  await expect(
    c.as("hrAll", (tx) =>
      service.saveDraft(tx, {
        ...c.input,
        draftId: firstId,
        expectedRevision: 1,
        requestId: randomUUID(),
        packageJson: JSON.stringify(growing),
      }),
    ),
  ).rejects.toMatchObject({ code: "LIMIT" });
  expect((await c.as("hrAll", (tx) => service.readBundle(tx, firstId))).revision).toBe(1);
});

test("같은 내용판의 재저장은 새 내부판이며 이후 실제 버전후퇴는 거부한다", async () => {
  const c = await fresh(),
    saved = await c.save();
  const same = await c.as("hrAll", (tx) =>
    service.saveDraft(tx, {
      ...c.input,
      draftId: saved.id,
      expectedRevision: 1,
      requestId: randomUUID(),
    }),
  );
  expect(same.revision).toBe(2);
  expect((await c.as("hrAll", (tx) => service.readBundle(tx, saved.id))).bundle.revision).toBe(1);
  await c.as("hrAll", (tx) =>
    service.saveDraft(tx, {
      ...c.input,
      draftId: saved.id,
      expectedRevision: 2,
      requestId: randomUUID(),
      packageJson: JSON.stringify(nextSyntheticPolicyPackage(c.tenantId)),
    }),
  );
  await expect(
    c.as("hrAll", (tx) =>
      service.saveDraft(tx, {
        ...c.input,
        draftId: saved.id,
        expectedRevision: 3,
        requestId: randomUUID(),
      }),
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

test("규정 단독조회는 손상된 평가봉투를 읽거나 복호화하지 않는다", async () => {
  const c = await fresh(),
    saved = await c.save();
  const [e] = await t.db
    .select()
    .from(policyEvaluationVersions)
    .where(eq(policyEvaluationVersions.draftId, saved.id));
  await c.run(async (tx) => {
    await recordAudit(tx, {
      action: "helpdesk.package.keys.rotate",
      targetId: saved.id,
      detail: { revision: 1 },
    });
    await tx
      .update(policyEvaluationVersions)
      .set({ sealed: { ...e.sealed, ciphertext: "AAAA" } })
      .where(eq(policyEvaluationVersions.draftId, saved.id));
  });
  expect((await c.as("hrAll", (tx) => service.readBundle(tx, saved.id))).bundle.key).toBe(
    "synthetic-benefits",
  );
  await expect(c.as("hrAll", (tx) => service.readEvaluation(tx, saved.id))).rejects.toMatchObject({
    code: "CRYPTO",
  });
});

test("첫 재봉인 후 실패를 외부catch해도 양쪽봉투/메타/감사는 원복되고 재시작할 수 있다", async () => {
  const c = await fresh(),
    saved = await c.save();
  const rotating = new PolicyPackageDrafts(
    () => ({
      active: "new",
      keys: new Map([
        ["old", oldKey],
        ["new", newKey],
      ]),
    }),
    () => requestKey,
  );
  const beforeBundle = await t.db
    .select()
    .from(policyBundleVersions)
    .where(eq(policyBundleVersions.draftId, saved.id));
  const beforeEvaluation = await t.db
    .select()
    .from(policyEvaluationVersions)
    .where(eq(policyEvaluationVersions.draftId, saved.id));
  await c.run(async (tx) => {
    await expect(
      rotating.rotate(
        afterPolicyBundleUpdate(tx, async () => {
          throw new Error("합성 재봉인 실패");
        }),
        1,
      ),
    ).rejects.toThrow("합성 재봉인 실패");
    await tx.execute(sql`select 1`);
  });
  expect(
    await t.db
      .select()
      .from(policyBundleVersions)
      .where(eq(policyBundleVersions.draftId, saved.id)),
  ).toEqual(beforeBundle);
  expect(
    await t.db
      .select()
      .from(policyEvaluationVersions)
      .where(eq(policyEvaluationVersions.draftId, saved.id)),
  ).toEqual(beforeEvaluation);
  const audits = await t.db
    .select()
    .from(auditLogs)
    .where(
      and(eq(auditLogs.targetId, saved.id), eq(auditLogs.action, "helpdesk.package.keys.rotate")),
    );
  expect(audits).toEqual([]);
  expect((await c.run((tx) => rotating.rotate(tx))).count).toBe(1);
});

test("최대 내부판은 조회 가능하지만 새 저장은 부분쓰기 없이 차단한다", async () => {
  const c = await fresh(),
    id = randomUUID(),
    max = 1_999_999_999;
  const p = syntheticPolicyPackage(c.tenantId);
  const at = { tenant: c.tenantId, document: id, version: String(max) };
  // 격리된 메모리 시험DB의 경계 fixture만 만든다. 앱 역할/운영DB의 제약을 변경하지 않는다.
  await t.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.insert(policyDrafts).values({
      tenantId: c.tenantId,
      id,
      revision: max,
      purpose: "holdout",
      createdBy: c.users.hrAll,
    });
    await tx.insert(policyBundleVersions).values({
      tenantId: c.tenantId,
      draftId: id,
      revision: max,
      createdBy: c.users.hrAll,
      sealed: encryptPolicyBundle(
        { schemaVersion: 1, tenantId: c.tenantId, displayName: "최대판 합성", bundle: p.bundle },
        at,
        oldKeys,
      ),
    });
    await tx.insert(policyEvaluationVersions).values({
      tenantId: c.tenantId,
      draftId: id,
      revision: max,
      createdBy: c.users.hrAll,
      sealed: encryptPolicyEvaluation({ evaluation: p.evaluation }, at, oldKeys),
    });
    await tx.execute(sql`set local session_replication_role = origin`);
  });
  expect((await c.as("hrAll", (tx) => service.readBundle(tx, id))).revision).toBe(max);
  expect((await c.as("hrAll", (tx) => service.readEvaluation(tx, id))).revision).toBe(max);
  await expect(
    c.as("hrAll", (tx) => tx.execute(sql`set local session_replication_role = replica`)),
  ).rejects.toThrow();
  await expect(
    c.as("hrAll", (tx) =>
      service.saveDraft(tx, {
        ...c.input,
        draftId: id,
        expectedRevision: max,
        requestId: randomUUID(),
      }),
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(
    await t.db.select().from(policyBundleVersions).where(eq(policyBundleVersions.draftId, id)),
  ).toHaveLength(1);
});
