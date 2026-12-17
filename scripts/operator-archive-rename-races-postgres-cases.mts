import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { OperatorAuthentication, openTenant } from "@/modules/operator";
import { provisionOperator } from "@/modules/operator/commands";
import { PASSWORD } from "@/test/auth-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;
type State = Record<string, Record<string, unknown>[]>;

export async function operatorArchiveRenameRacePostgresCases(db: Db, blockedRace: Race) {
  const keys = operatorKeys({
    OPERATOR_ACTIVE_KEY_VERSION: "pg",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ pg: randomBytes(32).toString("base64") }),
  });
  const network = operatorNetworkConfig({
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  });
  async function operator(ip: string) {
    let now = new Date();
    const options = { keys: () => keys, network, now: () => now };
    const auth = new OperatorAuthentication(db, options);
    const email = `${randomUUID()}@archive-rename-operator-pg.test`;
    const created = await provisionOperator(db, email, now);
    const headers = new Headers({
      "x-operator-proxy-token": network.proxyToken,
      "x-operator-client-ip": ip,
    });
    const first = await auth.login({ email, password: created.temporaryPassword }, headers);
    const setup = await auth.beginEnrollment(first.token, PASSWORD, headers);
    const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
    const enrolled = await auth.finishEnrollment(setup.token, code(), headers);
    now = new Date(now.getTime() + 30_000);
    const { token } = await auth.reauthenticate(enrolled.token, PASSWORD, code(), headers);
    return { userId: created.userId, token, options };
  }
  const archivist = await operator("2001:db8::118");
  const editor = await operator("2001:db8::119");
  assert.notEqual(archivist.userId, editor.userId);
  assert.notEqual(archivist.token, editor.token);
  const reason = "P14 합성 보관 이름변경 경쟁";

  for (const archiveFirst of [true, false]) {
    const c = await openTenant(db, {
      name: `P14 이름경쟁 PG 합성 ${randomUUID()}`,
      adminEmail: `${randomUUID()}@archive-rename-pg.test`,
      confirmDuplicateName: true,
    });
    const archiveKey = randomUUID();
    const renameKey = randomUUID();
    const name = `P14 변경 합성 ${randomUUID()}`;
    const archive = (connection: Db, key = archiveKey) =>
      new OperatorAuthentication(connection, archivist.options).archiveTenant(
        archivist.token,
        c.tenantId,
        key,
        reason,
      );
    const rename = (connection: Db, key = renameKey) =>
      new OperatorAuthentication(connection, editor.options).renameTenant(
        editor.token,
        c.tenantId,
        key,
        {
          name,
          reason,
          expectedVersion: 1,
          confirmDuplicateName: false,
        },
      );
    // 고정 표/열만 사용하며 모든 고객사·처리자 값은 매개변수다. JSON은 비교용 메모리에만 둔다.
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
        'deliveries', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from deliveries t where tenant_id = ${c.tenantId}::uuid),
        'operatorSessions', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]'::jsonb) from operator_sessions t where user_id in (${archivist.userId}::uuid, ${editor.userId}::uuid))
      ) as state`);
      return result.rows[0].state as State;
    };
    const before = await state();
    assert.equal(before.tenant[0].archived_at, null);
    assert.equal(before.tenant[0].name_version, 1);
    assert.equal(before.users.length, 1);
    assert.equal(before.users[0].disabled_at, null);
    assert.equal(before.audits.length, 5);
    for (const field of ["sessions", "subscriptions", "operatorAudits", "requests"])
      assert.equal(before[field].length, 0);
    for (const actor of [archivist, editor])
      assert.ok(before.operatorSessions.some((row) => row.user_id === actor.userId));
    let expected: State | undefined;
    const outcome = await blockedRace(
      (ready, gate) => {
        const held = {
          transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
            db.transaction(async (tx) => {
              const result = await fn(tx);
              // 실제 업무가 끝난 뒤 스냅샷 읽기에만 원래 시험 권한을 복원한다.
              await tx.execute(sql`reset role`);
              expected = await state(tx);
              ready();
              await gate;
              return result;
            }),
        } as Db;
        return archiveFirst ? archive(held) : rename(held);
      },
      (mark) => {
        const observed = {
          transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
            db.transaction(async (tx) => {
              await mark(tx);
              return fn(tx);
            }),
        } as Db;
        return archiveFirst ? rename(observed) : archive(observed);
      },
    );
    assert.equal(outcome.length, 2);
    assert.equal(outcome[0].status, "fulfilled");
    assert.equal(outcome[1].status, "rejected");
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
    const follower = archiveFirst ? editor : archivist;
    assert.deepEqual(
      expected.operatorSessions.filter((row) => row.user_id === follower.userId),
      before.operatorSessions.filter((row) => row.user_id === follower.userId),
    );
    assert.deepEqual(
      expected.audits.filter((row) => before.audits.some((old) => old.id === row.id)),
      before.audits,
    );
    assert.equal(expected.audits.length, before.audits.length + 1);
    const added = expected.audits.filter((row) => !before.audits.some((old) => old.id === row.id));
    assert.equal(added.length, 1);
    const audit = added[0];
    assert.equal(expected.operatorAudits.length, 1);
    assert.equal(expected.requests.length, 1);
    const work = expected.operatorAudits[0];
    const actor = archiveFirst ? archivist : editor;
    const action = archiveFirst ? "operator.tenant.archive" : "operator.tenant.name_change";
    assert.partialDeepStrictEqual(work, { actor_id: actor.userId, target_id: c.tenantId, action });
    assert.partialDeepStrictEqual(audit, {
      action: archiveFirst ? "tenant.archive" : "tenant.name_change",
      actor_user_id: null,
      target_type: "tenant",
      target_id: c.tenantId,
    });
    assert.deepEqual(audit.detail, {
      operator: true,
      operatorId: actor.userId,
      operatorWorkId: work.id,
      reason,
      ...(archiveFirst
        ? {}
        : { before: before.tenant[0].name, after: name, duplicateNameCount: 0 }),
    });
    const result = archiveFirst
      ? { status: "archived", workId: work.id }
      : { name, version: 2, duplicateNameCount: 0 };
    assert.deepEqual(outcome[0].status === "fulfilled" && outcome[0].value, result);
    assert.partialDeepStrictEqual(expected.requests[0], {
      actor_id: actor.userId,
      tenant_id: c.tenantId,
      request_key: archiveFirst ? archiveKey : renameKey,
      action,
    });
    assert.deepEqual(expected.requests[0].result, result);
    if (archiveFirst) {
      assert.equal(typeof expected.tenant[0].archived_at, "string");
      assert.equal(typeof expected.users[0].disabled_at, "string");
      assert.deepEqual(expected.tenant, [
        { ...before.tenant[0], archived_at: expected.tenant[0].archived_at },
      ]);
      assert.deepEqual(expected.users, [
        { ...before.users[0], disabled_at: expected.users[0].disabled_at },
      ]);
      if (outcome[1].status === "rejected")
        assert.match(String(outcome[1].reason), /고객사를 확인할 수 없습니다/);
      await assert.rejects(rename(db), /고객사를 확인할 수 없습니다/);
      await assert.rejects(rename(db, randomUUID()), /고객사를 확인할 수 없습니다/);
      assert.deepEqual(await archive(db), result);
    } else {
      assert.deepEqual(expected.tenant, [{ ...before.tenant[0], name, name_version: 2 }]);
      assert.deepEqual(expected.users, before.users);
      if (outcome[1].status === "rejected")
        assert.match(String(outcome[1].reason), /개통 직후|초기 개통/);
      await assert.rejects(archive(db), /기존 운영사 변경 이력/);
      assert.deepEqual(await rename(db), result);
    }
    assert.deepEqual(await state(), expected);
    const persisted = JSON.stringify({ audit, work, requests: expected.requests });
    for (const secret of [c.inviteToken, c.adminEmail, archivist.token, editor.token])
      assert.equal(persisted.includes(secret), false);
    console.log(
      `P14 다른운영사 ${archiveFirst ? "보관" : "이름변경"} 선행 실제잠금·재검사·보존 통과`,
    );
  }
  console.log("운영사 P14 보관·이름변경 실제 PostgreSQL2종 통과(기존107+신규2=109종)");
}
