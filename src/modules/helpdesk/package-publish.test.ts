import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Tx } from "@/db/client";
import { assignRole, recordAudit, removeRole, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { changeEndDate, listPeriods } from "@/modules/subscription";
import { afterAuditWrite } from "@/test/audit-interleave";
import { TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { publishablePackage, setupPolicyCompany } from "@/test/policy-publish-fixture";
import { PolicyPackageDrafts } from "./package-drafts";
import { PolicyPackageLinks } from "./package-links";
import { PolicyPackagePublisher } from "./package-publish";
import { policyEvaluationVersions } from "./package-schema";
import { policyCaseReviews, policyChecks, policyEvents } from "./publish-schema";
import { Regulations } from "./regulations";
import { retrieveEvidence } from "./retrieval";
import { helpdeskVersions } from "./schema";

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
const fresh = () => setupPolicyCompany(t.db, keys, () => hmac);
type Company = Awaited<ReturnType<typeof fresh>>;
const search = async (c: Company, question: string) =>
  (await c.as("a1", (tx) => retrieveEvidence(tx, question, keys))).sources.map((s) => s.body);
const published = async (c: Company) =>
  (
    await t.db
      .select()
      .from(helpdeskVersions)
      .where(
        and(eq(helpdeskVersions.tenantId, c.tenantId), eq(helpdeskVersions.status, "published")),
      )
  ).map((v) => v.id);

test("검사와 모든 문항 확인을 마친 묶음만 게시되고 직원 검색에 나온다", async () => {
  const c = await fresh();
  await c.save();
  await c.link();
  expect(await c.state()).toMatchObject({
    seq: 0,
    published: null,
    candidate: { revision: 1, checked: false, cases: [{ confirmed: false }, { confirmed: false }] },
  });
  await expect(c.confirm("education-case")).rejects.toMatchObject({ code: "STATE" });
  await expect(c.publish()).rejects.toMatchObject({ code: "STATE" });
  expect(await c.check()).toMatchObject({ passed: true, issues: [] });
  await expect(c.publish()).rejects.toMatchObject({ code: "STATE" });
  await c.confirm("education-case");
  await expect(c.publish()).rejects.toMatchObject({ code: "STATE" });
  expect(await search(c, "교육비")).toEqual([]);
  await c.confirm("break-case");
  const { result } = await c.publish();
  expect(result).toMatchObject({ revision: 1, seq: 1, reused: false });
  expect(await search(c, "교육비")).toEqual([expect.stringContaining("100만원")]);
  expect(await search(c, "휴게시간")).toEqual([expect.stringContaining("근로시간 도중")]);
  const state = await c.state();
  expect(state).toMatchObject({
    seq: 1,
    published: { revision: 1, status: "published", review: "confirmed" },
    candidate: null,
  });
  expect(JSON.stringify(state)).not.toContain("합성");
  const audits = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, c.draftId()));
  expect(JSON.stringify(audits)).not.toContain("합성");
  expect(JSON.stringify(audits)).not.toContain("education");
});

test("교체는 이전 판을 내리고 새 판만 남기며 이전 확인을 이어받지 않는다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  const first = await published(c);
  await c.save();
  expect(await c.state()).toMatchObject({
    published: { revision: 1, status: "published" },
    candidate: { revision: 2, checked: false },
  });
  expect(await search(c, "교육비")).toEqual([expect.stringContaining("100만원")]);
  await c.link();
  await c.check();
  await c.confirm("education-case", "break-case");
  await c.publish();
  expect(await search(c, "교육비")).toEqual([expect.stringContaining("200만원")]);
  const now = await published(c);
  expect(now).toHaveLength(2);
  expect(now.some((id) => first.includes(id))).toBe(false);
  const before = await t.db
    .select()
    .from(helpdeskVersions)
    .where(inArray(helpdeskVersions.id, first));
  expect(before.every((v) => v.status === "stopped")).toBe(true);
  expect((await c.hr((tx) => c.links.readLinkState(tx, c.draftId(), 1))).linked).toBe(true);
});

