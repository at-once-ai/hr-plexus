import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { editorOf, packageOf, samplePackage } from "@/app/(app)/helpdesk/package-model";
import type { Tx } from "@/db/client";
import { recordAudit, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { changeEndDate, listPeriods } from "@/modules/subscription";
import { TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { publishablePackage, setupPolicyCompany } from "@/test/policy-publish-fixture";
import { modelRequest } from "./model";
import { PolicyPackageLinks } from "./package-links";
import { policyDrafts } from "./package-schema";
import { PolicyPackageViews } from "./package-view";
import { parsePolicyPackage } from "./policy-package";
import { Regulations } from "./regulations";
import { retrieveEvidence } from "./retrieval";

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
const keys = () => ({ active: "old", keys: new Map([["old", old]]) });
const views = new PolicyPackageViews(keys);
const fresh = () => setupPolicyCompany(t.db, keys, () => hmac);
type Company = Awaited<ReturnType<typeof fresh>>;
const list = (c: Company, filter = "all", page = 1) =>
  c.hr((tx) => views.list(tx, { page, filter }));
const lawReference = {
  kind: "law_reference",
  source: "합성 법령 출처",
  reviewedOn: "2026-10-01",
  applicability: "시험 조건에서만 참고",
};

test("직원은 게시된 규정의 출처·검토일·적용 조건을 상세와 근거에서 함께 받는다", async () => {
  const c = await fresh();
  await c.ready();
  const regulations = new Regulations(keys);
  const employee = <T>(fn: (tx: Tx) => Promise<T>) => c.as("a1", fn);
  expect((await employee((tx) => regulations.list(tx))).items).toEqual([]);
  await c.publish();
  const found = await employee((tx) => retrieveEvidence(tx, "휴게시간", keys));
  expect(found.sources).toHaveLength(1);
  expect(found.sources[0].reference).toEqual(lawReference);
  // 출처는 화면에만 보이고 모델 요청에는 조항 본문만 들어간다.
  expect(JSON.stringify(modelRequest("휴게시간", found.sources))).not.toMatch(
    /합성 법령 출처|시험 조건/,
  );
  const shown = await employee((tx) => regulations.list(tx));
  expect(shown.items.map((i) => i.kind).sort()).toEqual(["company", "law_reference"]);
  const law = shown.items.find((i) => i.kind === "law_reference");
  const detail = await employee((tx) => regulations.read(tx, law?.id ?? ""));
  expect(detail.reference).toEqual(lawReference);
  // 직원 응답에는 정답셋, 서식, 안정key가 없다.
  const all = JSON.stringify([found, shown, detail]);
  for (const hidden of ["미채택", "승인 불필요", "synthetic-", "break-case", '"key"'])
    expect(all).not.toContain(hidden);
});

test("출처 정보는 키 교체 뒤에도 같고 개별 규정에는 붙지 않는다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  const regulations = new Regulations(keys);
  const single = await c.hr((tx) =>
    regulations.createDraft(tx, {
      expectedRevision: 0,
      title: "합성 단독 규정",
      effectiveFrom: TODAY,
      clauses: [{ name: "안내", body: "합성 본문" }],
      reference: lawReference,
    } as never),
  );
  expect(await c.hr((tx) => regulations.read(tx, single.id))).not.toHaveProperty("reference");
  const both = () => ({
    active: "new",
    keys: new Map([
      ["old", old],
      ["new", newer],
    ]),
  });
  await c.run((tx) => new Regulations(both).rotate(tx));
  const found = await c.as("a1", (tx) => retrieveEvidence(tx, "휴게시간", both));
  expect(found.sources[0].reference).toEqual(lawReference);
  expect((await c.run((tx) => new Regulations(both).verifyKeys(tx))).count).toBe(3);
  expect(
    (await c.hr((tx) => new PolicyPackageLinks(both).readLinkState(tx, c.draftId()))).linked,
  ).toBe(true);
});

test("목록은 게시·초안·재검토 상태로 거르고 상태를 정확히 표시한다", async () => {
  const c = await fresh();
  expect(await list(c)).toMatchObject({ tenantId: c.tenantId, items: [], hasMore: false });
  await c.ready();
  expect((await list(c)).items).toMatchObject([
    { displayName: "합성 게시 묶음", revision: 1, published: null, draft: true },
  ]);
  expect((await list(c, "published")).items).toEqual([]);
  await c.publish();
  expect((await list(c, "published")).items).toMatchObject([
    { published: { revision: 1, status: "published", review: "confirmed" }, draft: false },
  ]);
  expect((await list(c, "draft")).items).toEqual([]);
  await c.save();
  expect((await list(c, "draft")).items).toMatchObject([{ revision: 2, draft: true }]);
  await c.link();
  await c.stop("law");
  expect((await list(c, "review")).items).toMatchObject([
    { published: { status: "partially_stopped", review: "review_required" } },
  ]);
  await c.stop(null);
  expect((await list(c, "published")).items).toEqual([]);
  expect((await list(c, "review")).items).toMatchObject([{ published: { status: "stopped" } }]);
  for (const input of [
    { page: 0, filter: "all" },
    { page: 1, filter: "constructor" },
  ])
    await expect(c.hr((tx) => views.list(tx, input))).rejects.toMatchObject({ code: "INPUT" });
  const audits = await t.db.select().from(auditLogs).where(eq(auditLogs.tenantId, c.tenantId));
  expect(JSON.stringify(audits)).not.toContain("합성 게시 묶음");
});

test("목록은 20개씩 나누고 마지막 쪽에서 끝난다", async () => {
  const c = await fresh();
  for (let i = 0; i < 21; i++) {
    const p = publishablePackage(c.tenantId);
    p.bundle.key = `bundle-${i}`;
    p.evaluation.bundleKey = p.bundle.key;
    await c.hr((tx) =>
      c.drafts.saveDraft(tx, {
        displayName: `합성 묶음 ${i}`,
        packageJson: JSON.stringify(p),
        requestId: randomUUID(),
        draftId: null,
        expectedRevision: 0,
      }),
    );
  }
  const first = await list(c),
    second = await list(c, "all", 2);
  expect([first.items.length, first.hasMore, second.items.length, second.hasMore]).toEqual([
    20,
    true,
    1,
    false,
  ]);
  expect(new Set([...first.items, ...second.items].map((i) => i.id)).size).toBe(21);
});

test("보호 자료를 열 수 없어도 목록에서 찾아 화면이 받은 값으로 중단할 수 있다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  const broken = new PolicyPackageViews(() => {
    throw new Error("합성 키 없음");
  });
  const { items } = await c.hr((tx) => broken.list(tx, { page: 1, filter: "all" }));
  expect(items).toMatchObject([{ displayName: null, published: { status: "published" } }]);
  const state = await c.hr((tx) => broken.state(tx, items[0].id));
  expect(state.published?.documents).toHaveLength(2);
  expect(state.published?.documents.every((d) => d.title === null)).toBe(true);
  const normal = await c.hr((tx) => views.state(tx, items[0].id));
  expect(normal.published?.documents.map((d) => d.title).sort()).toEqual([
    "합성 전용 교육지원",
    "합성 휴게 참고",
  ]);
  await c.hr((tx) =>
    c.publisher.stop(tx, {
      draftId: state.id,
      documentId: null,
      expectedSeq: state.seq,
      requestId: randomUUID(),
    }),
  );
  expect((await c.hr((tx) => broken.state(tx, items[0].id))).published).toMatchObject({
    status: "stopped",
    documents: [],
  });
});

