import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { recordAudit, removeRole } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { afterAuditWrite } from "@/test/audit-interleave";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { afterPolicyBundleUpdate, syntheticPolicyPackage } from "@/test/policy-package-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";
import { decryptPolicyEvaluation, decryptPolicyLinkManifest } from "./crypto";
import {
  policyClauseRegistry,
  policyDocumentOwners,
  policyLinkDocuments,
  policyLinkRequests,
  policyLinkSets,
} from "./link-schema";
import { PolicyPackageDrafts } from "./package-drafts";
import { PolicyPackageLinks } from "./package-links";
import { Regulations } from "./regulations";
import { retrieveEvidence } from "./retrieval";
import { helpdeskDocuments, helpdeskVersions } from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
const old = randomBytes(32),
  newer = randomBytes(32),
  hmac = randomBytes(32);
const keys = { active: "old", keys: new Map([["old", old]]) };
const drafts = new PolicyPackageDrafts(
    () => keys,
    () => hmac,
  ),
  links = new PolicyPackageLinks(() => keys),
  regs = new Regulations(() => keys);
function source(tenant: string) {
  const p = syntheticPolicyPackage(tenant);
  const template = structuredClone(p.bundle.documents[0]);
  Object.assign(template, { key: "unadopted", kind: "template", title: "미채택 합성 서식" });
  const law = structuredClone(p.bundle.documents[0]);
  Object.assign(law, {
    key: "law",
    kind: "law_reference",
    title: "합성 법령 참고",
    source: "합성 법령 출처",
    reviewedOn: TODAY,
    applicability: "시험 조건에서만 참고",
  });
  p.bundle.documents.unshift(template);
  p.bundle.documents.push(law);
  return p;
}
type Source = ReturnType<typeof source>;
async function fresh(subscribed = true) {
  const c = await setupAuthCompany(t.db);
  if (subscribed) await subscribeForTest(t.db, c.tenantId, ["hr_ops"]);
  const p = source(c.tenantId);
  const save = {
    displayName: "UUID 연결 합성",
    packageJson: JSON.stringify(p),
    draftId: null,
    expectedRevision: 0,
    requestId: randomUUID(),
  };
  const saved = subscribed ? await c.as("hrAll", (tx) => drafts.saveDraft(tx, save)) : null;
  const id = saved?.id ?? randomUUID();
  return { ...c, p, id, input: { draftId: id, expectedRevision: 1, requestId: randomUUID() } };
}
async function revise(c: Awaited<ReturnType<typeof fresh>>, p: Source, expected: number) {
  p.bundle.revision = expected + 1;
  p.evaluation.revision = expected + 1;
  p.evaluation.bundleRevision = expected + 1;
  return c.as("hrAll", (tx) =>
    drafts.saveDraft(tx, {
      draftId: c.id,
      expectedRevision: expected,
      requestId: randomUUID(),
      displayName: "UUID 연결 합성",
      packageJson: JSON.stringify(p),
    }),
  );
}