test("새 판에서 뺀 문서는 교체할 때 함께 내려간다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  const p = publishablePackage(c.tenantId, 2);
  p.bundle.documents = p.bundle.documents.filter((d) => d.key !== "law");
  p.evaluation.cases = p.evaluation.cases.slice(0, 1);
  await c.save(p);
  await c.link();
  await c.check();
  await c.confirm("education-case");
  await c.publish();
  expect(await search(c, "휴게시간")).toEqual([]);
  expect(await published(c)).toHaveLength(1);
});

test("후보를 확인하는 사이 기존 게시판이 중단되면 다시 확인해야 한다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  await c.ready();
  const stale = { ...(await c.target()), requestId: randomUUID() };
  await c.stop("education");
  await expect(c.hr((tx) => c.publisher.publish(tx, stale))).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect(await c.state()).toMatchObject({
    seq: 2,
    published: { revision: 1, status: "partially_stopped", review: "review_required" },
    candidate: { revision: 2, checked: false, cases: [{ confirmed: false }, { confirmed: false }] },
  });
  await expect(c.publish()).rejects.toMatchObject({ code: "STATE" });
  const reviews = await t.db
    .select()
    .from(policyCaseReviews)
    .where(eq(policyCaseReviews.tenantId, c.tenantId));
  expect(reviews).toHaveLength(4);
  await c.check();
  await c.confirm("education-case", "break-case");
  await c.publish();
  expect(await published(c)).toHaveLength(2);
});

test("중단은 검사·확인과 보호 자료 상태를 기다리지 않고 즉시 적용된다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  const education = await c.documentId("education"),
    law = await c.documentId("law");
  // 정답셋과 규정 봉투를 열 수 없어도 상태를 읽고 그 값으로 중단할 수 있어야 한다.
  const live = () => c.hr((tx) => noKeys.readPublication(tx, c.draftId()));
  const noKeys = new PolicyPackagePublisher(() => {
    throw new Error("키를 읽으면 안 됩니다.");
  });
  const stop = (documentId: string | null, expectedSeq: number) =>
    c.hr((tx) =>
      noKeys.stop(tx, { draftId: c.draftId(), documentId, expectedSeq, requestId: randomUUID() }),
    );
  await expect(c.hr((tx) => noKeys.readState(tx, c.draftId()))).resolves.toMatchObject({
    candidate: null,
  });
  const shown = await live();
  expect(shown.published?.documents.map((d) => d.documentId).sort()).toEqual(
    [education, law].sort(),
  );
  await stop(education, shown.seq);
  expect(await search(c, "교육비")).toEqual([]);
  expect(await search(c, "휴게시간")).toHaveLength(1);
  await expect(stop(education, 2)).rejects.toMatchObject({ code: "STATE" });
  await expect(stop(law, 1)).rejects.toMatchObject({ code: "CONFLICT" });
  await c.save();
  await expect(c.hr((tx) => noKeys.readState(tx, c.draftId()))).rejects.toThrow();
  await stop(null, (await live()).seq);
  expect(await published(c)).toEqual([]);
  expect((await c.state()).published).toMatchObject({ status: "stopped", documents: [] });
  await expect(stop(null, 3)).rejects.toMatchObject({ code: "STATE" });
});

test("중단 취소는 없고 이미 게시했던 판은 다시 검사에 통과하지 못한다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  await c.stop(null);
  expect((await c.state()).candidate).toBeNull();
  expect(await c.check()).toMatchObject({
    passed: false,
    issues: [{ code: "revision_already_used" }],
  });
});

test("확인한 HR이 권한을 잃으면 다른 전사HR이 다시 확인해야 게시된다", async () => {
  const c = await fresh();
  await c.ready();
  await c.as("admin", async (tx) => {
    await removeRole(tx, c.users.hrSales, "hr");
    await assignRole(tx, c.users.hrSales, { role: "hr" });
    await removeRole(tx, c.users.hrAll, "hr");
  });
  const target = { draftId: c.draftId(), expectedRevision: 1, expectedSeq: 0 };
  const second = <T>(fn: (tx: Tx) => Promise<T>) => c.as("hrSales", fn);
  const publish = () =>
    second((tx) => c.publisher.publish(tx, { ...target, requestId: randomUUID() }));
  expect((await second((tx) => c.publisher.readState(tx, c.draftId()))).candidate).toMatchObject({
    checked: true,
    cases: [{ confirmed: false }, { confirmed: false }],
  });
  await expect(publish()).rejects.toMatchObject({ code: "STATE" });
  await expect(
    second((tx) =>
      tx.insert(policyEvents).values({
        draftId: c.draftId(),
        seq: 1,
        kind: "publish",
        revision: 1,
        requestId: randomUUID(),
        createdBy: c.users.hrSales,
      }),
    ),
  ).rejects.toMatchObject({
    cause: { message: expect.stringContaining("Policy check and every case review required") },
  });
  for (const caseId of ["education-case", "break-case"])
    await second((tx) => c.publisher.confirmCase(tx, { ...target, caseId }));
  expect(await publish()).toMatchObject({ seq: 1 });
});

