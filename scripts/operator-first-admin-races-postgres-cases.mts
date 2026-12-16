import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import {
  assignRole,
  consumeEmailToken,
  createUser,
  disableUser,
  enableUser,
  issueEmailToken,
  login,
  removeRole,
  withUser,
} from "@/modules/auth";
import { auditLogs, emailTokens, sessions, userRoles, users } from "@/modules/auth/schema";
import { withTenant } from "@/modules/core-hr";
import { OperatorAuthentication, openTenant } from "@/modules/operator";
import { operatorActionRequests, operatorAudit } from "@/modules/operator/auth/schema";
import { provisionOperator } from "@/modules/operator/commands";
import { PASSWORD } from "@/test/auth-fixture";
import { hire } from "@/test/core-hr-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;
type Result = Awaited<ReturnType<OperatorAuthentication["resetTenantFirstAdminPassword"]>>;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const reason = "합성 최초 관리자 경합 점검";

export async function operatorFirstAdminRacePostgresCases(db: Db, blockedRace: Race) {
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
  const email = `${randomUUID()}@operator-pg.test`;
  const created = await provisionOperator(db, email, now);
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": "2001:db8::103",
  });
  const first = await auth.login({ email, password: created.temporaryPassword }, headers);
  const setup = await auth.beginEnrollment(first.token, PASSWORD, headers);
  const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
  const enrolled = await auth.finishEnrollment(setup.token, code(), headers);
  now = new Date(now.getTime() + 30_000);
  const { token } = await auth.reauthenticate(enrolled.token, PASSWORD, code(), headers);

  async function fixture() {
    const opened = await openTenant(db, {
      name: `PG 최초 관리자 ${randomUUID()}`,
      adminEmail: `${randomUUID()}@first-admin-pg.test`,
      confirmDuplicateName: true,
    });
    await consumeEmailToken(db, {
      token: opened.inviteToken,
      purpose: "invite",
      password: PASSWORD,
    });
    const secondaryEmail = `${randomUUID()}@second-admin-pg.test`;
    const second = await withTenant(db, opened.tenantId, async (tx) => {
      const account = await createUser(tx, {
        email: secondaryEmail,
        password: PASSWORD,
        mustChangePassword: false,
      });
      await assignRole(tx, account.userId, { role: "sysadmin" });
      await issueEmailToken(tx, account.userId, "reset");
      return account;
    });
    await login(db, { email: opened.adminEmail, password: PASSWORD });
    await login(db, { email: secondaryEmail, password: PASSWORD });
    const state = async (connection: Db | Tx = db) => ({
      users: await connection
        .select()
        .from(users)
        .where(eq(users.tenantId, opened.tenantId))
        .orderBy(users.id),
      roles: await connection
        .select()
        .from(userRoles)
        .where(eq(userRoles.tenantId, opened.tenantId))
        .orderBy(userRoles.id),
      sessions: await connection
        .select()
        .from(sessions)
        .where(eq(sessions.tenantId, opened.tenantId))
        .orderBy(sessions.id),
      tokens: await connection
        .select()
        .from(emailTokens)
        .where(eq(emailTokens.tenantId, opened.tenantId))
        .orderBy(emailTokens.id),
      customerAudit: await connection
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.tenantId, opened.tenantId))
        .orderBy(auditLogs.id),
      operatorAudit: await connection
        .select()
        .from(operatorAudit)
        .where(eq(operatorAudit.targetId, opened.tenantId))
        .orderBy(operatorAudit.id),
      requests: await connection
        .select()
        .from(operatorActionRequests)
        .where(eq(operatorActionRequests.tenantId, opened.tenantId))
        .orderBy(operatorActionRequests.requestKey),
    });
    const invoke = (connection: Db, key: string) =>
      new OperatorAuthentication(connection, options).resetTenantFirstAdminPassword(
        token,
        opened.tenantId,
        key,
        reason,
      );
    const asSecond = <T,>(connection: Db, fn: (tx: Tx) => Promise<T>) =>
      withUser(connection, { tenantId: opened.tenantId, userId: second.userId }, fn);
    return { ...opened, second, state, invoke, asSecond };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  type State = Awaited<ReturnType<Fixture["state"]>>;

  function checkIssue(c: Fixture, before: State, after: State, result: Result, key: string) {
    assert.equal(result.status, "issued");
    if (result.status !== "issued") throw new Error("합성 링크 발급 실패");
    assert.deepEqual(result, {
      status: "issued",
      email: c.adminEmail,
      token: result.token,
      purpose: "reset",
    });
    assert.match(result.token, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(after.users, before.users);
    assert.deepEqual(after.roles, before.roles);
    assert.deepEqual(after.sessions, before.sessions);
    assert.equal(after.tokens.length, before.tokens.length + 1);
    for (const row of before.tokens) {
      const current = after.tokens.find((value) => value.id === row.id);
      if (row.userId === c.adminUserId && row.consumedAt === null) {
        assert.ok(current?.consumedAt instanceof Date);
        assert.deepEqual(current, { ...row, consumedAt: current.consumedAt });
      } else assert.deepEqual(current, row);
    }
    const active = after.tokens.filter(
      (row) => row.userId === c.adminUserId && row.consumedAt === null,
    );
    assert.equal(active.length, 1);
    assert.equal(active[0].tokenHash, hash(result.token));
    assert.equal(active[0].purpose, "reset");
    assert.equal(active[0].expiresAt.getTime() - active[0].createdAt.getTime(), 86_400_000);
    const customer = after.customerAudit.filter(
      (row) => !before.customerAudit.some((old) => old.id === row.id),
    );
    const operator = after.operatorAudit.filter(
      (row) => !before.operatorAudit.some((old) => old.id === row.id),
    );
    const requests = after.requests.filter(
      (row) => !before.requests.some((old) => old.requestKey === row.requestKey),
    );
    assert.equal(customer.length, 1);
    assert.equal(operator.length, 1);
    assert.equal(requests.length, 1);
    assert.equal(customer[0].action, "password.reset.request");
    assert.equal(customer[0].targetId, c.adminUserId);
    assert.partialDeepStrictEqual(customer[0].detail, {
      operator: true,
      reason,
      operatorWorkId: operator[0].id,
      operatorId: created.userId,
    });
    assert.equal(operator[0].actorId, created.userId);
    assert.equal(operator[0].targetId, c.tenantId);
    assert.equal(operator[0].action, "operator.tenant.first_admin_password_reset");
    assert.equal(requests[0].requestKey, key);
    assert.equal(requests[0].actorId, created.userId);
    assert.equal(requests[0].tenantId, c.tenantId);
    assert.equal(requests[0].action, operator[0].action);
    assert.deepEqual(requests[0].result, { status: "already_processed" });
    const persisted = JSON.stringify({ customer, operator, requests });
    assert.equal(persisted.includes(result.token), false);
    assert.equal(persisted.includes(c.adminEmail), false);
    return result;
  }

  // 마커/게이트만 트랜잭션 바깥 실행기에 연결한다. 서비스의 잠금·적격성 판정은 그대로다.
  const observed = (mark: (tx: Tx) => Promise<void>) =>
    ({
      transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
        db.transaction(async (tx) => {
          await mark(tx);
          return fn(tx);
        }),
    }) as Db;

  {
    const c = await fixture();
    const before = await c.state();
    const key = randomUUID();
    const outcome = await blockedRace(
      (ready, gate) => {
        const held = {
          transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
            db.transaction(async (tx) => {
              const result = await fn(tx);
              ready();
              await gate;
              return result;
            }),
        } as Db;
        return c.invoke(held, key);
      },
      (mark) => c.invoke(observed(mark), key),
    );
    assert.equal(outcome.length, 2);
    assert.equal(outcome[0].status, "fulfilled");
    assert.equal(outcome[1].status, "fulfilled");
    if (outcome[0].status !== "fulfilled" || outcome[1].status !== "fulfilled")
      throw new Error("중복 재발급 경합의 완료 결과를 확인하세요.");
    const after = await c.state();
    const issued = checkIssue(c, before, after, outcome[0].value as Result, key);
    assert.deepEqual(outcome[1].value, { status: "already_processed" });
    assert.deepEqual(await c.invoke(db, key), { status: "already_processed" });
    assert.deepEqual(await c.state(), after);
    await consumeEmailToken(db, {
      token: issued.token,
      purpose: "reset",
      password: "new-pg-admin-1234",
    });
    const [account] = await db.select().from(users).where(eq(users.id, c.adminUserId));
    assert.notEqual(
      account.passwordHash,
      before.users.find((row) => row.id === c.adminUserId)?.passwordHash,
    );
    const ended = await c.state();
    assert.ok(
      ended.sessions
        .filter((row) => row.userId === c.adminUserId)
        .every((row) => row.endedAt !== null),
    );
    await assert.rejects(
      consumeEmailToken(db, { token: issued.token, purpose: "reset", password: PASSWORD }),
      { code: "INVALID_EMAIL_TOKEN" },
    );
    console.log("P10 동일 요청 중복 재발급 실제 대기·발급1회/원문재표시 없음 통과");
  }

  for (const kind of ["linked", "disabled", "revoked"] as const) {
    const c = await fixture();
    const person =
      kind === "linked"
        ? await withTenant(db, c.tenantId, (tx) =>
            hire(tx, "2024-01-01", { name: "PG 합성 관리자 사원", orgId: c.rootOrgId }),
          )
        : null;
    // 경합 전 동일한 서비스가 적격 계정에 실제 발급할 수 있음을 대조군으로 확인한다.
    const controlBefore = await c.state();
    const controlKey = randomUUID();
    const controlResult = await c.invoke(db, controlKey);
    checkIssue(c, controlBefore, await c.state(), controlResult, controlKey);
    const key = randomUUID();
    let expected: State | undefined;
    const outcome = await blockedRace(
      (ready, gate) => {
        const held = {
          transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
            db.transaction(async (tx) => {
              const result = await fn(tx);
              // 실제 고객사 변경은 정상 권한으로 끝났다. 시험 스냅샷 읽기에만 원래 권한을 복원한다.
              await tx.execute(sql`reset role`);
              expected = await c.state(tx);
              ready();
              await gate;
              return result;
            }),
        } as Db;
        if (kind === "linked")
          return withTenant(held, c.tenantId, (tx) =>
            tx.update(users).set({ employeeId: person }).where(eq(users.id, c.adminUserId)),
          );
        return c.asSecond(held, (tx) =>
          kind === "disabled"
            ? disableUser(tx, c.adminUserId)
            : removeRole(tx, c.adminUserId, "sysadmin"),
        );
      },
      (mark) => c.invoke(observed(mark), key),
    );
    assert.equal(outcome.length, 2);
    assert.equal(outcome[0].status, "fulfilled");
    assert.equal(outcome[1].status, "rejected");
    if (outcome[1].status === "rejected")
      assert.match(String(outcome[1].reason), /고객사 관리자 계정 절차로 확인해 주세요/);
    assert.ok(expected);
    assert.deepEqual(await c.state(), expected);
    await assert.rejects(c.invoke(db, key), /고객사 관리자 계정 절차로 확인해 주세요/);
    assert.deepEqual(await c.state(), expected);
    if (kind === "linked")
      await withTenant(db, c.tenantId, (tx) =>
        tx.update(users).set({ employeeId: null }).where(eq(users.id, c.adminUserId)),
      );
    else
      await c.asSecond(db, (tx) =>
        kind === "disabled"
          ? enableUser(tx, c.adminUserId)
          : assignRole(tx, c.adminUserId, { role: "sysadmin" }),
      );
    const beforeRecovery = await c.state();
    const recovered = await c.invoke(db, key);
    const afterRecovery = await c.state();
    checkIssue(c, beforeRecovery, afterRecovery, recovered, key);
    assert.deepEqual(await c.invoke(db, key), { status: "already_processed" });
    assert.deepEqual(await c.state(), afterRecovery);
    console.log(`P10 ${kind} 선행 변경 실제 잠금 대기·재발급 거부/보존·동일키 복구 통과`);
  }
  console.log("운영사 P10 최초 관리자 재발급 실제 PostgreSQL4종 통과(기존99+신규4=103종)");
}
