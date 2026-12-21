import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { helpdeskKeys, helpdeskModelConfig } from "@/config/env";
import type { Db } from "@/db/client";
import { disableUser, login, withContext } from "@/modules/auth";
import { HelpdeskAnswerEngine, HelpdeskCredits, Regulations } from "@/modules/helpdesk";
import { helpdeskCreditBudget } from "@/modules/helpdesk/credit-schema";
import { changeEndDate, listPeriods, startSubscription } from "@/modules/subscription";
import { PASSWORD, setupAuthCompany, TODAY } from "@/test/auth-fixture";

// 새 무료안내의 실제 PostgreSQL 트랜잭션/원장 경로. 잠금경합 전체를 증명하는 시험은 아니다.
export async function helpdeskEvidencePostgresCases(db: Db) {
  const c = await setupAuthCompany(db);
  const now = () => new Date("2026-10-30T03:00:00Z");
  const hmac = randomBytes(32);
  const credits = new HelpdeskCredits(() => hmac);
  const keys = helpdeskKeys({
    HELPDESK_ACTIVE_KEY_VERSION: "evidence_pg",
    HELPDESK_ENCRYPTION_KEYS: JSON.stringify({ evidence_pg: randomBytes(32).toString("base64") }),
  });
  await withContext(
    db,
    c.tenantId,
    { kind: "system" },
    async (tx) => {
      await startSubscription(tx, {
        module: "hr_ops",
        startDate: TODAY,
        basis: "합성 무료안내 PG",
      });
      const [budget] = await tx.select().from(helpdeskCreditBudget);
      await credits.setTestBudget(tx, { dailyLimit: 100000, expectedRevision: budget.revision });
    },
    { now: now() },
  );
  const regulations = new Regulations(() => keys);
  const v = await c.as("hrAll", (tx) =>
    regulations.createDraft(tx, {
      expectedRevision: 0,
      title: "합성 휴게 참고",
      effectiveFrom: TODAY,
      clauses: Array.from({ length: 7 }, (_, i) => ({
        name: `휴게 ${i}`,
        body: `휴게 참고용 합성 원문 ${i}`,
      })),
    }),
  );
  await c.as("hrAll", (tx) => regulations.publish(tx, v.id, 1));
  const session = await login(db, { email: c.email("a1"), password: PASSWORD }, { now: now() });
  let calls = 0;
  const options = {
    credits,
    keys: () => keys,
    now,
    config: () => helpdeskModelConfig({ NODE_ENV: "test" }),
    model: {
      kind: "mock" as const,
      generate: async () => {
        calls++;
        throw new Error("원문안내 중 모델호출 금지");
      },
    },
  };
  const engine = new HelpdeskAnswerEngine(db, options);
  const input = { requestId: randomUUID(), question: "휴게시간" };
  const result = await engine.ask(session.token, input);
  assert.equal(result.kind, "evidence");
  if (result.kind !== "evidence") throw new Error("원문안내 없음");
  assert.equal(result.credits, 0);
  assert.equal(result.sources.length, 5);
  assert.equal(calls, 0);
  assert.ok(result.sources.every((s) => s.title === "합성 휴게 참고"));
  assert.equal((await c.as("admin", (tx) => credits.balance(tx))).used, 0);
  assert.equal((await c.as("admin", (tx) => credits.balance(tx))).reserved, 0);
  assert.deepEqual(await engine.ask(session.token, input), {
    kind: "status",
    mock: true,
    state: "released",
    credits: 0,
    responseRecoverable: false,
  });
  await assert.rejects(
    engine.ask(session.token, { ...input, question: "다른 질문" }),
    (e: unknown) => (e as { code: string }).code === "CONFLICT",
  );

  let entered!: () => void;
  let release!: () => void;
  let held = false;
  const ready = new Promise<void>((r) => {
    entered = r;
  });
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const concurrent = new Proxy(db, {
    get(target, property) {
      if (property === "transaction")
        return async (...args: Parameters<typeof db.transaction>) => {
          const r = await target.transaction(...args);
          const shape = r as { kind?: string; mock?: boolean } | undefined;
          if (!held && shape?.kind === "evidence" && shape.mock === undefined) {
            held = true;
            entered();
            await gate;
          }
          return r;
        };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const duplicateEngine = new HelpdeskAnswerEngine(concurrent, options);
  const same = { requestId: randomUUID(), question: "휴게시간" };
  const pending = duplicateEngine.ask(session.token, same);
  try {
    await Promise.race([
      ready,
      pending.then(() => {
        throw new Error("준비 경계 전에 종료");
      }),
    ]);
    const duplicate = await duplicateEngine.ask(session.token, same);
    assert.equal(duplicate.kind, "status");
    assert.ok(!("sources" in duplicate));
  } finally {
    release();
  }
  assert.equal((await pending).kind, "evidence");
  assert.equal(calls, 0);
  assert.equal((await c.as("admin", (tx) => credits.balance(tx))).reserved, 0);

  let stopped = false;
  const wrapped = new Proxy(db, {
    get(target, property) {
      if (property === "transaction")
        return async (...args: Parameters<typeof db.transaction>) => {
          const r = await target.transaction(...args);
          const shape = r as { kind?: string; mock?: boolean } | undefined;
          if (!stopped && shape?.kind === "evidence" && shape.mock === undefined) {
            stopped = true;
            await c.as("hrAll", (tx) => regulations.stop(tx, v.id, 2));
          }
          return r;
        };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const blocked = await new HelpdeskAnswerEngine(wrapped, options).ask(session.token, {
    requestId: randomUUID(),
    question: "휴게시간",
  });
  assert.equal(stopped, true);
  assert.equal(blocked.kind, "withheld");
  assert.ok(!("sources" in blocked));
  assert.equal(calls, 0);
  assert.equal((await c.as("admin", (tx) => credits.balance(tx))).reserved, 0);

  const next = await c.as("hrAll", (tx) =>
    regulations.createDraft(tx, {
      expectedRevision: 0,
      title: "회수 경계 합성",
      effectiveFrom: TODAY,
      clauses: [
        { name: "휴게 안내", body: "휴게 합성 원문 1" },
        { name: "휴게 참고", body: "휴게 합성 원문 2" },
      ],
    }),
  );
  await c.as("hrAll", (tx) => regulations.publish(tx, next.id, 1));
  for (const mode of ["account", "subscription"] as const) {
    let clock = new Date("2026-10-30T14:59:00Z");
    const local = mode === "account" ? "lead1" : "m2";
    const who = await login(db, { email: c.email(local), password: PASSWORD }, { now: clock });
    let revoked = false;
    const boundary = new Proxy(db, {
      get(target, property) {
        if (property === "transaction")
          return async (...args: Parameters<typeof db.transaction>) => {
            const r = await target.transaction(...args);
            const shape = r as { kind?: string; mock?: boolean } | undefined;
            if (!revoked && shape?.kind === "evidence" && shape.mock === undefined) {
              revoked = true;
              if (mode === "account") await c.as("admin", (tx) => disableUser(tx, c.users.lead1));
              else {
                await withContext(
                  db,
                  c.tenantId,
                  { kind: "system" },
                  async (tx) => {
                    const p = (await listPeriods(tx)).find((p) => p.module === "hr_ops");
                    if (!p) throw new Error("합성 구독 없음");
                    await changeEndDate(tx, {
                      subscriptionId: p.id,
                      endDate: TODAY,
                      reason: "원문안내 중 합성 구독종료",
                    });
                  },
                  { now: clock },
                );
                clock = new Date("2026-10-30T15:01:00Z");
              }
            }
            return r;
          };
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const result = await new HelpdeskAnswerEngine(boundary, { ...options, now: () => clock }).ask(
      who.token,
      { requestId: randomUUID(), question: "휴게시간" },
    );
    assert.equal(revoked, true);
    assert.equal(result.kind, "withheld");
    assert.ok(!("sources" in result));
    assert.equal(calls, 0);
    assert.equal((await c.as("admin", (tx) => credits.balance(tx))).reserved, 0);
    assert.equal((await c.as("admin", (tx) => credits.balance(tx))).used, 0);
  }
  console.log(
    "관련원문 PostgreSQL 5종 통과: 5개/무료/미호출/예약해제/멱등·동일ID동시·게시중단·계정회수·구독종료 재검증",
  );
}