test("구독이 끝나면 조회·검사·확인·게시·중단을 모두 거부한다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  await c.ready();
  const target = await c.target();
  const [period] = await c.run((tx) => listPeriods(tx));
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    (tx) => changeEndDate(tx, { subscriptionId: period.id, endDate: TODAY, reason: "합성 종료" }),
    { today: TODAY },
  );
  const stop = {
    draftId: c.draftId(),
    documentId: null,
    expectedSeq: 1,
    requestId: randomUUID(),
  };
  const actions: ((tx: Tx) => Promise<unknown>)[] = [
    (tx) => c.publisher.readPublication(tx, c.draftId()),
    (tx) => c.publisher.readState(tx, c.draftId()),
    (tx) => c.publisher.check(tx, target),
    (tx) => c.publisher.confirmCase(tx, { ...target, caseId: "break-case" }),
    (tx) => c.publisher.publish(tx, { ...target, requestId: randomUUID() }),
    (tx) => c.publisher.stop(tx, stop),
  ];
  for (const action of actions)
    await expect(c.as("hrAll", action, { today: "2026-10-31" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  expect(await c.hr((tx) => c.publisher.stop(tx, stop))).toMatchObject({ seq: 2 });
});

test("같은 요청은 한 번만 적용하고 같은 ID의 다른 내용은 거부한다", async () => {
  const c = await fresh();
  await c.ready();
  const { input, result } = await c.publish();
  expect(await c.hr((tx) => c.publisher.publish(tx, input))).toEqual({ ...result, reused: true });
  await expect(
    c.hr((tx) => c.publisher.publish(tx, { ...input, expectedRevision: 2 })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const stopped = await c.stop("law");
  expect(await c.hr((tx) => c.publisher.stop(tx, stopped.input))).toMatchObject({ reused: true });
  for (const patch of [{ documentId: null }, { expectedSeq: 0 }, { requestId: input.requestId }])
    await expect(
      c.hr((tx) => c.publisher.stop(tx, { ...stopped.input, ...patch })),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  // 게시 뒤 중단이 있었어도 원래 게시 요청의 재전송은 결과만 돌려주고 다시 게시하지 않는다.
  expect(await c.hr((tx) => c.publisher.publish(tx, input))).toMatchObject({ seq: 1 });
  expect(await published(c)).toHaveLength(1);
  expect(
    await t.db.select().from(policyEvents).where(eq(policyEvents.tenantId, c.tenantId)),
  ).toHaveLength(2);
});

test("같은 문항을 다시 확인해도 기록은 하나이고 없는 문항은 거부한다", async () => {
  const c = await fresh();
  await c.save();
  await c.link();
  await c.check();
  await c.check();
  const target = await c.target();
  const confirm = (caseId: string) =>
    c.hr((tx) => c.publisher.confirmCase(tx, { ...target, caseId }));
  expect(await confirm("education-case")).toEqual({ confirmed: 1, total: 2, reused: false });
  expect(await confirm("education-case")).toEqual({ confirmed: 1, total: 2, reused: true });
  await expect(confirm("missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    c.hr((tx) =>
      c.publisher.confirmCase(tx, { ...target, caseId: "break-case", all: true } as never),
    ),
  ).rejects.toMatchObject({ code: "INPUT" });
  expect(
    await t.db.select().from(policyChecks).where(eq(policyChecks.tenantId, c.tenantId)),
  ).toHaveLength(1);
});

test("미연결·미래 시행·만료·서식만 있는 묶음은 검사 원인을 알려 주고 통과로 저장하지 않는다", async () => {
  const c = await fresh();
  await c.save();
  expect(await c.check()).toMatchObject({ passed: false, issues: [{ code: "not_linked" }] });
  const dated = publishablePackage(c.tenantId, 2);
  dated.bundle.documents[1].effectiveFrom = "2026-10-31";
  Object.assign(dated.bundle.documents[2], { effectiveTo: "2026-10-29" });
  for (const item of dated.evaluation.cases)
    item.expected = {
      route: "handoff",
      mustInclude: ["확인 필요"],
      mustNotInclude: [],
      citations: [],
    };
  await c.save(dated);
  await c.link();
  expect((await c.check()).issues).toEqual([
    { code: "document_not_effective", documentKey: "education" },
    { code: "document_not_effective", documentKey: "law" },
  ]);
  const template = structuredClone(dated);
  template.bundle.documents = template.bundle.documents.slice(0, 1);
  template.bundle.revision = 3;
  template.evaluation.revision = 3;
  template.evaluation.bundleRevision = 3;
  await c.save(template);
  await c.link();
  expect((await c.check()).issues).toEqual([{ code: "no_searchable_document" }]);
  expect(
    await t.db.select().from(policyChecks).where(eq(policyChecks.tenantId, c.tenantId)),
  ).toEqual([]);
});

test("검사 통과 뒤 날짜가 지나 시행이 끝난 문서는 게시할 수 없고 기존 판이 남는다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  const before = await published(c);
  const p = publishablePackage(c.tenantId, 2);
  Object.assign(p.bundle.documents[2], { effectiveTo: TODAY });
  for (const item of p.evaluation.cases) item.asOf = TODAY;
  await c.ready(p);
  const input = { ...(await c.target()), requestId: randomUUID() };
  await expect(
    c.as("hrAll", (tx) => c.publisher.publish(tx, input), { today: "2026-10-31" }),
  ).rejects.toMatchObject({ code: "STATE" });
  expect(await published(c)).toEqual(before);
});

test("직원 검색 상한은 단독 규정까지 합산하고 교체되는 이전 판은 빼고 센다", async () => {
  const c = await fresh();
  const regulations = new Regulations(keys);
  const standalone = async (i: number) => {
    const saved = await c.hr((tx) =>
      regulations.createDraft(tx, {
        expectedRevision: 0,
        title: `합성 단독 ${i}`,
        effectiveFrom: TODAY,
        clauses: [{ name: "안내", body: "합성 단독 본문" }],
      }),
    );
    await c.hr((tx) => regulations.publish(tx, saved.id, saved.revision));
  };
  for (let i = 0; i < 48; i++) await standalone(i);
  await c.ready();
  await c.publish();
  await c.save();
  await c.link();
  expect((await c.check()).passed).toBe(true);
  await standalone(48);
  expect(await c.check()).toMatchObject({ passed: false, issues: [{ code: "search_capacity" }] });
  await c.confirm("education-case", "break-case");
  await expect(c.publish()).rejects.toMatchObject({ code: "STATE" });
  expect((await c.state()).published).toMatchObject({ revision: 1, status: "published" });
});

test("검색 본문 합계가 4MiB를 넘으면 게시할 수 없다", async () => {
  const c = await fresh();
  const regulations = new Regulations(keys);
  const large = async (i: number) => {
    const saved = await c.hr((tx) =>
      regulations.createDraft(tx, {
        expectedRevision: 0,
        title: `합성 대용량 ${i}`,
        effectiveFrom: TODAY,
        clauses: Array.from({ length: 100 }, () => ({ name: "안내", body: "가".repeat(2000) })),
      }),
    );
    await c.hr((tx) => regulations.publish(tx, saved.id, saved.revision));
  };
  for (let i = 0; i < 6; i++) await large(i);
  await c.save();
  await c.link();
  expect((await c.check()).passed).toBe(true);
  await large(6);
  expect(await c.check()).toMatchObject({ passed: false, issues: [{ code: "search_capacity" }] });
});

test("전사HR 외 역할·타사·system·역할 회수 뒤에는 어떤 동작도 할 수 없다", async () => {
  const c = await fresh(),
    other = await fresh();
  await c.ready();
  const target = await c.target();
  const actions: ((tx: Tx) => Promise<unknown>)[] = [
    (tx) => c.publisher.readState(tx, c.draftId()),
    (tx) => c.publisher.check(tx, target),
    (tx) => c.publisher.confirmCase(tx, { ...target, caseId: "break-case" }),
    (tx) => c.publisher.publish(tx, { ...target, requestId: randomUUID() }),
    (tx) =>
      c.publisher.stop(tx, {
        draftId: c.draftId(),
        documentId: null,
        expectedSeq: 0,
        requestId: randomUUID(),
      }),
  ];
  const denied = { code: "NOT_FOUND" };
  for (const action of actions) {
    for (const role of ["a1", "hrSales", "admin", "exec", "lead1"] as const)
      await expect(c.as(role, (tx) => action(tx))).rejects.toMatchObject(denied);
    await expect(other.hr((tx) => action(tx))).rejects.toMatchObject(denied);
    await expect(c.run((tx) => action(tx))).rejects.toMatchObject(denied);
  }
  for (const table of [policyChecks, policyCaseReviews, policyEvents]) {
    expect(await c.as("a1", (tx) => tx.select().from(table))).toEqual([]);
    expect(await c.run((tx) => tx.select().from(table))).toEqual([]);
  }
  await c.as("admin", (tx) => removeRole(tx, c.users.hrAll, "hr"));
  for (const action of actions)
    await expect(c.hr((tx) => action(tx))).rejects.toMatchObject(denied);
});

test("교체 마지막 단계에서 실패해도 이전 판·새 판·사건·감사가 모두 원복된다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  await c.ready();
  const before = await t.db
    .select()
    .from(helpdeskVersions)
    .where(eq(helpdeskVersions.tenantId, c.tenantId));
  const input = { ...(await c.target()), requestId: randomUUID() };
  const audits = () =>
    t.db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, c.tenantId))
      .orderBy(auditLogs.id);
  // 판 연결과 정답셋 열람 감사는 저장점 밖의 조회 기록이므로 게시·중단 감사만 비교한다.
  const transitions = () =>
    t.db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, c.tenantId),
          inArray(auditLogs.action, [
            "helpdesk.package.publish",
            "helpdesk.regulation.publish",
            "helpdesk.regulation.stop",
          ]),
        ),
      )
      .orderBy(auditLogs.id);
  const beforeAudits = await transitions(),
    beforeAll = await audits();
  await c.hr(async (tx) => {
    // 이전 판 2건 중단, 새 판 2건 게시에 이은 다섯 번째 감사가 묶음 게시 기록이다.
    let regulationAudits = 0;
    const broken = afterAuditWrite(tx, async () => {
      const { rows } = await tx.execute(
        sql`select count(*)::int as n from helpdesk_policy_events where draft_id=${c.draftId()}::uuid and seq=2`,
      );
      if ((rows[0] as { n: number }).n && ++regulationAudits === 5)
        throw new Error("합성 교체 실패");
    });
    await expect(c.publisher.publish(broken, input)).rejects.toThrow("합성 교체 실패");
    await tx.execute(sql`select 1`);
  });
  expect(
    await t.db.select().from(helpdeskVersions).where(eq(helpdeskVersions.tenantId, c.tenantId)),
  ).toEqual(before);
  expect(await transitions()).toEqual(beforeAudits);
  expect((await audits()).length).toBeGreaterThan(beforeAll.length);
  expect((await c.state()).seq).toBe(1);
  expect(await c.hr((tx) => c.publisher.publish(tx, input))).toMatchObject({ seq: 2 });
});