test("미리보기는 이전 판과 비교하고 저장과 같은 이유로 거부하며 아무것도 저장하지 않는다", async () => {
  const c = await fresh();
  await c.save();
  const p = publishablePackage(c.tenantId, 2);
  p.bundle.documents = p.bundle.documents.filter((d) => d.key !== "law");
  p.evaluation.cases = p.evaluation.cases.slice(0, 1);
  const input = {
    displayName: "합성 게시 묶음",
    packageJson: JSON.stringify(p),
    draftId: c.draftId() as string | null,
    expectedRevision: 1,
  };
  const preview = await c.hr((tx) => c.drafts.preview(tx, input));
  expect(preview.revision).toBe(2);
  expect(preview.documents.map((d) => [d.title, d.change])).toEqual([
    ["미채택 합성 서식", "changed"],
    ["합성 전용 교육지원", "changed"],
    ["합성 휴게 참고", "removed"],
  ]);
  expect(preview.cases.map((v) => v.change)).toEqual(["same", "removed"]);
  const overwritten = publishablePackage(c.tenantId, 1);
  overwritten.bundle.documents[1].title = "같은 판 변경";
  const renamed = publishablePackage(c.tenantId, 2);
  renamed.evaluation.key = "other-evaluation";
  const rejected: [object, string, string][] = [
    [{ expectedRevision: 2 }, "CONFLICT", "다시 조회"],
    [{ draftId: null, expectedRevision: 0 }, "INPUT", "모두 1판으로 시작"],
    [{ packageJson: JSON.stringify(overwritten) }, "CONFLICT", "덮어쓸 수 없습니다"],
    [{ packageJson: JSON.stringify(renamed) }, "CONFLICT", "새 판으로 수정"],
    [
      { packageJson: JSON.stringify(publishablePackage(randomUUID(), 2)) },
      "INPUT",
      "현재 회사의 규정 묶음 파일이 아닙니다",
    ],
    [{ displayName: " " }, "INPUT", "묶음 이름: "],
  ];
  for (const [patch, code, text] of rejected) {
    const bad = { ...input, ...patch };
    const reason = { code, message: expect.stringContaining(text) };
    await expect(c.hr((tx) => c.drafts.preview(tx, bad))).rejects.toMatchObject(reason);
    await expect(
      c.hr((tx) => c.drafts.saveDraft(tx, { ...bad, requestId: randomUUID() })),
    ).rejects.toMatchObject(reason);
  }
  const rows = await t.db.select().from(policyDrafts).where(eq(policyDrafts.tenantId, c.tenantId));
  expect(rows.map((r) => r.revision)).toEqual([1]);
});

