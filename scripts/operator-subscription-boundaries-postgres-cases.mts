import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import sharp from "sharp";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { removeRole } from "@/modules/auth";
import { auditLogs, userRoles } from "@/modules/auth/schema";
import { Certificates } from "@/modules/hris/certificates";
import { OperatorAuthentication } from "@/modules/operator";
import { operatorActionRequests, operatorAudit } from "@/modules/operator/auth/schema";
import { provisionOperator } from "@/modules/operator/commands";
import { startSubscription } from "@/modules/subscription";
import { moduleSubscriptions } from "@/modules/subscription/schema";
import { PASSWORD, setupAuthCompany } from "@/test/auth-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function operatorSubscriptionBoundaryPostgresCases(db: Db, blockedRace: Race) {
  const result = await db.execute(
    sql`select (now() at time zone 'Asia/Seoul')::date::text as today`,
  );
  const today = String(result.rows[0].today);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
  const keys = operatorKeys({
    OPERATOR_ACTIVE_KEY_VERSION: "pg",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ pg: randomBytes(32).toString("base64") }),
  });
  const network = operatorNetworkConfig({
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  });
  let now = new Date(`${today}T00:00:00Z`);
  const options = { keys: () => keys, network, now: () => now };
  const auth = new OperatorAuthentication(db, options);
  const email = `${randomUUID()}@operator-pg.test`;
  const created = await provisionOperator(db, email, now);
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": "2001:db8::916",
  });
  const first = await auth.login({ email, password: created.temporaryPassword }, headers);
  const setup = await auth.beginEnrollment(first.token, PASSWORD, headers);
  const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
  const enrolled = await auth.finishEnrollment(setup.token, code(), headers);
  now = new Date(now.getTime() + 30_000);
  const { token } = await auth.reauthenticate(enrolled.token, PASSWORD, code(), headers);
  const material = randomBytes(32);
  const certs = new Certificates(() => ({
    active: "synthetic",
    keys: new Map([["synthetic", material]]),
  }));
  const stamp = await sharp({ create: { width: 16, height: 16, channels: 4, background: "red" } })
    .png()
    .toBuffer();

  for (const kind of ["download", "revoke"] as const) {
    for (const operatorFirst of [true, false]) {
      const c = await setupAuthCompany(db);
      const period = await c.run((tx) =>
        startSubscription(tx, {
          module: "hris",
          startDate: today,
          basis: "P9 합성 운영사 경쟁",
        }),
      );
      await c.as(
        "hrAll",
        (tx) =>
          certs.configure(
            tx,
            0,
            {
              name: "P9 합성 발급기관",
              representative: "합성 대표",
              address: "",
              enabled: true,
              reason: "합성 설정",
            },
            stamp,
          ),
        { today },
      );
      const input = { kind: "employment", fields: [], purpose: "", recipient: "" };
      const preview = await c.as("hrAll", (tx) => certs.preview(tx, c.people.a1, input), { today });
      const certificateId = await c.as(
        "hrAll",
        (tx) =>
          certs.issue(tx, c.people.a1, input, preview.expected, randomUUID(), {
            confirmed: true,
            reason: "합성 대행",
          }),
        { today },
      );
      const original = await c.as("hrAll", (tx) => certs.download(tx, certificateId), { today });
      const key = randomUUID();
      const changeInput = {
        subscriptionId: period.id,
        endDate: kind === "download" ? today : tomorrow,
        expectedVersion: 1,
        reason: "P9 합성 구독 변경",
      };
      const change = (connection: Db) =>
        new OperatorAuthentication(connection, options).changeTenantSubscriptionEndDate(
          token,
          c.tenantId,
          key,
          changeInput,
        );
      const customer = async (tx: Tx) =>
        kind === "download"
          ? certs.download(tx, certificateId)
          : removeRole(tx, c.users.hrAll, "hr");
      const role = kind === "download" ? "hrAll" : "admin";
      const customerDate = kind === "download" ? tomorrow : today;
      const outcome = await blockedRace(
        (ready, gate) => {
          if (!operatorFirst)
            return c.as(
              role,
              async (tx) => {
                const value = await customer(tx);
                ready();
                await gate;
                return value;
              },
              { today: customerDate },
            );
          const held = {
            transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
              db.transaction(async (tx) => {
                const value = await fn(tx);
                ready();
                await gate;
                return value;
              }),
          } as Db;
          return change(held);
        },
        (mark) => {
          if (operatorFirst)
            return c.as(
              role,
              async (tx) => {
                await mark(tx);
                return customer(tx);
              },
              { today: customerDate },
            );
          const observed = {
            transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
              db.transaction(async (tx) => {
                await mark(tx);
                return fn(tx);
              }),
          } as Db;
          return change(observed);
        },
      );
      assert.equal(outcome.length, 2);
      const operatorResult = outcome[operatorFirst ? 0 : 1];
      const customerResult = outcome[operatorFirst ? 1 : 0];
      assert.equal(operatorResult.status, "fulfilled");
      if (operatorResult.status === "fulfilled")
        assert.deepEqual(operatorResult.value, { ok: true });
      if (kind === "download" && operatorFirst) {
        assert.equal(customerResult.status, "rejected");
        if (customerResult.status === "rejected")
          assert.match(String(customerResult.reason), /구독/);
      } else {
        assert.equal(customerResult.status, "fulfilled");
        if (kind === "download" && customerResult.status === "fulfilled")
          assert.deepEqual(customerResult.value, original);
      }
      const [updated] = await db
        .select()
        .from(moduleSubscriptions)
        .where(eq(moduleSubscriptions.id, period.id));
      assert.equal(updated.endDate, changeInput.endDate);
      assert.equal(updated.version, 2);
      const customerAudit = await db
        .select()
        .from(auditLogs)
        .where(
          and(eq(auditLogs.tenantId, c.tenantId), eq(auditLogs.action, "subscription.end_change")),
        );
      const operations = await db
        .select()
        .from(operatorAudit)
        .where(
          and(
            eq(operatorAudit.targetId, c.tenantId),
            eq(operatorAudit.action, "operator.subscription.end_change"),
          ),
        );
      const requests = await db
        .select()
        .from(operatorActionRequests)
        .where(eq(operatorActionRequests.requestKey, key));
      assert.equal(customerAudit.length, 1);
      assert.equal(operations.length, 1);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].tenantId, c.tenantId);
      assert.deepEqual(requests[0].result, { ok: true });
      assert.equal(customerAudit[0].targetId, period.id);
      assert.partialDeepStrictEqual(customerAudit[0].detail, {
        operatorWorkId: operations[0].id,
        operatorId: operations[0].actorId,
      });
      if (kind === "revoke") {
        const remaining = await db
          .select()
          .from(userRoles)
          .where(and(eq(userRoles.userId, c.users.hrAll), eq(userRoles.role, "hr")));
        assert.equal(remaining.length, 0);
        const removed = await db
          .select()
          .from(auditLogs)
          .where(and(eq(auditLogs.tenantId, c.tenantId), eq(auditLogs.action, "role.remove")));
        assert.equal(removed.length, 1);
        assert.equal(removed[0].targetId, c.users.hrAll);
        assert.equal(removed[0].actorUserId, c.users.admin);
        assert.deepEqual(removed[0].detail, { role: "hr" });
      }
      await assert.rejects(
        c.as("hrAll", (tx) => certs.download(tx, certificateId), {
          today: customerDate,
        }),
        kind === "download" ? /구독/ : { code: "NOT_FOUND" },
      );
      const auditState = async () => ({
        customer: await db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.tenantId, c.tenantId))
          .orderBy(auditLogs.id),
        operator: await db
          .select()
          .from(operatorAudit)
          .where(eq(operatorAudit.targetId, c.tenantId))
          .orderBy(operatorAudit.id),
        requests: await db
          .select()
          .from(operatorActionRequests)
          .where(eq(operatorActionRequests.tenantId, c.tenantId))
          .orderBy(operatorActionRequests.requestKey),
      });
      const beforeReplay = await auditState();
      assert.deepEqual(await change(db), { ok: true });
      assert.deepEqual(await auditState(), beforeReplay);
      const [replayed] = await db
        .select()
        .from(moduleSubscriptions)
        .where(eq(moduleSubscriptions.id, period.id));
      assert.deepEqual(replayed, updated);
      console.log(
        `P9 ${kind === "download" ? "증명서 다운로드" : "HR 권한 회수"}·${operatorFirst ? "운영사 선행" : "고객사 선행"} 실제 잠금 대기 및 결과 통과`,
      );
    }
  }
  console.log("운영사 P9 구독 교차 경쟁 실제 PostgreSQL 4종 통과(기존95+신규4=99종)");
}
