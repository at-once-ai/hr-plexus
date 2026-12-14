import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import { auditLogs } from "@/modules/auth/schema";
import {
  creditMonthlyTotals,
  isSubscribed,
  NOT_SUBSCRIBED,
  recordCreditUsage,
} from "@/modules/subscription";
import { creditUsages, moduleSubscriptions } from "@/modules/subscription/schema";
import { PASSWORD, setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { operatorActionRequests, operatorAudit } from "./schema";
import { OperatorAuthentication, provisionOperator } from "./service";

let t: Awaited<ReturnType<typeof createTestDb>>;
const today = "2026-12-13";
const keys = operatorKeys({
  OPERATOR_ACTIVE_KEY_VERSION: "test",
  OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ test: randomBytes(32).toString("base64") }),
});
const network = operatorNetworkConfig({
  OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
  OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
});

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});

async function fixture(ended: boolean) {
  const c = await setupAuthCompany(t.db);
  await t.db.insert(moduleSubscriptions).values({
    tenantId: c.tenantId,
    module: "hris",
    startDate: "2026-11-01",
    endDate: ended ? "2026-12-10" : null,
    basis: "P15 합성 구독",
  });
  // 고정된 시험 문맥의 당시 구독을 거쳐 두 달의 원기록을 실제 서비스로 만든다.
  const usages: { id: string; month: string; credits: number }[] = [];
  for (const [month, credits] of [
    ["2026-11", 12],
    ["2026-12", 9],
  ] as const) {
    const used = await c.as(
      "a1",
      (tx) => recordCreditUsage(tx, { module: "hris", feature: "합성 비공개 기능", credits }),
      { today: `${month}-02` },
    );
    usages.push({ id: used.id, month, credits });
  }
  let now = new Date(`${today}T00:00:00Z`);
  const email = `${randomUUID()}@operator.test`;
  const created = await provisionOperator(t.db, email, now);
  const parts = randomBytes(8).toString("hex").match(/.{4}/g)?.join(":");
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": `2001:db8:${parts}::1`,
  });
  const auth = new OperatorAuthentication(t.db, { keys: () => keys, network, now: () => now });
  const code = (secret: string) =>
    new TOTP({ secret, digits: 6, period: 30 }).generate({ timestamp: now.getTime() });
  const first = await auth.login({ email, password: created.temporaryPassword }, headers);
  const setup = await auth.beginEnrollment(first.token, PASSWORD, headers);
  const enrolled = await auth.finishEnrollment(setup.token, code(setup.secret), headers);
  now = new Date(now.getTime() + 30_000);
  const reauth = await auth.reauthenticate(enrolled.token, PASSWORD, code(setup.secret), headers);
  const list = (month: string) => auth.listTenantCredits(reauth.token, c.tenantId, month);
  const correct = (
    key: string,
    input: { usageId: string; credits: number; expectedRemaining: number; reason: string },
  ) => auth.correctTenantCredit(reauth.token, c.tenantId, key, input);
  async function state() {
    return {
      entries: await t.db
        .select()
        .from(creditUsages)
        .where(eq(creditUsages.tenantId, c.tenantId))
        .orderBy(creditUsages.id),
      customerAudit: await t.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.tenantId, c.tenantId))
        .orderBy(auditLogs.id),
      operatorAudit: await t.db
        .select()
        .from(operatorAudit)
        .where(eq(operatorAudit.targetId, c.tenantId))
        .orderBy(operatorAudit.id),
      requests: await t.db
        .select()
        .from(operatorActionRequests)
        .where(eq(operatorActionRequests.tenantId, c.tenantId))
        .orderBy(operatorActionRequests.requestKey),
      periods: await t.db
        .select()
        .from(moduleSubscriptions)
        .where(eq(moduleSubscriptions.tenantId, c.tenantId)),
    };
  }
  return { ...c, usages, list, correct, state };
}