test("입력 오류는 몇 번째 항목인지 알려 주고 입력 원문은 넣지 않는다", async () => {
  const tenant = randomUUID();
  const message = (change: (p: ReturnType<typeof publishablePackage>) => void) => {
    const p = publishablePackage(tenant);
    change(p);
    try {
      parsePolicyPackage(JSON.stringify(p), tenant);
    } catch (error) {
      return (error as Error).message;
    }
    return "통과";
  };
  const clause = message((p) => {
    p.bundle.documents[1].clauses[0].body = "비공개 원문".repeat(500);
  });
  expect(clause).toContain("문서 2 › 조항 1 › 본문: ");
  expect(clause).not.toContain("비공개");
  expect(
    message((p) => {
      p.evaluation.cases[1].expected.citations[0].clauseKey = "missing";
    }),
  ).toBe("문항 2 › 근거 1: 이 판에 없는 조항을 가리킵니다. 근거를 다시 선택하세요.");
  expect(
    message((p) => {
      p.bundle.documents[2].source = "";
    }),
  ).toBe("문서 3: 법령 참고자료에는 출처·검토일·적용 조건이 모두 필요합니다.");
  expect(
    message((p) => {
      p.evaluation.cases[0].asOf = "";
    }),
  ).toBe("문항 1 › 기준일: 날짜를 확인하세요.");
  expect(
    message((p) => {
      p.evaluation.cases[0].expected.mustInclude[1] = " ";
    }),
  ).toContain("문항 1 › 필수 내용 2: ");
});

test("가져오기 화면의 예시는 실제 형식으로 통과한다", () => {
  const tenant = randomUUID();
  expect(() => parsePolicyPackage(JSON.stringify(samplePackage(tenant)), tenant)).not.toThrow();
});

test("검사는 필요할 때만 연결하고 원인을 사람이 찾을 수 있는 이름으로 알려 준다", async () => {
  const c = await fresh();
  const p = publishablePackage(c.tenantId);
  p.bundle.documents[1].effectiveFrom = "2026-10-31";
  p.evaluation.cases = p.evaluation.cases.slice(1);
  await c.save(p);
  const check = async () => {
    const target = await c.target();
    return c.hr((tx) => views.check(tx, { ...target, requestId: randomUUID() }));
  };
  expect(await check()).toMatchObject({
    passed: false,
    issues: [{ code: "document_not_effective", title: "합성 전용 교육지원", caseNumber: null }],
  });
  await c.save();
  expect(await check()).toMatchObject({ passed: true, issues: [] });
  expect(await check()).toMatchObject({ passed: true, issues: [] });
  const stale = { ...(await c.target()), expectedRevision: 1, requestId: randomUUID() };
  await expect(c.hr((tx) => views.check(tx, stale))).rejects.toMatchObject({ code: "CONFLICT" });
});

