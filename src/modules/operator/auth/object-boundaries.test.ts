import { randomBytes, randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import { auditLogs } from "@/modules/auth/schema";
import { events } from "@/modules/events/schema";
import { recordCreditUsage, startSubscription } from "@/modules/subscription";
import { creditUsages, moduleSubscriptions } from "@/modules/subscription/schema";
import { PASSWORD, setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { operatorActionRequests, operatorAudit } from "./schema";
import { OperatorAuthentication, provisionOperator } from "./service";

let t: Awaited<ReturnType<typeof createTestDb>>;
let auth: OperatorAuthentication;
let token: string;
let today: string;
let tomorrow: string;
type Company = Awaited<ReturnType<typeof company>>;
let companies: [Company, Company];

async function company() {
  const c = await setupAuthCompany(t.db);
  const active = await c.run((tx) =>
    startSubscription(tx, { module: "hris", startDate: today, basis: "P8 합성 구독" }),
  );
  const reserved = await c.run((tx) =>
    startSubscription(tx, {
      module: "attendance",
      startDate: tomorrow,
      basis: "P8 합성 예약",
    }),
  );
  const usage = await c.as(
    "a1",
    (tx) => recordCreditUsage(tx, { module: "hris", feature: "P8 합성 사용", credits: 10 }),
    { today },
  );
  return { ...c, active, reserved, usage };
}

beforeAll(async () => {
  t = await createTestDb();
  const result = await t.db.execute(
    sql`select (now() at time zone 'Asia/Seoul')::date::text as today`,
  );
  today = String(result.rows[0].today);
  tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const keys = operatorKeys({
    OPERATOR_ACTIVE_KEY_VERSION: "test",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ test: randomBytes(32).toString("base64") }),
  });
  const network = operatorNetworkConfig({
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  });
  let now = new Date(`${today}T00:00:00Z`);
  auth = new OperatorAuthentication(t.db, { keys: () => keys, network, now: () => now });
  const email = `${randomUUID()}@operator.test`;
  const created = await provisionOperator(t.db, email, now);
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": "2001:db8::816",
  });
  const first = await auth.login({ email, password: created.temporaryPassword }, headers);
  const setup = await auth.beginEnrollment(first.token, PASSWORD, headers);
  const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
  const enrolled = await auth.finishEnrollment(setup.token, code(), headers);
  now = new Date(now.getTime() + 30_000);
  token = (await auth.reauthenticate(enrolled.token, PASSWORD, code(), headers)).token;
});
beforeEach(async () => {
  // 정상 복구의 예약 삭제·정정이 다른 방향의 타사 객체를 없애지 않도록 분리한다.
  companies = [await company(), await company()];
});
afterAll(async () => {
  await t?.client.close();
});

async function state() {
  const ids = companies.map((c) => c.tenantId);
  return {
    periods: await t.db
      .select()
      .from(moduleSubscriptions)
      .where(inArray(moduleSubscriptions.tenantId, ids))
      .orderBy(moduleSubscriptions.id),
    credits: await t.db
      .select()
      .from(creditUsages)
      .where(inArray(creditUsages.tenantId, ids))
      .orderBy(creditUsages.id),
    events: await t.db
      .select()
      .from(events)
      .where(inArray(events.tenantId, ids))
      .orderBy(events.id),
    customerAudit: await t.db
      .select()
      .from(auditLogs)
      .where(inArray(auditLogs.tenantId, ids))
      .orderBy(auditLogs.id),
    operatorAudit: await t.db
      .select()
      .from(operatorAudit)
      .where(inArray(operatorAudit.targetId, ids))
      .orderBy(operatorAudit.id),
    requests: await t.db
      .select()
      .from(operatorActionRequests)
      .where(inArray(operatorActionRequests.tenantId, ids))
      .orderBy(operatorActionRequests.requestKey),
  };
}