test("직접 SQL로 확인 없이 게시하거나 사건과 다른 상태를 커밋할 수 없다", async () => {
  const c = await fresh();
  await c.save();
  await c.link();
  await c.check();
  const event = (over: Partial<typeof policyEvents.$inferInsert> = {}) => ({
    draftId: c.draftId(),
    seq: 1,
    kind: "publish" as const,
    revision: 1,
    requestId: randomUUID(),
    createdBy: c.users.hrAll,
    ...over,
  });
  const reason = (text: string) => ({ cause: { message: expect.stringContaining(text) } });
  await c.confirm("education-case");
  await expect(c.hr((tx) => tx.insert(policyEvents).values(event()))).rejects.toMatchObject(
    reason("Policy check and every case review required"),
  );
  await expect(
    c.hr((tx) => tx.insert(policyEvents).values(event({ kind: "stop_all" }))),
  ).rejects.toMatchObject(reason("Published policy revision required"));
  await c.confirm("break-case");
  await expect(
    c.hr((tx) => tx.insert(policyEvents).values(event({ seq: 2 }))),
  ).rejects.toMatchObject(reason("Current policy state required"));
  const audited = (complete: (tx: Tx) => Promise<unknown>) =>
    c.hr(async (tx) => {
      await tx.insert(policyEvents).values(event());
      await complete(tx);
      await tx.execute(sql`set constraints all immediate`);
    });
  await expect(audited(async () => {})).rejects.toMatchObject(
    reason("Policy event audit required"),
  );
  await expect(
    audited((tx) =>
      recordAudit(tx, {
        action: "helpdesk.package.publish",
        targetId: c.draftId(),
        detail: { revision: 1, seq: 1 },
      }),
    ),
  ).rejects.toMatchObject(reason("Policy event and regulation state must match"));
  await expect(
    audited((tx) => tx.insert(policyEvents).values(event({ seq: 2, kind: "stop_all" }))),
  ).rejects.toMatchObject(reason("One policy event per transaction"));
  await expect(
    c.hr((tx) =>
      tx.insert(policyCaseReviews).values({
        draftId: c.draftId(),
        revision: 1,
        stateSeq: 0,
        checker: "structure-v1",
        caseIndex: 2,
        createdBy: c.users.hrAll,
      }),
    ),
  ).rejects.toMatchObject(reason("Passed policy check required"));
  for (const table of ["checks", "case_reviews", "events"]) {
    const { rows } = await t.db.execute(
      sql`select has_table_privilege('app_user',${`helpdesk_policy_${table}`},'UPDATE') as u, has_table_privilege('app_user',${`helpdesk_policy_${table}`},'DELETE') as d, has_column_privilege('operator_archive_check_owner',${`helpdesk_policy_${table}`},'tenant_id','SELECT') as t, has_column_privilege('operator_archive_check_owner',${`helpdesk_policy_${table}`},'draft_id','SELECT') as x`,
    );
    expect(rows[0]).toEqual({ u: false, d: false, t: true, x: false });
  }
  expect((await c.publish()).result.seq).toBe(1);
  // 게시 중인 소유 규정은 여전히 개별 기능으로 내릴 수 없다.
  const [versionId] = await published(c);
  const regulations = new Regulations(keys);
  const current = await c.hr((tx) => regulations.read(tx, versionId));
  await expect(
    c.hr((tx) => regulations.stop(tx, versionId, current.revision)),
  ).rejects.toMatchObject({ code: "STATE" });
  await expect(
    c.hr(async (tx) => {
      await recordAudit(tx, { action: "helpdesk.regulation.stop", targetId: versionId });
      await tx
        .update(helpdeskVersions)
        .set({ status: "stopped", stoppedBy: c.users.hrAll, stoppedAt: new Date() })
        .where(eq(helpdeskVersions.id, versionId));
    }),
  ).rejects.toMatchObject(reason("Policy owned regulations require package workflow"));
});