describe("운영사 P15 과거 달·구독 종료 크레딧 바로잡기", () => {
  for (const ended of [false, true]) {
    for (const month of ["2026-11", "2026-12"]) {
      test(`${ended ? "구독 종료" : "구독 중"}·${month}: 원래 달 반영·다른 달 보존·멱등·잔여 한도를 지킨다`, async () => {
        const c = await fixture(ended);
        expect(await c.as("a1", (tx) => isSubscribed(tx, "hris"), { today })).toBe(!ended);
        if (ended) {
          const before = await c.state();
          await expect(
            c.as(
              "a1",
              (tx) =>
                recordCreditUsage(tx, {
                  module: "hris",
                  feature: "종료 뒤 새 사용 거부",
                  credits: 1,
                }),
              { today },
            ),
          ).rejects.toThrow(NOT_SUBSCRIBED);
          expect(await c.state()).toEqual(before);
        }
        const target = c.usages.find((entry) => entry.month === month);
        const untouched = c.usages.find((entry) => entry.month !== month);
        expect(target).toBeDefined();
        expect(untouched).toBeDefined();
        if (!target || !untouched) throw new Error("합성 월별 원기록을 확인하세요.");
        const before = await c.state();
        const otherMonth = await c.list(untouched.month);
        const key = randomUUID();
        const input = {
          usageId: target.id,
          credits: 5,
          expectedRemaining: target.credits,
          reason: "합성 과거 기록 바로잡기",
        };
        const corrected = await c.correct(key, input);
        expect(corrected).toEqual({ id: expect.any(String) });
        const [correction] = await t.db
          .select()
          .from(creditUsages)
          .where(eq(creditUsages.id, corrected.id));
        expect(correction).toMatchObject({
          kind: "correction",
          credits: -5,
          correctsId: target.id,
          billingMonth: `${month}-01`,
          module: "hris",
          userId: null,
        });
        const listed = await c.list(month);
        expect(listed.total).toBe(2);
        expect(listed.items.find((entry) => entry.id === target.id)?.remaining).toBe(
          target.credits - 5,
        );
        expect(listed.months).toContainEqual({
          month,
          module: "hris",
          used: target.credits,
          corrected: -5,
          total: target.credits - 5,
        });
        expect(Object.keys(listed).sort()).toEqual(
          ["months", "month", "items", "page", "pageSize", "total"].sort(),
        );
        for (const item of listed.items)
          expect(Object.keys(item).sort()).toEqual(
            [
              "id",
              "kind",
              "module",
              "feature",
              "credits",
              "remaining",
              "month",
              "occurredAt",
              "correctsId",
            ].sort(),
          );
        for (const item of listed.months)
          expect(Object.keys(item).sort()).toEqual(
            ["month", "module", "used", "corrected", "total"].sort(),
          );
        const serialized = JSON.stringify(listed);
        expect(serialized).not.toMatch(/userId|email|reason|비공개/i);
        for (const privateValue of [
          ...Object.values(c.users),
          c.email("a1"),
          input.reason,
          "합성 비공개 기능",
        ])
          expect(serialized).not.toContain(privateValue);
        expect(listed.items.every((entry) => entry.feature === "기타 기능")).toBe(true);
        expect(await c.list(untouched.month)).toMatchObject({
          items: otherMonth.items,
          total: otherMonth.total,
        });
        const once = await c.state();
        expect(once.periods).toEqual(before.periods);
        expect(once.entries.filter((entry) => entry.kind === "use")).toEqual(before.entries);
        await expect(c.correct(key, input)).resolves.toEqual(corrected);
        expect(await c.state()).toEqual(once);
        await expect(c.correct(randomUUID(), { ...input, credits: 1 })).rejects.toThrow(
          "다른 요청에서 바로잡혔습니다",
        );
        const remaining = target.credits - 5;
        await expect(
          c.correct(randomUUID(), {
            ...input,
            credits: remaining + 1,
            expectedRemaining: remaining,
          }),
        ).rejects.toThrow("표시된 잔여 크레딧");
        expect(await c.state()).toEqual(once);
        await c.correct(randomUUID(), {
          ...input,
          credits: remaining,
          expectedRemaining: remaining,
        });
        const finished = await c.list(month);
        expect(finished.items.find((entry) => entry.id === target.id)?.remaining).toBe(0);
        expect(finished.months).toContainEqual({
          month,
          module: "hris",
          used: target.credits,
          corrected: -target.credits,
          total: 0,
        });
        const totals = await c.as("admin", (tx) => creditMonthlyTotals(tx), { today });
        expect(totals).toHaveLength(2);
        expect(totals).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              month,
              module: "hris",
              used: target.credits,
              corrected: -target.credits,
              total: 0,
              count: 1,
            }),
            expect.objectContaining({
              month: untouched.month,
              module: "hris",
              used: untouched.credits,
              corrected: 0,
              total: untouched.credits,
              count: 1,
            }),
          ]),
        );
        const final = await c.state();
        expect(final.entries.filter((entry) => entry.kind === "use")).toEqual(before.entries);
        expect(final.entries.filter((entry) => entry.kind === "correction")).toHaveLength(2);
        expect(final.requests).toHaveLength(2);
        expect(
          final.operatorAudit.filter((entry) => entry.action === "operator.credit.correct"),
        ).toHaveLength(2);
        expect(
          final.customerAudit.filter((entry) => entry.action === "credit.correct"),
        ).toHaveLength(2);
        expect(final.periods).toEqual(before.periods);
      });
    }
  }
});
