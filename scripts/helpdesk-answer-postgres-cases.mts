import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { helpdeskKeys, helpdeskModelConfig } from "@/config/env";
import type { Db } from "@/db/client";
import { login, logout, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { HelpdeskCredits, Regulations } from "@/modules/helpdesk";
import { helpdeskCreditBudget, helpdeskCreditRequests } from "@/modules/helpdesk/credit-schema";
import { MockHelpdeskModel } from "@/modules/helpdesk/model";
import { startSubscription } from "@/modules/subscription";
import { PASSWORD, setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { SingleQuestionEngine, type TestModel } from "@/test/single-question";

// 실제 PostgreSQL에서 호출 전후 커밋·중복 선점·인증/근거 회수·불명 예약을 확인한다.
export async function helpdeskAnswerPostgresCases(db: Db) {
  const c = await setupAuthCompany(db);
  const now = () => new Date("2026-10-30T03:00:00Z");
  const hmac = randomBytes(32);
  const credits = new HelpdeskCredits(() => hmac);
  const keys = helpdeskKeys({
    HELPDESK_ACTIVE_KEY_VERSION: "answer_pg",
    HELPDESK_ENCRYPTION_KEYS: JSON.stringify({ answer_pg: randomBytes(32).toString("base64") }),
  });
  const regulations = new Regulations(() => keys);
  await withContext(
    db,
    c.tenantId,
    { kind: "system" },
    async (tx) => {
      await startSubscription(tx, { module: "hr_ops", startDate: TODAY, basis: "합성 답변 PG" });
      const [budget] = await tx.select().from(helpdeskCreditBudget);
      await credits.setTestBudget(tx, { dailyLimit: 100000, expectedRevision: budget.revision });
    },
    { now: now() },
  );
  const version = await c.as("hrAll", (tx) =>
    regulations.createDraft(tx, {
      expectedRevision: 0,
      title: "합성 답변 검증",
      effectiveFrom: TODAY,
      clauses: [{ name: "식대", body: "식대는 월 10만원을 지원합니다." }],
    }),
  );
  await c.as("hrAll", (tx) => regulations.publish(tx, version.id, 1));
  const session = await login(db, { email: c.email("a1"), password: PASSWORD }, { now: now() });
  const options = {
    credits,
    keys: () => keys,
    now,
    config: () => helpdeskModelConfig({ NODE_ENV: "test" }),
  };
  const engine = new SingleQuestionEngine(db, options);
  const first = { requestId: randomUUID(), question: "식대 기준" };
  assert.equal((await engine.ask(session.token, first)).kind, "answer");
  assert.deepEqual(await engine.ask(session.token, first), {
    kind: "status",
    mock: true,
    state: "used",
    credits: 1,
    responseRecoverable: false,
  });
  assert.equal((await c.as("admin", (tx) => credits.balance(tx))).used, 1);
  const logs = await c.run((tx) => tx.select().from(auditLogs));
  const requests = await db
    .select()
    .from(helpdeskCreditRequests)
    .where(eq(helpdeskCreditRequests.tenantId, c.tenantId));
  for (const stored of [logs, requests]) {
    assert.ok(!JSON.stringify(stored).includes(first.question));
    assert.ok(!JSON.stringify(stored).includes("식대는 월 10만원을 지원합니다."));
  }

  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const parallel = new SingleQuestionEngine(db, {
    ...options,
    model: {
      kind: "mock",
      generate: async (request, signal) => {
        calls++;
        enter();
        await gate;
        return new MockHelpdeskModel().generate(request, signal);
      },
    },
  });
  const input = { requestId: randomUUID(), question: "식대 기준" };
  const pending = parallel.ask(session.token, input);
  try {
    await Promise.race([
      entered,
      pending.then(() => {
        throw new Error("호출 준비 전에 종료");
      }),
    ]);
    assert.equal((await parallel.ask(session.token, input)).kind, "status");
    await assert.rejects(
      parallel.ask(session.token, { ...input, question: "다른 본문" }),
      (e: unknown) => (e as { code: string }).code === "CONFLICT",
    );
  } finally {
    release();
  }
  assert.equal((await pending).kind, "answer");
  assert.equal(calls, 1);

  let conflictId = "";
  const changed = new SingleQuestionEngine(db, {
    ...options,
    model: {
      kind: "mock",
      generate: async (request, signal) => {
        const conflict = await c.as("hrAll", (tx) =>
          regulations.createDraft(tx, {
            expectedRevision: 0,
            title: "새 충돌",
            effectiveFrom: TODAY,
            clauses: [{ name: "식대 지급", body: "식대는 월 20만원입니다." }],
          }),
        );
        conflictId = conflict.id;
        await c.as("hrAll", (tx) => regulations.publish(tx, conflict.id, 1));
        return new MockHelpdeskModel().generate(request, signal);
      },
    },
  });
  assert.equal(
    (await changed.ask(session.token, { requestId: randomUUID(), question: "식대 기준" })).kind,
    "withheld",
  );
  await c.as("hrAll", (tx) => regulations.stop(tx, conflictId, 2));

  const stopped: TestModel = {
    kind: "mock",
    generate: async (request, signal) => {
      await c.as("hrAll", (tx) => regulations.stop(tx, version.id, 2));
      return new MockHelpdeskModel().generate(request, signal);
    },
  };
  const blocked = await new SingleQuestionEngine(db, { ...options, model: stopped }).ask(
    session.token,
    { requestId: randomUUID(), question: "식대 기준" },
  );
  assert.equal(blocked.kind, "withheld");
  assert.ok(!("sources" in blocked));
  assert.equal((await c.as("admin", (tx) => credits.balance(tx))).used, 2);

  // 중단된 규정 대신 새 합성 게시본으로 이후 경계를 검사한다.
  const next = await c.as("hrAll", (tx) =>
    regulations.createDraft(tx, {
      expectedRevision: 0,
      title: "후속 합성",
      effectiveFrom: TODAY,
      clauses: [{ name: "식대", body: "식대는 영수증으로 정산합니다." }],
    }),
  );
  await c.as("hrAll", (tx) => regulations.publish(tx, next.id, 1));
  const signedOut: TestModel = {
    kind: "mock",
    generate: async (request, signal) => {
      await logout(db, session.token, { now: now() });
      return new MockHelpdeskModel().generate(request, signal);
    },
  };
  const rejected = await new SingleQuestionEngine(db, { ...options, model: signedOut }).ask(
    session.token,
    { requestId: randomUUID(), question: "식대 기준" },
  );
  assert.equal(rejected.kind, "withheld");
  const balance = await c.as("admin", (tx) => credits.balance(tx));
  assert.equal(balance.used, 2);
  assert.equal(balance.reserved, 0);

  const fresh = await login(db, { email: c.email("a1"), password: PASSWORD }, { now: now() });
  let timeouts = 0;
  const timeout = new SingleQuestionEngine(db, {
    ...options,
    timeoutMs: 5,
    model: {
      kind: "mock",
      generate: async () => {
        timeouts++;
        return new Promise<never>(() => {});
      },
    },
  });
  const unknown = { requestId: randomUUID(), question: "식대 기준" };
  const timedOut = await timeout.ask(fresh.token, unknown);
  assert.ok(
    timedOut.kind === "status" && timedOut.state === "unknown" && timedOut.credits === null,
  );
  const replay = await timeout.ask(fresh.token, unknown);
  assert.ok(replay.kind === "status" && replay.state === "unknown");
  assert.equal(timeouts, 1);
  assert.equal((await c.as("admin", (tx) => credits.balance(tx))).reserved, 1);
  console.log(
    "규정 답변 PostgreSQL 6종 통과: 확정/무보관·동시 중복·새 충돌 게시·규정 중단·로그아웃·시간초과 불명",
  );
}
