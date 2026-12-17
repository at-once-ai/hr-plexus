import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { login } from "@/modules/auth";
import { OperatorAuthentication, openTenant } from "@/modules/operator";
import { provisionOperator } from "@/modules/operator/commands";
import { PASSWORD } from "@/test/auth-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;
type State = Record<string, Record<string, unknown>[]>;

export async function operatorArchiveLoginRacePostgresCases(db: Db, blockedRace: Race) {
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
  const email = `${randomUUID()}@archive-login-operator-pg.test`;
  const created = await provisionOperator(db, email, now);
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": "2001:db8::116",
  });
  const first = await auth.login({ email, password: created.temporaryPassword }, headers);
  const setup = await auth.beginEnrollment(first.token, PASSWORD, headers);
  const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
  const enrolled = await auth.finishEnrollment(setup.token, code(), headers);
  now = new Date(now.getTime() + 30_000);
  const { token } = await auth.reauthenticate(enrolled.token, PASSWORD, code(), headers);
  const reason = "P14 합성 로그인 경쟁 점검";
  const wrongPassword = `wrong-${randomUUID()}`;

  for (const archiveFirst of [true, false]) {
    const c = await openTenant(db, {
      name: `P14 로그인 PG 합성 ${randomUUID()}`,
      adminEmail: `${randomUUID()}@archive-login-pg.test`,
      confirmDuplicateName: true,
    });
    const key = randomUUID();
    const archive = (connection: Db) =>
      new OperatorAuthentication(connection, options).archiveTenant(token, c.tenantId, key, reason);
    const attempt = (connection: Db) =>
      login(connection, { email: c.adminEmail, password: wrongPassword });
    // 고정 표/열만 사용하고 고객사 값은 전부 매개변수로 전달한다. JSON은 비교용 메모리에만 둔다.
    const state = async (connection: Db | Tx = db): Promise<State> => {
      const result = await connection.execute(sql`select jsonb_build_object(
        'tenant', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from tenants t where id = ${c.tenantId}::uuid),
        'users', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from users t where tenant_id = ${c.tenantId}::uuid),
        'roles', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from user_roles t where tenant_id = ${c.tenantId}::uuid),
        'sessions', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from sessions t where tenant_id = ${c.tenantId}::uuid),
        'tokens', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from auth_email_tokens t where tenant_id = ${c.tenantId}::uuid),
        'subscriptions', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from module_subscriptions t where tenant_id = ${c.tenantId}::uuid),
        'organizations', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from organizations t where tenant_id = ${c.tenantId}::uuid),
        'facts', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from org_facts t where tenant_id = ${c.tenantId}::uuid),
        'changes', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from changes t where tenant_id = ${c.tenantId}::uuid),
        'audits', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from audit_logs t where tenant_id = ${c.tenantId}::uuid),
        'operatorAudits', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from operator_audit t where target_id = ${c.tenantId}::uuid),
        'requests', (select coalesce(jsonb_agg(to_jsonb(t) order by request_key), '[]'::jsonb) from operator_action_requests t where tenant_id = ${c.tenantId}::uuid),
        'events', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from events t where tenant_id = ${c.tenantId}::uuid),
        'deliveries', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from deliveries t where tenant_id = ${c.tenantId}::uuid)
      ) as state`);
      return result.rows[0].state as State;
    };
    const before = await state();
    assert.equal(before.tenant[0].archived_at, null);
    assert.equal(before.users.length, 1);
    assert.equal(before.users[0].disabled_at, null);
    assert.equal(before.users[0].failed_attempts, 0);
    assert.equal(before.audits.length, 5);
    for (const field of ["sessions", "subscriptions", "operatorAudits", "requests"])
      assert.equal(before[field].length, 0);
    let expected: State | undefined;
    const outcome = await blockedRace(
      (ready, gate) => {
        const held = {
          execute: db.execute.bind(db),
          transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
            db.transaction(async (tx) => {
              const result = await fn(tx);
              // 실제 업무가 끝난 후 스냅샷 읽기에만 원래 시험 권한을 복원한다.
              await tx.execute(sql`reset role`);
              expected = await state(tx);
              ready();
              await gate;
              return result;
            }),
        } as Db;
        return archiveFirst ? archive(held) : attempt(held);
      },
      (mark) => {
        const observed = {
          execute: db.execute.bind(db),
          transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
            db.transaction(async (tx) => {
              await mark(tx);
              return fn(tx);
            }),
        } as Db;
        return archiveFirst ? attempt(observed) : archive(observed);
      },
    );
    assert.equal(outcome.length, 2);
    assert.ok(expected);
    assert.deepEqual(await state(), expected);
    for (const field of [
      "roles",
      "sessions",
      "tokens",
      "subscriptions",
      "organizations",
      "facts",
      "changes",
      "events",
      "deliveries",
    ])
      assert.deepEqual(expected[field], before[field]);
    assert.deepEqual(
      expected.audits.filter((row) => before.audits.some((old) => old.id === row.id)),
      before.audits,
    );
    assert.equal(expected.audits.length, before.audits.length + 1);
    const added = expected.audits.filter((row) => !before.audits.some((old) => old.id === row.id));
    assert.equal(added.length, 1);
    const audit = added[0];
    assert.equal(outcome[1].status, "rejected");
    if (archiveFirst) {
      assert.equal(outcome[0].status, "fulfilled");
      assert.equal(typeof expected.tenant[0].archived_at, "string");
      assert.equal(typeof expected.users[0].disabled_at, "string");
      assert.deepEqual(expected.tenant, [
        { ...before.tenant[0], archived_at: expected.tenant[0].archived_at },
      ]);
      assert.deepEqual(expected.users, [
        { ...before.users[0], disabled_at: expected.users[0].disabled_at },
      ]);
      assert.equal(expected.operatorAudits.length, 1);
      assert.equal(expected.requests.length, 1);
      const work = expected.operatorAudits[0];
      assert.partialDeepStrictEqual(work, {
        actor_id: created.userId,
        target_id: c.tenantId,
        action: "operator.tenant.archive",
      });
      assert.partialDeepStrictEqual(audit, {
        action: "tenant.archive",
        actor_user_id: null,
        target_type: "tenant",
        target_id: c.tenantId,
      });
      assert.deepEqual(audit.detail, {
        operator: true,
        operatorId: created.userId,
        operatorWorkId: work.id,
        reason,
      });
      const result = { status: "archived", workId: work.id };
      assert.deepEqual(outcome[0].status === "fulfilled" && outcome[0].value, result);
      assert.partialDeepStrictEqual(expected.requests[0], {
        actor_id: created.userId,
        tenant_id: c.tenantId,
        request_key: key,
        action: work.action,
        result,
      });
      if (outcome[1].status === "rejected") {
        const error = outcome[1].reason as { code?: string; cause?: { code?: string } };
        assert.ok(
          error.code === "LOGIN_FAILED" || error.cause?.code === "42501",
          "보관 후 로그인은 알려진 인증/RLS 거부여야 합니다.",
        );
      }
      await assert.rejects(attempt(db), { code: "LOGIN_FAILED" });
      assert.deepEqual(await archive(db), result);
    } else {
      assert.equal(outcome[0].status, "rejected");
      if (outcome[0].status === "rejected") assert.equal(outcome[0].reason.code, "LOGIN_FAILED");
      if (outcome[1].status === "rejected")
        assert.match(String(outcome[1].reason), /개통 직후|초기 개통/);
      assert.deepEqual(expected.tenant, before.tenant);
      assert.deepEqual(expected.users, [{ ...before.users[0], failed_attempts: 1 }]);
      assert.partialDeepStrictEqual(audit, {
        action: "login.fail",
        actor_user_id: c.adminUserId,
        target_type: "user",
        target_id: c.adminUserId,
      });
      assert.deepEqual(audit.detail, { failedAttempts: 1 });
      assert.deepEqual(expected.operatorAudits, before.operatorAudits);
      assert.deepEqual(expected.requests, before.requests);
      await assert.rejects(archive(db), /개통 직후|초기 개통/);
    }
    assert.deepEqual(await state(), expected);
    const persisted = JSON.stringify({
      audit,
      operatorAudit: expected.operatorAudits,
      requests: expected.requests,
    });
    for (const secret of [wrongPassword, c.inviteToken, c.adminEmail, token])
      assert.equal(persisted.includes(secret), false);
    console.log(`P14 ${archiveFirst ? "보관" : "로그인실패"} 선행 실제잠금·재검사·불변 통과`);
  }
  console.log("운영사 P14 보관·로그인실패 실제 PostgreSQL2종 통과(기존105+신규2=107종)");
}