test("전사HR은 실제 문서/판/조항UUID로 연결하되 template/평가/직원검색은 제외한다", async () => {
  const c = await fresh();
  expect((await c.as("hrAll", (tx) => links.readLinkState(tx, c.id))).linked).toBe(false);
  expect(await c.as("hrAll", (tx) => links.linkDraft(tx, c.input))).toMatchObject({
    linked: true,
    publishable: false,
    reused: false,
  });
  const state = await c.as("hrAll", (tx) => links.readLinkState(tx, c.id));
  expect(state.documents.map((d) => d.key)).toEqual(["education", "law"]);
  expect(JSON.stringify(state)).not.toContain("mustInclude");
  expect(JSON.stringify(state)).not.toContain("합성 교육비 한도는요?");
  const [set] = await t.db.select().from(policyLinkSets).where(eq(policyLinkSets.draftId, c.id));
  const manifest = decryptPolicyLinkManifest(
    set.sealed,
    { tenant: c.tenantId, document: c.id, version: "1" },
    keys,
  ) as { documents: { source: string; reviewedOn: string; applicability: string }[] };
  expect(manifest.documents[1]).toMatchObject({
    source: "합성 법령 출처",
    reviewedOn: TODAY,
    applicability: "시험 조건에서만 참고",
  });
  expect(() =>
    decryptPolicyEvaluation(set.sealed, { tenant: c.tenantId, document: c.id, version: "1" }, keys),
  ).toThrow();
  expect(JSON.stringify(set)).not.toContain("education");
  expect(JSON.stringify(set)).not.toContain("합성");
  const versions = await t.db
    .select()
    .from(helpdeskVersions)
    .where(eq(helpdeskVersions.tenantId, c.tenantId));
  expect(versions).toHaveLength(2);
  for (const v of versions) {
    expect(v.status).toBe("draft");
    expect(v.writeTransactionId).toBe(set.writeTransactionId);
    await expect(c.as("a1", (tx) => regs.read(tx, v.id))).rejects.toThrow();
  }
  expect(
    (await c.as("a1", (tx) => retrieveEvidence(tx, "합성 교육비", () => keys))).sources,
  ).toEqual([]);
  expect(
    await t.db
      .select()
      .from(policyClauseRegistry)
      .where(eq(policyClauseRegistry.tenantId, c.tenantId)),
  ).toHaveLength(2);
});