test("직접 SQL로 일부만 게시하거나 이전 판을 남기거나 다른 문서를 내릴 수 없다", async () => {
  const c = await fresh();
  const reason = (text: string) => ({ cause: { message: expect.stringContaining(text) } });
  const mismatch = reason("Policy event and regulation state must match"),
    workflow = reason("Policy owned regulations require package workflow");
  const move = async (tx: Tx, id: string, status: "published" | "stopped") => {
    await recordAudit(tx, {
      action: status === "published" ? "helpdesk.regulation.publish" : "helpdesk.regulation.stop",
      targetId: id,
    });
    const actor = c.users.hrAll,
      at = new Date();
    await tx
      .update(helpdeskVersions)
      .set(
        status === "published"
          ? { status, publishedBy: actor, publishedAt: at }
          : { status, stoppedBy: actor, stoppedAt: at },
      )
      .where(eq(helpdeskVersions.id, id));
  };
  const event = (
    over: { seq: number; revision: number } & Partial<typeof policyEvents.$inferInsert>,
    run: (tx: Tx) => Promise<unknown>,
  ) =>
    c.hr(async (tx) => {
      const kind = over.kind ?? "publish";
      await tx.insert(policyEvents).values({
        draftId: c.draftId(),
        requestId: randomUUID(),
        createdBy: c.users.hrAll,
        kind,
        ...over,
      });
      await recordAudit(tx, {
        action: kind === "publish" ? "helpdesk.package.publish" : "helpdesk.package.stop",
        targetId: c.draftId(),
        detail: { revision: over.revision, seq: over.seq },
      });
      await run(tx);
      await tx.execute(sql`set constraints all immediate`);
    });
  const versions = async (revision: number) => {
    const { documents } = await c.hr((tx) => c.links.readLinkState(tx, c.draftId(), revision));
    return Object.fromEntries(documents.map((d) => [d.key, d]));
  };
  await c.ready();
  const first = await versions(1);
  await expect(
    event({ seq: 1, revision: 1 }, (tx) => move(tx, first.education.versionId, "published")),
  ).rejects.toMatchObject(mismatch);
  // 제약 검사를 앞당겨 통과한 뒤 같은 트랜잭션에서 상태를 더 바꾸는 우회.
  await expect(
    c.hr(async (tx) => {
      const input = { draftId: c.draftId(), expectedRevision: 1, expectedSeq: 0 };
      await c.publisher.publish(tx, { ...input, requestId: randomUUID() });
      await tx.execute(sql`set constraints all immediate`);
      await move(tx, first.law.versionId, "stopped");
    }),
  ).rejects.toMatchObject(workflow);
  await c.publish();
  await expect(
    event(
      { seq: 2, revision: 1, kind: "stop_document", documentId: first.education.documentId },
      (tx) => move(tx, first.law.versionId, "stopped"),
    ),
  ).rejects.toMatchObject(workflow);
  const p = publishablePackage(c.tenantId, 2);
  p.bundle.documents = p.bundle.documents.filter((d) => d.key !== "law");
  p.evaluation.cases = p.evaluation.cases.slice(0, 1);
  await c.save(p);
  await c.link();
  await c.check();
  await c.confirm("education-case");
  const second = await versions(2);
  await expect(
    event({ seq: 2, revision: 2 }, async (tx) => {
      await move(tx, first.education.versionId, "stopped");
      await move(tx, second.education.versionId, "published");
    }),
  ).rejects.toMatchObject(mismatch);
  expect(await published(c)).toHaveLength(2);
  await c.stop(null);
  await expect(
    event({ seq: 3, revision: 1, kind: "stop_all" }, async () => {}),
  ).rejects.toMatchObject(reason("Published regulation required"));
});

