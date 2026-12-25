import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { helpdeskModelConfig, type RecordKeys } from "@/config/env";
import type { Db } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { login } from "@/modules/auth";
import { HelpdeskCredits, Regulations } from "@/modules/helpdesk";
import { helpdeskCreditBudget, helpdeskCreditRequests } from "@/modules/helpdesk/credit-schema";
import { MockHelpdeskModel } from "@/modules/helpdesk/model";
import { creditUsages } from "@/modules/subscription/schema";
import { PASSWORD, setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { SingleQuestionEngine } from "@/test/single-question";
import { subscribeForTest } from "@/test/subscription-fixture";

// 실제 엔진 트랜잭션의 관찰용 이름만 지정한다. 실행/잠금/결과는 원본 그대로다.
function labeledDb(db: Db, label: string): Db {
  return new Proxy(db, {
    get(target, property) {
      if (property === "transaction")
        return (fn: Parameters<Db["transaction"]>[0]) =>
          target.transaction(async (tx) => {
            await tx.execute(sql`select set_config('application_name',${label},true)`);
            return fn(tx);
          });
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export async function helpdeskRaceBoundaryPostgresCases(db: Db) {
  const c = await setupAuthCompany(db);
  await subscribeForTest(db, c.tenantId, ["hr_ops"]);
  const now = () => new Date("2026-10-30T03:00:00Z");
  const keys: RecordKeys = { active: "race", keys: new Map([["race", randomBytes(32)]]) };
  const randomKey = randomBytes(32);
  const credits = new HelpdeskCredits(() => randomKey);
  await c.run(async (tx) => {
    const [budget] = await tx.select().from(helpdeskCreditBudget);
    await credits.setTestBudget(tx, { dailyLimit: 100000, expectedRevision: budget.revision });
  });
  const regulations = new Regulations(() => keys);
  const version = await c.as("hrAll", (tx) =>
    regulations.createDraft(tx, {
      expectedRevision: 0,
      title: "합성 예약 전 경쟁",
      effectiveFrom: TODAY,
      clauses: [{ name: "식대", body: "식대는 월 10만원을 지원합니다." }],
    }),
  );
  await c.as("hrAll", (tx) => regulations.publish(tx, version.id, 1));
  const session = await login(db, { email: c.email("a1"), password: PASSWORD }, { now: now() });

  for (const [index, different] of [false, true].entries()) {
    const id = randomUUID();
    const labels = [`r1-a-${id}`, `r1-b-${id}`];
    let calls = 0;
    let unlock!: () => void;
    let held!: (pid: number) => void;
    const ready = new Promise<number>((resolve) => {
      held = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const holder = c.run(async (tx) => {
      await lockTimeline(tx);
      const pid = await tx.execute(sql`select pg_backend_pid() as pid`);
      held(Number(pid.rows[0].pid));
      await gate;
    });
    let jobs: ReturnType<SingleQuestionEngine["ask"]>[] = [];
    let settled:
      | Promise<PromiseSettledResult<Awaited<ReturnType<SingleQuestionEngine["ask"]>>>[]>
      | undefined;
    const questions = ["식대 기준", different ? "식대 규정" : "식대 기준"];
    try {
      const holderPid = await Promise.race([
        ready,
        holder.then(() => {
          throw new Error("잠금 준비 전 종료");
        }),
      ]);
      const engines = labels.map(
        (label) =>
          new SingleQuestionEngine(labeledDb(db, label), {
            credits,
            keys: () => keys,
            now,
            config: () => helpdeskModelConfig({ NODE_ENV: "test" }),
            model: {
              kind: "mock",
              generate: async (request, signal) => {
                calls++;
                return new MockHelpdeskModel().generate(request, signal);
              },
            },
          }),
      );
      jobs = engines.map((engine, i) =>
        engine.ask(session.token, { requestId: id, question: questions[i] }),
      );
      settled = Promise.allSettled(jobs);
      const deadline = Date.now() + 10000;
      let blocked = false;
      while (Date.now() < deadline) {
        const waiting = await db.execute(
          sql`select application_name,pg_blocking_pids(pid) as blockers from pg_stat_activity where application_name in (${labels[0]},${labels[1]}) and wait_event='advisory'`,
        );
        if (
          waiting.rows.length === 2 &&
          waiting.rows.every((row) => (row.blockers as number[]).includes(holderPid))
        ) {
          blocked = true;
          break;
        }
        await db.execute(sql`select pg_sleep(0.01)`);
      }
      assert.ok(blocked, "두 ask 모두 예약 전 실제 timeline 잠금 대기를 확인해야 합니다.");
      assert.equal(
        (await db.select().from(helpdeskCreditRequests).where(eq(helpdeskCreditRequests.id, id)))
          .length,
        0,
      );
      assert.equal(calls, 0);
    } finally {
      unlock();
      await holder;
      if (settled) await settled;
    }
    assert.ok(settled);
    const results = await settled;
    const answers = results.filter((r) => r.status === "fulfilled" && r.value.kind === "answer");
    assert.equal(answers.length, 1);
    assert.equal(calls, 1);
    if (different) {
      const refused = results.filter((r) => r.status === "rejected");
      assert.equal(refused.length, 1);
      if (refused[0].status === "rejected") assert.equal(refused[0].reason.code, "CONFLICT");
    } else {
      assert.equal(
        results.filter((r) => r.status === "fulfilled" && r.value.kind === "status").length,
        1,
      );
    }
    const [request] = await db
      .select()
      .from(helpdeskCreditRequests)
      .where(eq(helpdeskCreditRequests.id, id));
    assert.equal(request.state, "used");
    assert.ok(request.usageId);
    const usages = await db.select().from(creditUsages).where(eq(creditUsages.id, request.usageId));
    assert.equal(usages.length, 1);
    assert.equal(usages[0].credits, 1);
    const balance = await c.as("admin", (tx) => credits.balance(tx));
    assert.equal(balance.used, index + 1);
    assert.equal(balance.reserved, 0);
    // 최종 상태에서도 각 본문의 지문 보호가 유지된다.
    const engine = new SingleQuestionEngine(db, { credits, keys: () => keys, now });
    for (const [i, result] of results.entries()) {
      const retry = () => engine.ask(session.token, { requestId: id, question: questions[i] });
      if (result.status === "rejected")
        await assert.rejects(
          retry(),
          (error: unknown) => (error as { code?: string }).code === "CONFLICT",
        );
      else
        assert.deepEqual(await retry(), {
          kind: "status",
          mock: true,
          state: "used",
          credits: 1,
          responseRecoverable: false,
        });
    }
  }
  console.log("R1 예약 전 두 ask 실제 경쟁2종 통과·정상/상태 DTO 및 지문 보호 확인");

  const rate = await setupAuthCompany(db);
  await subscribeForTest(db, rate.tenantId, ["hr_ops"]);
  const actors = ["a1", "lead1", "lead2", "m2", "hrAll", "hrSales"] as const;
  for (let round = 0; round < 10; round++)
    for (const actor of actors)
      await rate.as(actor, async (tx) => {
        const request = await credits.reserve(tx, {
          requestId: randomUUID(),
          question: "합성 분당 제한",
        });
        await credits.finishWithoutAnswer(tx, request.id, "not_called");
      });
  const before = await db.execute(
    sql`select count(*)::int as n,max(created_at) as newest from helpdesk_credit_requests where tenant_id=${rate.tenantId} and created_at>clock_timestamp()-interval '1 minute'`,
  );
  assert.equal(
    before.rows[0].n,
    60,
    "60건이 모두 실제 최근60초 안에 생성된 유효한 시험 준비여야 합니다.",
  );
  const balance = await rate.as("admin", (tx) => credits.balance(tx));
  assert.equal(balance.used, 0);
  assert.equal(balance.reserved, 0);
  assert.equal(balance.available, 1000);
  const blockedId = randomUUID();
  await assert.rejects(
    rate.as("admin", (tx) =>
      credits.reserve(tx, { requestId: blockedId, question: "합성61번째 요청" }),
    ),
    (error: unknown) => (error as { code?: string }).code === "LIMIT",
  );
  assert.equal(
    (await db.select().from(helpdeskCreditRequests).where(eq(helpdeskCreditRequests.id, blockedId)))
      .length,
    0,
  );
  console.log("R2 회사 최근60초60건·61번째 거부 확인, 실제60초 창 만료 대기 시작");
  // 제품 시계/트리거를 바꾸지 않고 실제 rolling window 만료를 기다린다.
  const newest =
    before.rows[0].newest instanceof Date
      ? before.rows[0].newest
      : new Date(String(before.rows[0].newest));
  const deadline = Date.now() + 90000;
  for (;;) {
    const remaining = await db.execute(
      sql`select greatest(0,extract(epoch from ${newest.toISOString()}::timestamptz+interval '1 minute'-clock_timestamp()))::float8 as seconds`,
    );
    const seconds = Number(remaining.rows[0].seconds);
    if (seconds <= 0) break;
    assert.ok(Date.now() < deadline, "실제60초 창 만료 대기가 유한해야 합니다.");
    await db.execute(sql`select pg_sleep(${Math.min(5, seconds)})`);
  }
  const resumed = await rate.as("admin", (tx) =>
    credits.reserve(tx, { requestId: blockedId, question: "합성61번째 요청" }),
  );
  assert.equal(resumed.fresh, true);
  await rate.as("admin", (tx) => credits.finishWithoutAnswer(tx, resumed.id, "not_called"));
  const rows = await db
    .select()
    .from(helpdeskCreditRequests)
    .where(
      and(
        eq(helpdeskCreditRequests.tenantId, rate.tenantId),
        eq(helpdeskCreditRequests.state, "released"),
      ),
    );
  assert.equal(rows.length, 61);
  assert.ok(!JSON.stringify(rows).includes("합성61번째 요청"));
  console.log(
    "헬프데스크 R1/R2 PostgreSQL4종 통과(예약전 두ask 동일본문/다른본문 실제대기·회사60/61 경계·실제60초 만료후재허용), 제품시계/트리거변경0",
  );
}
