import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { recordAudit, removeRole } from "@/modules/auth";
import { PolicyPackageViews } from "@/modules/helpdesk/package-view";
import { policyCaseReviews, policyChecks, policyEvents } from "@/modules/helpdesk/publish-schema";
import { retrieveEvidence } from "@/modules/helpdesk/retrieval";
import { helpdeskVersions } from "@/modules/helpdesk/schema";
import { publishablePackage, setupPolicyCompany } from "@/test/policy-publish-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

const because = (reason: RegExp) => (error: unknown) => {
  const e = error as { message?: string; cause?: { message?: string } };
  assert.match(e.cause?.message ?? e.message ?? "", reason);
  return true;
};
function outcome(results: PromiseSettledResult<unknown>[], code: string | null) {
  assert.equal(results[0].status, "fulfilled");
  if (code === null) assert.equal(results[1].status, "fulfilled");
  else {
    assert.equal(results[1].status, "rejected");
    if (results[1].status === "rejected") assert.equal(results[1].reason.code, code);
  }
}

export async function helpdeskPublishPostgresCases(db: Db, race: Race) {
  const old = randomBytes(32),
    hmac = randomBytes(32);
  const keys = () => ({ active: "old", keys: new Map([["old", old]]) });
  const fresh = () => setupPolicyCompany(db, keys, () => hmac);
  type Company = Awaited<ReturnType<typeof fresh>>;
  const published = async (c: Company) =>
    (
      await db
        .select({ id: helpdeskVersions.id })
        .from(helpdeskVersions)
        .where(
          and(eq(helpdeskVersions.tenantId, c.tenantId), eq(helpdeskVersions.status, "published")),
        )
    ).length;
  const search = async (c: Company, question: string) =>
    (await c.as("a1", (tx) => retrieveEvidence(tx, question, keys))).sources.map((s) => s.body);
  const hold = (c: Company, run: (tx: Tx) => Promise<unknown>) =>
    ((ready, gate) =>
      c.hr(async (tx) => {
        await run(tx);
        ready();
        await gate;
      })) as Parameters<Race>[0];
  const contend = (c: Company, run: (tx: Tx) => Promise<unknown>) =>
    ((mark) =>
      c.hr(async (tx) => {
        await mark(tx);
        return run(tx);
      })) as Parameters<Race>[1];

  const c = await fresh(),
    other = await fresh();
  await c.ready();
  await c.publish();
  assert.match((await search(c, "교육비"))[0], /100만원/);
  assert.deepEqual(await search(other, "교육비"), []);
  for (const table of [policyChecks, policyCaseReviews, policyEvents]) {
    for (const role of ["a1", "hrSales", "admin", "exec"] as const)
      assert.deepEqual(await c.as(role, (tx) => tx.select().from(table)), []);
    assert.deepEqual(await other.hr((tx) => tx.select().from(table)), []);
    assert.ok((await c.hr((tx) => tx.select().from(table))).length > 0);
  }
  await assert.rejects(
    other.hr((tx) => c.publisher.readState(tx, c.draftId())),
    {
      code: "NOT_FOUND",
    },
  );
  await c.ready();
  await c.publish();
  assert.match((await search(c, "교육비"))[0], /200만원/);
  assert.equal(await published(c), 2);
  await c.stop("education");
  assert.deepEqual(await search(c, "교육비"), []);
  assert.equal((await c.state()).published?.review, "review_required");
  console.log("규정게시 PG1 검사·확인·게시/교체/문서중단·직원검색·3표RLS/타회사 통과");

  // 관리 목록의 직접 작성한 SQL을 실제 권한에서 확인한다.
  const views = new PolicyPackageViews(keys);
  const list = (tx: Tx) => views.list(tx, { page: 1, filter: "all" });
  const { items } = await c.hr(list);
  assert.deepEqual(
    items.map((i) => [i.revision, i.published?.status, i.published?.review, i.draft]),
    [[2, "partially_stopped", "review_required", false]],
  );
  assert.deepEqual((await other.hr(list)).items, []);
  for (const role of ["a1", "hrSales", "admin", "exec"] as const)
    await assert.rejects(c.as(role, list), { code: "NOT_FOUND" });
  const shown = await c.hr((tx) => views.state(tx, c.draftId()));
  assert.deepEqual(
    shown.published?.documents.map((d) => d.title),
    ["합성 휴게 참고"],
  );
  const law = await c.as("a1", (tx) => retrieveEvidence(tx, "휴게시간", keys));
  assert.equal(law.sources[0].reference?.applicability, "시험 조건에서만 참고");
  console.log("규정게시 PG9 관리목록/상태 SQL·역할/타회사 거부·직원 출처표시 통과");

  const same = await fresh();
  await same.ready();
  const request = { ...(await same.target()), requestId: randomUUID() };
  const publish = (tx: Tx) => same.publisher.publish(tx, request);
  const duplicate = await race(hold(same, publish), contend(same, publish));
  outcome(duplicate, null);
  if (duplicate[1].status === "fulfilled")
    assert.equal((duplicate[1].value as { reused: boolean }).reused, true);
  assert.equal(await published(same), 2);
  console.log("규정게시 PG2 동일게시요청 실제잠금대기·1회적용 통과");

  // 후보 게시와 긴급 중단이 겹치면 먼저 확정된 쪽만 적용된다.
  const stopFirst = await fresh();
  await stopFirst.ready();
  await stopFirst.publish();
  await stopFirst.ready();
  const stopTarget = await stopFirst.target();
  const stopAll = (tx: Tx) =>
    stopFirst.publisher.stop(tx, {
      draftId: stopFirst.draftId(),
      documentId: null,
      expectedSeq: 1,
      requestId: randomUUID(),
    });
  outcome(
    await race(
      hold(stopFirst, stopAll),
      contend(stopFirst, (tx) =>
        stopFirst.publisher.publish(tx, { ...stopTarget, requestId: randomUUID() }),
      ),
    ),
    "CONFLICT",
  );
  assert.equal(await published(stopFirst), 0);
  console.log("규정게시 PG3 중단선행 실제잠금·후행게시거부/중단유지 통과");

  const publishFirst = await fresh();
  await publishFirst.ready();
  await publishFirst.publish();
  await publishFirst.ready();
  const next = { ...(await publishFirst.target()), requestId: randomUUID() };
  outcome(
    await race(
      hold(publishFirst, (tx) => publishFirst.publisher.publish(tx, next)),
      contend(publishFirst, (tx) =>
        publishFirst.publisher.stop(tx, {
          draftId: publishFirst.draftId(),
          documentId: null,
          expectedSeq: 1,
          requestId: randomUUID(),
        }),
      ),
    ),
    "CONFLICT",
  );
  assert.match((await search(publishFirst, "교육비"))[0], /200만원/);
  console.log("규정게시 PG4 교체선행 실제잠금·오래된중단요청거부 통과");

  // 직원 검색은 교체 도중의 빈 상태나 두 판이 함께 보이는 상태를 보지 않는다.
  const reader = await fresh();
  await reader.ready();
  await reader.publish();
  await reader.ready();
  const swap = { ...(await reader.target()), requestId: randomUUID() };
  const seen = await race(
    hold(reader, (tx) => reader.publisher.publish(tx, swap)),
    (mark) =>
      reader.as("a1", async (tx) => {
        await mark(tx);
        return (await retrieveEvidence(tx, "교육비", keys)).sources.map((s) => s.body);
      }),
  );
  outcome(seen, null);
  if (seen[1].status === "fulfilled") {
    const bodies = seen[1].value as string[];
    assert.equal(bodies.length, 1);
    assert.match(bodies[0], /200만원/);
  }
  console.log("규정게시 PG5 교체중 직원검색 실제잠금대기·새판만노출 통과");

  const edited = await fresh();
  await edited.ready();
  const outdated = { ...(await edited.target()), requestId: randomUUID() };
  const revise = JSON.stringify(publishablePackage(edited.tenantId, 2));
  outcome(
    await race(
      hold(edited, (tx) =>
        edited.drafts.saveDraft(tx, {
          displayName: "합성 게시 묶음",
          packageJson: revise,
          requestId: randomUUID(),
          draftId: edited.draftId(),
          expectedRevision: 1,
        }),
      ),
      contend(edited, (tx) => edited.publisher.publish(tx, outdated)),
    ),
    "CONFLICT",
  );
  assert.equal(await published(edited), 0);
  console.log("규정게시 PG8 새판저장선행 실제잠금·이전판게시거부 통과");

  const removed = await fresh();
  await removed.ready();
  const late = { ...(await removed.target()), requestId: randomUUID() };
  outcome(
    await race(
      (ready, gate) =>
        removed.as("admin", async (tx) => {
          await removeRole(tx, removed.users.hrAll, "hr");
          ready();
          await gate;
        }),
      contend(removed, (tx) => removed.publisher.publish(tx, late)),
    ),
    "NOT_FOUND",
  );
  assert.equal(await published(removed), 0);
  console.log("규정게시 PG6 권한회수선행 실제잠금·후행게시거부 통과");

  const raw = await fresh();
  await raw.save();
  await raw.link();
  await raw.check();
  const event = (over: object = {}) => ({
    draftId: raw.draftId(),
    seq: 1,
    kind: "publish" as const,
    revision: 1,
    requestId: randomUUID(),
    createdBy: raw.users.hrAll,
    ...over,
  });
  await assert.rejects(
    raw.hr((tx) => tx.insert(policyEvents).values(event())),
    because(/Policy check and every case review required/),
  );
  await raw.confirm("education-case", "break-case");
  const forged = (run: (tx: Tx) => Promise<unknown>) =>
    raw.hr(async (tx) => {
      await tx.insert(policyEvents).values(event());
      await run(tx);
      await tx.execute(sql`set constraints all immediate`);
    });
  await assert.rejects(
    forged(async () => {}),
    because(/Policy event audit required/),
  );
  await assert.rejects(
    forged((tx) =>
      recordAudit(tx, {
        action: "helpdesk.package.publish",
        targetId: raw.draftId(),
        detail: { revision: 1, seq: 1 },
      }),
    ),
    because(/Policy event and regulation state must match/),
  );
  await assert.rejects(
    forged((tx) => tx.insert(policyEvents).values(event({ seq: 2, kind: "stop_all" }))),
    because(/One policy event per transaction/),
  );
  assert.equal(await published(raw), 0);
  await raw.publish();
  assert.equal(await published(raw), 2);
  console.log(
    "규정게시 PG7 직접SQL 확인누락/감사누락/상태불일치/사건겹침 각각정확원인거부 통과(신규9종/실제잠금경합6종)",
  );
}