test("직접 SQL로 실패한 검사나 다른 문항의 감사를 통과 증거로 쓸 수 없다", async () => {
  const c = await fresh();
  await c.save();
  await c.link();
  const state = {
    draftId: c.draftId(),
    revision: 1,
    stateSeq: 0,
    checker: "structure-v1",
    createdBy: c.users.hrAll,
  };
  const required = { cause: { message: expect.stringContaining("Policy review audit required") } };
  await expect(
    c.hr(async (tx) => {
      await recordAudit(tx, {
        action: "helpdesk.package.check",
        targetId: c.draftId(),
        detail: { revision: 1, seq: 0, passed: false },
      });
      await tx.insert(policyChecks).values({ ...state, caseCount: 1 });
    }),
  ).rejects.toMatchObject(required);
  await c.check();
  await expect(
    c.hr(async (tx) => {
      await recordAudit(tx, {
        action: "helpdesk.package.case.confirm",
        targetId: c.draftId(),
        detail: { revision: 1, seq: 0, index: 0 },
      });
      await tx.insert(policyCaseReviews).values([
        { ...state, caseIndex: 0 },
        { ...state, caseIndex: 1 },
      ]);
    }),
  ).rejects.toMatchObject(required);
});

test("게시한 뒤에도 키 교체와 과거 판 조회가 되고 다음 판을 연결할 수 있다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  const before = await c.hr((tx) => c.links.readLinkState(tx, c.draftId()));
  const both = () => ({
    active: "new",
    keys: new Map([
      ["old", old],
      ["new", newer],
    ]),
  });
  await c.run((tx) => new Regulations(both).rotate(tx));
  await c.run((tx) => new PolicyPackageDrafts(both, () => hmac).rotate(tx));
  await c.run((tx) => new PolicyPackageLinks(both).rotate(tx));
  const only = () => ({ active: "new", keys: new Map([["new", newer]]) });
  const links = new PolicyPackageLinks(only);
  expect((await c.run((tx) => links.verifyKeys(tx))).count).toBe(1);
  expect(await c.hr((tx) => links.readLinkState(tx, c.draftId()))).toEqual(before);
  expect(
    (await c.hr((tx) => new PolicyPackagePublisher(only).readState(tx, c.draftId()))).published,
  ).toMatchObject({ status: "published", review: "confirmed" });
  const sealed = await t.db
    .select()
    .from(policyEvaluationVersions)
    .where(eq(policyEvaluationVersions.tenantId, c.tenantId));
  expect(sealed.every((v) => v.sealed.keyVersion === "new")).toBe(true);
});