test("같은요청은같은UUID, 다른대상/판은거부하고새ID중복연결도추가작성하지않는다", async () => {
  const c = await fresh();
  const first = await c.as("hrAll", (tx) => links.linkDraft(tx, c.input));
  expect(await c.as("hrAll", (tx) => links.linkDraft(tx, c.input))).toEqual({
    ...first,
    reused: true,
  });
  await expect(
    c.as("hrAll", (tx) => links.linkDraft(tx, { ...c.input, expectedRevision: 2 })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    c.as("hrAll", (tx) => links.linkDraft(tx, { ...c.input, draftId: randomUUID() })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    c.as("hrAll", (tx) => links.linkDraft(tx, { ...c.input, requestId: randomUUID() })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(
    await t.db.select().from(policyLinkSets).where(eq(policyLinkSets.draftId, c.id)),
  ).toHaveLength(1);
  expect(
    await t.db.select().from(policyLinkRequests).where(eq(policyLinkRequests.draftId, c.id)),
  ).toHaveLength(1);
});

test("문서순서변경/삭제/재추가에도key의문서UUID는유지하고매판/조항UUID는새로만든다", async () => {
  const c = await fresh();
  await c.as("hrAll", (tx) => links.linkDraft(tx, c.input));
  const first = await c.as("hrAll", (tx) => links.readLinkState(tx, c.id));
  const p = structuredClone(c.p);
  p.bundle.documents.reverse();
  await revise(c, p, 1);
  await c.as("hrAll", (tx) =>
    links.linkDraft(tx, { ...c.input, expectedRevision: 2, requestId: randomUUID() }),
  );
  const second = await c.as("hrAll", (tx) => links.readLinkState(tx, c.id));
  for (const d of second.documents) {
    const oldDoc = first.documents.find((v) => v.key === d.key);
    if (!oldDoc) throw new Error("이전 판의 같은 문서가 필요합니다.");
    expect(d.documentId).toBe(oldDoc.documentId);
    expect(d.versionId).not.toBe(oldDoc.versionId);
    expect(d.clauses[0].id).not.toBe(oldDoc.clauses[0].id);
  }
  const removed = structuredClone(p);
  removed.bundle.documents = removed.bundle.documents.filter((d) => d.key !== "education");
  removed.evaluation.cases[0].expected = {
    route: "handoff",
    mustInclude: ["확인 필요"],
    mustNotInclude: [],
    citations: [],
  };
  await revise(c, removed, 2);
  await c.as("hrAll", (tx) =>
    links.linkDraft(tx, { ...c.input, expectedRevision: 3, requestId: randomUUID() }),
  );
  const readded = structuredClone(p);
  await revise(c, readded, 3);
  await c.as("hrAll", (tx) =>
    links.linkDraft(tx, { ...c.input, expectedRevision: 4, requestId: randomUUID() }),
  );
  const fourth = await c.as("hrAll", (tx) => links.readLinkState(tx, c.id));
  const educationId = first.documents.find((d) => d.key === "education")?.documentId;
  expect(educationId).toBeDefined();
  expect(fourth.documents.find((d) => d.key === "education")?.documentId).toBe(educationId);
  expect(await c.as("hrAll", (tx) => links.readLinkState(tx, c.id, 1))).toEqual(first);
  expect(
    await t.db.select().from(policyDocumentOwners).where(eq(policyDocumentOwners.draftId, c.id)),
  ).toHaveLength(2);
});

test("일반/지정HR/리더/경영진/관리자/다른회사/system은연결·매핑조회불가", async () => {
  const c = await fresh(),
    other = await fresh();
  for (const role of ["a1", "hrSales", "admin", "lead1", "exec", "m2"] as const) {
    await expect(c.as(role, (tx) => links.linkDraft(tx, c.input))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(c.as(role, (tx) => links.readLinkState(tx, c.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await c.as(role, (tx) => tx.select().from(policyDocumentOwners))).toEqual([]);
  }
  await expect(other.as("hrAll", (tx) => links.linkDraft(tx, c.input))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(c.run((tx) => links.readLinkState(tx, c.id))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  const missing = await fresh(false);
  await expect(
    missing.as("hrAll", (tx) => links.linkDraft(tx, missing.input)),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await c.as("admin", (tx) => removeRole(tx, c.users.hrAll, "hr"));
  await expect(c.as("hrAll", (tx) => links.linkDraft(tx, c.input))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

test("연결된규정의개별개정/게시/중단은서비스·직접SQL모두거부한다", async () => {
  const c = await fresh();
  await c.as("hrAll", (tx) => links.linkDraft(tx, c.input));
  const state = await c.as("hrAll", (tx) => links.readLinkState(tx, c.id)),
    d = state.documents[0];
  const regulation = await c.as("hrAll", (tx) => regs.read(tx, d.versionId));
  await expect(
    c.as("hrAll", (tx) =>
      regs.createDraft(tx, {
        documentId: d.documentId,
        expectedRevision: regulation.revision,
        title: "우회",
        effectiveFrom: TODAY,
        clauses: [{ name: "무단", body: "내용" }],
      }),
    ),
  ).rejects.toMatchObject({ code: "STATE" });
  await expect(
    c.as("hrAll", (tx) => regs.publish(tx, d.versionId, regulation.revision)),
  ).rejects.toMatchObject({ code: "STATE" });
  await expect(
    c.as("hrAll", (tx) => regs.stop(tx, d.versionId, regulation.revision)),
  ).rejects.toMatchObject({ code: "STATE" });
  await expect(
    c.as("hrAll", async (tx) => {
      await recordAudit(tx, { action: "helpdesk.regulation.publish", targetId: d.versionId });
      await tx
        .update(helpdeskVersions)
        .set({ status: "published", publishedBy: c.users.hrAll, publishedAt: new Date() })
        .where(eq(helpdeskVersions.id, d.versionId));
    }),
  ).rejects.toThrow();
  expect((await c.as("hrAll", (tx) => regs.read(tx, d.versionId))).status).toBe("draft");
});

test("기존단독규정은정상개정/게시되고과거단독문서를묶음에편입하지못한다", async () => {
  const c = await fresh();
  const standalone = await c.as("hrAll", (tx) =>
    regs.createDraft(tx, {
      expectedRevision: 0,
      title: "합성 단독규정",
      effectiveFrom: TODAY,
      clauses: [{ name: "안내", body: "독립적으로 게시하는 합성 안내입니다." }],
    }),
  );
  await c.as("hrAll", (tx) => regs.publish(tx, standalone.id, standalone.revision));
  expect((await c.as("a1", (tx) => regs.read(tx, standalone.id))).title).toBe("합성 단독규정");
  const emptyId = randomUUID();
  await c.as("hrAll", (tx) =>
    tx.insert(helpdeskDocuments).values({ id: emptyId, createdBy: c.users.hrAll }),
  );
  // 커밋 시점의 다른 누락이 아니라 INSERT 즉시의 편입 금지로 거부돼야 한다.
  for (const documentId of [emptyId, standalone.documentId])
    await expect(
      c.as("hrAll", (tx) =>
        tx
          .insert(policyDocumentOwners)
          .values({ draftId: c.id, documentId, createdBy: c.users.hrAll }),
      ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringContaining("Only new policy documents may be owned") },
    });
});

test("요청기록까지쓴뒤실패를외부catch해도규정/소유/매핑/조항/요청은전부원복된다", async () => {
  const c = await fresh();
  await c.as("hrAll", async (tx) => {
    // 마지막 쓰기인 요청기록까지 넣은 뒤 실패시켜 모든 표의 원복을 확인한다.
    const broken = afterAuditWrite(
      tx,
      async () => {
        throw new Error("합성 늦은 연결실패");
      },
      policyLinkRequests,
    );
    await expect(links.linkDraft(broken, c.input)).rejects.toThrow("합성 늦은 연결실패");
    expect(await tx.select().from(policyLinkSets)).toEqual([]);
    await tx.execute(sql`select 1`);
  });
  for (const table of [
    policyDocumentOwners,
    policyLinkDocuments,
    policyClauseRegistry,
    policyLinkSets,
    policyLinkRequests,
    helpdeskDocuments,
    helpdeskVersions,
  ])
    expect(await t.db.select().from(table).where(eq(table.tenantId, c.tenantId))).toEqual([]);
  expect((await c.as("hrAll", (tx) => drafts.readBundle(tx, c.id))).revision).toBe(1);
  expect((await c.as("hrAll", (tx) => links.linkDraft(tx, c.input))).linked).toBe(true);
});

test("오래된기대판·추가필드는연결전에거부한다", async () => {
  const c = await fresh();
  await revise(c, structuredClone(c.p), 1);
  await expect(c.as("hrAll", (tx) => links.linkDraft(tx, c.input))).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(
    c.as("hrAll", (tx) =>
      links.linkDraft(tx, { ...c.input, expectedRevision: 2, publish: true } as typeof c.input),
    ),
  ).rejects.toMatchObject({ code: "INPUT" });
  expect(await t.db.select().from(policyLinkSets).where(eq(policyLinkSets.draftId, c.id))).toEqual(
    [],
  );
});

test("빈규정/미채택template만있는묶음은연결0건으로남고직원공개불가", async () => {
  const c = await fresh();
  const p = structuredClone(c.p);
  p.bundle.documents = p.bundle.documents.filter((d) => d.kind === "template");
  p.evaluation.cases[0].expected = {
    route: "handoff",
    mustInclude: ["확인 필요"],
    mustNotInclude: [],
    citations: [],
  };
  await revise(c, p, 1);
  await c.as("hrAll", (tx) =>
    links.linkDraft(tx, { ...c.input, expectedRevision: 2, requestId: randomUUID() }),
  );
  expect((await c.as("hrAll", (tx) => links.readLinkState(tx, c.id))).documents).toEqual([]);
  expect(
    await t.db.select().from(helpdeskVersions).where(eq(helpdeskVersions.tenantId, c.tenantId)),
  ).toEqual([]);
});

test("Manifest와규정/초안판은목적별키교체후옛키제거해도과거UUID·상태를보존한다", async () => {
  const c = await fresh();
  await c.as("hrAll", (tx) => links.linkDraft(tx, c.input));
  const before = await c.as("hrAll", (tx) => links.readLinkState(tx, c.id));
  const updatedKeys = {
    active: "new",
    keys: new Map([
      ["old", old],
      ["new", newer],
    ]),
  };
  const r = new Regulations(() => updatedKeys),
    s = new PolicyPackageDrafts(
      () => updatedKeys,
      () => hmac,
    ),
    l = new PolicyPackageLinks(() => updatedKeys);
  await c.run((tx) => r.rotate(tx));
  await c.run((tx) => s.rotate(tx));
  expect((await c.run((tx) => l.rotate(tx))).count).toBe(1);
  const restored = new PolicyPackageLinks(() => ({
    active: "new",
    keys: new Map([["new", newer]]),
  }));
  expect((await c.run((tx) => restored.verifyKeys(tx))).count).toBe(1);
  expect(await c.as("hrAll", (tx) => restored.readLinkState(tx, c.id))).toEqual(before);
  const audits = await t.db
    .select()
    .from(auditLogs)
    .where(
      and(eq(auditLogs.targetId, c.id), eq(auditLogs.action, "helpdesk.package.links.create")),
    );
  expect(JSON.stringify(audits)).not.toContain("education");
  expect(JSON.stringify(audits)).not.toContain("합성");
});

test("연결 재봉인 직후 실패를 외부에서 catch해도 Manifest/감사는 원복되고 재시작할 수 있다", async () => {
  const c = await fresh();
  await c.as("hrAll", (tx) => links.linkDraft(tx, c.input));
  const rotating = new PolicyPackageLinks(() => ({
    active: "new",
    keys: new Map([
      ["old", old],
      ["new", newer],
    ]),
  }));
  const read = () =>
    t.db.select().from(policyLinkSets).where(eq(policyLinkSets.tenantId, c.tenantId));
  const before = await read();
  await c.run(async (tx) => {
    const broken = afterPolicyBundleUpdate(
      tx,
      async () => {
        throw new Error("합성 연결 재봉인 실패");
      },
      policyLinkSets,
    );
    await expect(rotating.rotate(broken)).rejects.toThrow("합성 연결 재봉인 실패");
    await tx.execute(sql`select 1`);
  });
  expect(await read()).toEqual(before);
  expect(
    await t.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.targetId, c.id),
          eq(auditLogs.action, "helpdesk.package.links.keys.rotate"),
        ),
      ),
  ).toEqual([]);
  expect((await c.run((tx) => rotating.rotate(tx))).count).toBe(1);
  await expect(c.as("hrAll", (tx) => rotating.rotate(tx))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

test("Manifest는 다른 회사/묶음/판 봉투로 바꿔 쓸 수 없다", async () => {
  const c = await fresh();
  await c.as("hrAll", (tx) => links.linkDraft(tx, c.input));
  const [set] = await t.db.select().from(policyLinkSets).where(eq(policyLinkSets.draftId, c.id));
  const at = { tenant: c.tenantId, document: c.id, version: "1" };
  expect(() => decryptPolicyLinkManifest(set.sealed, at, keys)).not.toThrow();
  for (const patch of [{ tenant: randomUUID() }, { document: randomUUID() }, { version: "2" }])
    expect(() => decryptPolicyLinkManifest(set.sealed, { ...at, ...patch }, keys)).toThrow();
});

test("허용 최대 규모(10문서·1,000조항)도 잘라내지 않고 한 번에 연결한다", async () => {
  const c = await fresh();
  const p = structuredClone(c.p);
  const base = p.bundle.documents[1];
  p.bundle.documents = Array.from({ length: 10 }, (_, i) => ({
    ...base,
    key: i === 0 ? "education" : `doc-${i}`,
    clauses: Array.from({ length: 100 }, (_, j) => ({
      key: j === 0 ? "limit" : `clause-${j}`,
      name: "합성 기준",
      body: "합성 본문",
    })),
  }));
  await revise(c, p, 1);
  const started = Date.now();
  await c.as("hrAll", (tx) =>
    links.linkDraft(tx, { ...c.input, expectedRevision: 2, requestId: randomUUID() }),
  );
  console.info(`최대 규모 연결 ${Date.now() - started}ms`);
  const state = await c.as("hrAll", (tx) => links.readLinkState(tx, c.id));
  expect(state.documents).toHaveLength(10);
  expect(new Set(state.documents.flatMap((d) => d.clauses.map((v) => v.id))).size).toBe(1000);
});
