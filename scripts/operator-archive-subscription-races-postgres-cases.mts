import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { auditLogs, emailTokens, sessions, userRoles, users } from "@/modules/auth/schema";
import { withTenant } from "@/modules/core-hr";
import { changes, organizations, orgFacts, tenants } from "@/modules/core-hr/schema";
import { deliveries, events } from "@/modules/events/schema";
import { subscriberModules } from "@/modules/events/subscribers";
import { OperatorAuthentication, openTenant } from "@/modules/operator";
import { operatorActionRequests, operatorAudit } from "@/modules/operator/auth/schema";
import { provisionOperator } from "@/modules/operator/commands";
import { startSubscription } from "@/modules/subscription";
import { moduleSubscriptions } from "@/modules/subscription/schema";
import { PASSWORD } from "@/test/auth-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function operatorArchiveSubscriptionRacePostgresCases(db: Db, blockedRace: Race) {
  const keys = operatorKeys({
    OPERATOR_ACTIVE_KEY_VERSION: "pg",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ pg: randomBytes(32).toString("base64") }),
  });
  const network = operatorNetworkConfig({
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  });
  let now = new Date();
  const options = { keys: () => keys, network, now: () => now };
  const auth = new OperatorAuthentication(db, options);
  const email = `${randomUUID()}@archive-operator-pg.test`;
  const created = await provisionOperator(db, email, now);
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": "2001:db8::114",
  });
  const first = await auth.login({ email, password: created.temporaryPassword }, headers);
  const setup = await auth.beginEnrollment(first.token, PASSWORD, headers);
  const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
  const enrolled = await auth.finishEnrollment(setup.token, code(), headers);
  now = new Date(now.getTime() + 30_000);
  const { token } = await auth.reauthenticate(enrolled.token, PASSWORD, code(), headers);
  const reason = "P14 합성 정리 보관 경쟁 점검";
  const basis = "P14 합성 구독 개통";
  const { rows } = await db.execute(
    sql`select (now() at time zone 'Asia/Seoul')::date::text as today`,
  );
  const today = String(rows[0].today);

  for (const archiveFirst of [true, false]) {
    const c = await openTenant(db, {
      name: `P14 PG 합성 ${randomUUID()}`,
      adminEmail: `${randomUUID()}@archive-subscription-pg.test`,
      timezone: "Asia/Seoul",
      confirmDuplicateName: true,
    });
    const key = randomUUID();
    const archive = (connection: Db) =>
      new OperatorAuthentication(connection, options).archiveTenant(token, c.tenantId, key, reason);
    const subscribe = (connection: Db) =>
      withTenant(connection, c.tenantId, (tx) =>
        startSubscription(tx, { module: "hris", startDate: today, basis }),
      );
    const state = async (connection: Db | Tx = db) => ({
      tenant: await connection.select().from(tenants).where(eq(tenants.id, c.tenantId)),
      users: await connection
        .select()
        .from(users)
        .where(eq(users.tenantId, c.tenantId))
        .orderBy(users.id),
      roles: await connection
        .select()
        .from(userRoles)
        .where(eq(userRoles.tenantId, c.tenantId))
        .orderBy(userRoles.id),
      sessions: await connection
        .select()
        .from(sessions)
        .where(eq(sessions.tenantId, c.tenantId))
        .orderBy(sessions.id),
      tokens: await connection
        .select()
        .from(emailTokens)
        .where(eq(emailTokens.tenantId, c.tenantId))
        .orderBy(emailTokens.id),
      subscriptions: await connection
        .select()
        .from(moduleSubscriptions)
        .where(eq(moduleSubscriptions.tenantId, c.tenantId))
        .orderBy(moduleSubscriptions.id),
      audits: await connection
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.tenantId, c.tenantId))
        .orderBy(auditLogs.id),
      operatorAudits: await connection
        .select()
        .from(operatorAudit)
        .where(eq(operatorAudit.targetId, c.tenantId))
        .orderBy(operatorAudit.id),
      requests: await connection
        .select()
        .from(operatorActionRequests)
        .where(eq(operatorActionRequests.tenantId, c.tenantId))
        .orderBy(operatorActionRequests.requestKey),
      organizations: await connection
        .select()
        .from(organizations)
        .where(eq(organizations.tenantId, c.tenantId))
        .orderBy(organizations.id),
      facts: await connection
        .select()
        .from(orgFacts)
        .where(eq(orgFacts.tenantId, c.tenantId))
        .orderBy(orgFacts.id),
      changes: await connection
        .select()
        .from(changes)
        .where(eq(changes.tenantId, c.tenantId))
        .orderBy(changes.id),
      events: await connection
        .select()
        .from(events)
        .where(eq(events.tenantId, c.tenantId))
        .orderBy(events.id),
      deliveries: await connection
        .select()
        .from(deliveries)
        .where(eq(deliveries.tenantId, c.tenantId))
        .orderBy(deliveries.id),
    });
    const before = await state();
    assert.equal(before.tenant[0].archivedAt, null);
    assert.equal(before.users[0].disabledAt, null);
    assert.equal(before.audits.length, 5);
    assert.equal(before.subscriptions.length, 0);
    assert.equal(before.operatorAudits.length, 0);
    assert.equal(before.requests.length, 0);
    let expected: Awaited<ReturnType<typeof state>> | undefined;
    const outcome = await blockedRace(
      (ready, gate) => {
        const held = {
          transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
            db.transaction(async (tx) => {
              const result = await fn(tx);
              // 업무는 실제 권한으로 끝났다. 커밋 직전 스냅샷 읽기에만 시험 권한을 복원한다.
              await tx.execute(sql`reset role`);
              expected = await state(tx);
              ready();
              await gate;
              return result;
            }),
        } as Db;
        return archiveFirst ? archive(held) : subscribe(held);
      },
      (mark) => {
        const observed = {
          transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
            db.transaction(async (tx) => {
              await mark(tx);
              return fn(tx);
            }),
        } as Db;
        return archiveFirst ? subscribe(observed) : archive(observed);
      },
    );
    assert.equal(outcome.length, 2);
    assert.equal(outcome[0].status, "fulfilled");
    assert.equal(outcome[1].status, "rejected");
    assert.ok(expected);
    assert.deepEqual(await state(), expected);
    assert.deepEqual(
      expected.audits.filter((row) => before.audits.some((old) => old.id === row.id)),
      before.audits,
    );
    for (const field of [
      "roles",
      "sessions",
      "tokens",
      "organizations",
      "facts",
      "changes",
    ] as const)
      assert.deepEqual(expected[field], before[field]);
    if (archiveFirst) {
      assert.ok(expected.tenant[0].archivedAt instanceof Date);
      assert.ok(expected.users[0].disabledAt instanceof Date);
      assert.deepEqual(expected.tenant, [
        { ...before.tenant[0], archivedAt: expected.tenant[0].archivedAt },
      ]);
      assert.deepEqual(expected.users, [
        { ...before.users[0], disabledAt: expected.users[0].disabledAt },
      ]);
      assert.deepEqual(expected.subscriptions, before.subscriptions);
      assert.deepEqual(expected.events, before.events);
      assert.deepEqual(expected.deliveries, before.deliveries);
      assert.equal(expected.audits.length, before.audits.length + 1);
      assert.equal(expected.operatorAudits.length, 1);
      assert.equal(expected.requests.length, 1);
      const work = expected.operatorAudits[0];
      assert.partialDeepStrictEqual(work, {
        actorId: created.userId,
        targetId: c.tenantId,
        action: "operator.tenant.archive",
      });
      const audit = expected.audits.find((row) => row.action === "tenant.archive");
      assert.ok(audit);
      assert.equal(audit.targetType, "tenant");
      assert.equal(audit.targetId, c.tenantId);
      assert.deepEqual(audit.detail, {
        operator: true,
        operatorId: created.userId,
        operatorWorkId: work.id,
        reason,
      });
      const result = { status: "archived", workId: work.id };
      assert.deepEqual(outcome[0].status === "fulfilled" && outcome[0].value, result);
      assert.partialDeepStrictEqual(expected.requests[0], {
        actorId: created.userId,
        tenantId: c.tenantId,
        requestKey: key,
        action: work.action,
        result,
      });
      assert.deepEqual(await archive(db), result);
      await assert.rejects(
        subscribe(db),
        (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
      );
      if (outcome[1].status === "rejected")
        assert.equal((outcome[1].reason as { cause?: { code?: string } }).cause?.code, "42501");
    } else {
      assert.deepEqual(expected.tenant, before.tenant);
      assert.deepEqual(expected.users, before.users);
      assert.equal(expected.subscriptions.length, 1);
      const period = expected.subscriptions[0];
      assert.partialDeepStrictEqual(period, {
        tenantId: c.tenantId,
        module: "hris",
        startDate: today,
        endDate: null,
        version: 1,
        basis,
      });
      assert.ok(period.createdAt instanceof Date);
      assert.deepEqual(
        expected.events.filter((row) => before.events.some((old) => old.id === row.id)),
        before.events,
      );
      const addedEvents = expected.events.filter(
        (row) => !before.events.some((old) => old.id === row.id),
      );
      assert.equal(addedEvents.length, 1);
      const event = addedEvents[0];
      assert.partialDeepStrictEqual(event, {
        tenantId: c.tenantId,
        kind: "subscription",
        phase: "effective",
        status: "emitted",
        subjectType: "tenant",
        subjectId: c.tenantId,
        changeId: period.id,
        effectiveDate: today,
        onlyModule: "hris",
        payload: { module: "hris", subscriptionId: period.id },
      });
      assert.ok(event.emittedAt instanceof Date);
      assert.ok(typeof event.emitSeq === "number" && event.emitSeq > 0);
      assert.deepEqual(
        expected.deliveries.filter((row) => before.deliveries.some((old) => old.id === row.id)),
        before.deliveries,
      );
      const addedDeliveries = expected.deliveries.filter(
        (row) => !before.deliveries.some((old) => old.id === row.id),
      );
      assert.deepEqual(
        addedDeliveries.map((row) => row.subscriber).sort(),
        subscriberModules()
          .filter((entry) => entry.module === "hris")
          .map((entry) => entry.name)
          .sort(),
      );
      for (const delivery of addedDeliveries)
        assert.partialDeepStrictEqual(delivery, {
          tenantId: c.tenantId,
          eventId: event.id,
          status: "pending",
          attempts: 0,
          lastError: null,
          doneAt: null,
          nextAttemptAt: new Date(0),
        });
      assert.deepEqual(outcome[0].status === "fulfilled" && outcome[0].value, { id: period.id });
      assert.equal(expected.audits.length, before.audits.length + 1);
      assert.partialDeepStrictEqual(
        expected.audits.find((row) => row.action === "subscription.start"),
        {
          targetType: "subscription",
          targetId: period.id,
          detail: { operator: true, module: "hris", startDate: today, endDate: null, basis },
        },
      );
      assert.deepEqual(expected.operatorAudits, before.operatorAudits);
      assert.deepEqual(expected.requests, before.requests);
      if (outcome[1].status === "rejected")
        assert.match(String(outcome[1].reason), /개통 직후의 초기 흔적만/);
      await assert.rejects(archive(db), /개통 직후의 초기 흔적만/);
    }
    assert.deepEqual(await state(), expected);
    console.log(
      `P14 ${archiveFirst ? "정리 보관" : "구독 개통"} 선행 실제잠금·후행거부·대상보존 통과`,
    );
  }
  console.log("운영사 P14 정리 보관·구독 개통 실제 PostgreSQL2종 통과(기존103+신규2=105종)");
}