test("시행이 끝난 게시 문서는 구분해 보여 주고 중단할 수 있다", async () => {
  const c = await fresh();
  const p = publishablePackage(c.tenantId, 1);
  Object.assign(p.bundle.documents[2], { effectiveTo: TODAY });
  await c.ready(p);
  await c.publish();
  const law = await c.documentId("law");
  const effective = async (today: string) => {
    const { published: shown } = await c.as(
      "hrAll",
      (tx) => c.publisher.readPublication(tx, c.draftId()),
      { today },
    );
    return shown?.documents.find((d) => d.documentId === law)?.effective;
  };
  expect(await effective(TODAY)).toBe(true);
  expect(await effective("2026-10-31")).toBe(false);
  const stop = { draftId: c.draftId(), documentId: law, expectedSeq: 1, requestId: randomUUID() };
  expect(
    await c.as("hrAll", (tx) => c.publisher.stop(tx, stop), { today: "2026-10-31" }),
  ).toMatchObject({ seq: 2 });
});

test("이미 게시 중인 판에 게시 사건만 다시 남길 수 없다", async () => {
  const c = await fresh();
  await c.ready();
  await c.publish();
  const createdBy = c.users.hrAll;
  const state = {
    draftId: c.draftId(),
    revision: 1,
    stateSeq: 1,
    checker: "structure-v1",
    createdBy,
  };
  await expect(
    c.hr(async (tx) => {
      const audit = (action: string, detail: object) =>
        recordAudit(tx, {
          action,
          targetId: c.draftId(),
          detail: { revision: 1, seq: 1, ...detail },
        });
      await audit("helpdesk.package.check", { passed: true });
      await tx.insert(policyChecks).values({ ...state, caseCount: 1 });
      await audit("helpdesk.package.case.confirm", { index: 0 });
      await tx.insert(policyCaseReviews).values({ ...state, caseIndex: 0 });
      await tx.insert(policyEvents).values({
        draftId: c.draftId(),
        seq: 2,
        kind: "publish",
        revision: 1,
        requestId: randomUUID(),
        createdBy,
      });
    }),
  ).rejects.toMatchObject({
    cause: { message: expect.stringContaining("helpdesk_policy_events_publish_once") },
  });
});