test("문항 목록은 요약만, 상세는 한 문항과 근거만 돌려준다", async () => {
  const c = await fresh();
  await c.ready();
  const cases = await c.hr((tx) => views.cases(tx, c.draftId()));
  expect(cases).toMatchObject({ checked: true, reviewable: true, purpose: "holdout" });
  expect(cases.cases.map((v) => v.confirmed)).toEqual([true, true]);
  expect(JSON.stringify(cases)).not.toMatch(/mustInclude|승인 불필요|100만원/);
  const detail = await c.hr((tx) => views.readCase(tx, c.draftId(), 1, "break-case"));
  expect(detail.sources).toMatchObject([{ title: "합성 휴게 참고", ...lawReference }]);
  expect(JSON.stringify(detail)).not.toContain("교육비");
  await expect(c.hr((tx) => views.readCase(tx, c.draftId(), 1, "missing"))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  const bundle = await c.hr((tx) => views.bundle(tx, c.draftId()));
  expect(JSON.stringify(bundle)).not.toMatch(/"key"|mustInclude/);
  await c.publish();
  expect(await c.hr((tx) => views.cases(tx, c.draftId()))).toMatchObject({ reviewable: false });
  await c.save();
  await c.link();
  await c.stop("law");
  const history = await c.hr((tx) => views.history(tx, c.draftId(), 1));
  expect(history.versions.map((v) => v.revision)).toEqual([2, 1]);
  expect(history.events.map((e) => [e.kind, e.revision])).toEqual([
    ["stop_document", 1],
    ["publish", 1],
  ]);
});

test("전사HR 외 역할·타사·system·구독 종료 뒤에는 관리 조회를 모두 거부한다", async () => {
  const c = await fresh(),
    other = await fresh();
  await c.ready();
  const target = { ...(await c.target()), requestId: randomUUID() };
  const own: ((tx: Tx) => Promise<unknown>)[] = [
    (tx) => views.state(tx, c.draftId()),
    (tx) => views.bundle(tx, c.draftId()),
    (tx) => views.edit(tx, c.draftId()),
    (tx) => views.cases(tx, c.draftId()),
    (tx) => views.readCase(tx, c.draftId(), 1, "break-case"),
    (tx) => views.check(tx, target),
    (tx) => views.history(tx, c.draftId(), 1),
  ];
  const all = [...own, (tx: Tx) => views.list(tx, { page: 1, filter: "all" })];
  const denied = { code: "NOT_FOUND" };
  for (const action of all) {
    for (const role of ["a1", "hrSales", "admin", "exec", "lead1"] as const)
      await expect(c.as(role, action)).rejects.toMatchObject(denied);
    await expect(c.run(action)).rejects.toMatchObject(denied);
  }
  for (const action of own) await expect(other.hr(action)).rejects.toMatchObject(denied);
  expect((await list(other)).items).toEqual([]);
  const [period] = await c.run((tx) => listPeriods(tx));
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    (tx) => changeEndDate(tx, { subscriptionId: period.id, endDate: TODAY, reason: "합성 종료" }),
    { today: TODAY },
  );
  for (const action of all)
    await expect(c.as("hrAll", action, { today: "2026-10-31" })).rejects.toMatchObject(denied);
});

test("출처 없이 봉인된 묶음 규정은 정상 자료로 취급하지 않는다", async () => {
  const c = await fresh();
  await c.save();
  await c.link();
  const { documents } = await c.hr((tx) => c.links.readLinkState(tx, c.draftId()));
  const { helpdeskVersions } = await import("./schema");
  const { encryptRegulation, decryptRegulation } = await import("./crypto");
  const d = documents[0];
  const [row] = await t.db
    .select()
    .from(helpdeskVersions)
    .where(eq(helpdeskVersions.id, d.versionId));
  const at = { tenant: c.tenantId, document: d.documentId, version: d.versionId };
  const { reference: _, ...content } = decryptRegulation(row.sealed, at, keys()) as Record<
    string,
    unknown
  >;
  await c.run(async (tx) => {
    await recordAudit(tx, { action: "helpdesk.keys.rotate", detail: { count: 1 } });
    await tx
      .update(helpdeskVersions)
      .set({ sealed: encryptRegulation(content, at, keys()) })
      .where(eq(helpdeskVersions.id, d.versionId));
  });
  await expect(c.hr((tx) => c.links.readLinkState(tx, c.draftId()))).rejects.toMatchObject({
    code: "CRYPTO",
  });
});

test("편집 화면은 저장된 내용을 바꾸지 않고 판 번호만 올려 되돌려준다", async () => {
  const c = await fresh();
  await c.save();
  const value = await c.hr((tx) => views.edit(tx, c.draftId()));
  const next = packageOf(editorOf(c.tenantId, value));
  expect(next.bundle).toEqual({ ...value.bundle, revision: 2 });
  expect(next.evaluation).toEqual({ ...value.evaluation, revision: 2, bundleRevision: 2 });
  const preview = await c.hr((tx) =>
    c.drafts.preview(tx, {
      displayName: value.displayName,
      packageJson: JSON.stringify(next),
      draftId: value.id,
      expectedRevision: value.revision,
    }),
  );
  expect([...preview.documents, ...preview.cases].every((v) => v.change === "same")).toBe(true);
});