describe("운영사 P8 고객사와 객체 ID 결합", () => {
  for (const direction of [0, 1] as const) {
    for (const kind of ["end", "cancel", "credit"] as const) {
      test(`${direction === 0 ? "A→B" : "B→A"} ${kind}: 타사 객체 거부·양사 불변·같은 키 정상 복구`, async () => {
        const target = companies[direction];
        const foreign = companies[1 - direction];
        const key = randomUUID();
        const idOf = (c: Company) =>
          kind === "end" ? c.active.id : kind === "cancel" ? c.reserved.id : c.usage.id;
        const invoke = (id: string) => {
          if (kind === "end")
            return auth.changeTenantSubscriptionEndDate(token, target.tenantId, key, {
              subscriptionId: id,
              endDate: tomorrow,
              expectedVersion: 1,
              reason: "P8 합성 변경",
            });
          if (kind === "cancel")
            return auth.cancelTenantSubscriptionReservation(token, target.tenantId, key, {
              subscriptionId: id,
              expectedVersion: 1,
              reason: "P8 합성 취소",
            });
          return auth.correctTenantCredit(token, target.tenantId, key, {
            usageId: id,
            credits: 2,
            expectedRemaining: 10,
            reason: "P8 합성 정정",
          });
        };
        const message = kind === "credit" ? "없는 사용 기록입니다." : "없는 구독 기간입니다.";
        const before = await state();
        if (kind === "credit")
          expect(before.credits.find((row) => row.id === idOf(foreign))).toMatchObject({
            tenantId: foreign.tenantId,
            kind: "use",
            credits: 10,
          });
        else
          expect(before.periods.find((row) => row.id === idOf(foreign))).toMatchObject({
            tenantId: foreign.tenantId,
            version: 1,
          });
        await expect(invoke(idOf(foreign))).rejects.toThrow(message);
        expect(await state()).toEqual(before);
        await expect(invoke(randomUUID())).rejects.toThrow(message);
        expect(await state()).toEqual(before);
        const result = await invoke(idOf(target));
        expect(result).toEqual(kind === "credit" ? { id: expect.any(String) } : { ok: true });
        const once = await state();
        expect(once.requests.filter((row) => row.requestKey === key)).toHaveLength(1);
        if (kind === "end")
          expect(once.periods.find((row) => row.id === target.active.id)).toMatchObject({
            tenantId: target.tenantId,
            endDate: tomorrow,
            version: 2,
          });
        else if (kind === "cancel") {
          expect(once.periods.some((row) => row.id === target.reserved.id)).toBe(false);
          const scheduled = before.events.filter((row) => row.changeId === target.reserved.id);
          expect(scheduled).toHaveLength(1);
          expect(scheduled[0].status).toBe("scheduled");
          expect(once.events.find((row) => row.id === scheduled[0].id)).toEqual({
            ...scheduled[0],
            status: "void",
          });
        } else {
          expect(once.credits.find((row) => row.id === target.usage.id)).toEqual(
            before.credits.find((row) => row.id === target.usage.id),
          );
          expect(once.credits.filter((row) => row.correctsId === target.usage.id)).toEqual([
            expect.objectContaining({
              tenantId: target.tenantId,
              kind: "correction",
              credits: -2,
              correctsId: target.usage.id,
            }),
          ]);
        }
        const action =
          kind === "credit"
            ? "credit.correct"
            : kind === "end"
              ? "subscription.end_change"
              : "subscription.cancel";
        const addedCustomerAudit = once.customerAudit.filter(
          (row) =>
            row.tenantId === target.tenantId &&
            row.action === action &&
            !before.customerAudit.some((old) => old.id === row.id),
        );
        const addedOperatorAudit = once.operatorAudit.filter(
          (row) =>
            row.targetId === target.tenantId &&
            row.action === `operator.${action}` &&
            !before.operatorAudit.some((old) => old.id === row.id),
        );
        expect(addedCustomerAudit).toHaveLength(1);
        expect(addedOperatorAudit).toHaveLength(1);
        expect(addedCustomerAudit[0]).toMatchObject({
          targetId: idOf(target),
          detail: {
            operatorWorkId: addedOperatorAudit[0].id,
            operatorId: addedOperatorAudit[0].actorId,
          },
        });
        for (const table of [
          "periods",
          "credits",
          "events",
          "customerAudit",
          "requests",
        ] as const) {
          expect(once[table].filter((row) => row.tenantId === foreign.tenantId)).toEqual(
            before[table].filter((row) => row.tenantId === foreign.tenantId),
          );
        }
        expect(once.operatorAudit.filter((row) => row.targetId === foreign.tenantId)).toEqual(
          before.operatorAudit.filter((row) => row.targetId === foreign.tenantId),
        );
        await expect(invoke(idOf(target))).resolves.toEqual(result);
        expect(await state()).toEqual(once);
      });
    }
  }
});