test("다른 버전 검사기의 통과와 확인은 쓰지 않고 현재 검사로 다시 진행할 수 있다", async () => {
  const c = await fresh();
  await c.save();
  await c.link();
  const state = {
    draftId: c.draftId(),
    revision: 1,
    stateSeq: 0,
    checker: "structure-v0",
    createdBy: c.users.hrAll,
  };
  await c.hr(async (tx) => {
    await recordAudit(tx, {
      action: "helpdesk.package.check",
      targetId: c.draftId(),
      detail: { revision: 1, seq: 0, passed: true },
    });
    await tx.insert(policyChecks).values({ ...state, caseCount: 2 });
    for (const caseIndex of [0, 1]) {
      await recordAudit(tx, {
        action: "helpdesk.package.case.confirm",
        targetId: c.draftId(),
        detail: { revision: 1, seq: 0, index: caseIndex },
      });
      await tx.insert(policyCaseReviews).values({ ...state, caseIndex });
    }
  });
  expect((await c.state()).candidate).toMatchObject({
    checked: false,
    cases: [{ confirmed: false }, { confirmed: false }],
  });
  await expect(c.publish()).rejects.toMatchObject({ code: "STATE" });
  await c.check();
  await c.confirm("education-case", "break-case");
  expect((await c.publish()).result.seq).toBe(1);
});
