import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import {
  assignRole,
  consumeEmailToken,
  createUser,
  disableUser,
  getSession,
  issueEmailToken,
  login,
  removeRole,
  withUser,
} from "@/modules/auth";
import { auditLogs, emailTokens, sessions, userRoles, users } from "@/modules/auth/schema";
import { withTenant } from "@/modules/core-hr";
import { openTenant } from "@/modules/operator/tenants";
import { PASSWORD } from "@/test/auth-fixture";
import { hire } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { operatorActionRequests, operatorAudit } from "./schema";
import { OperatorAuthentication, provisionOperator } from "./service";

let t: Awaited<ReturnType<typeof createTestDb>>;
let auth: OperatorAuthentication;
let token: string;
const reason = "합성 최초 관리자 확인 요청";
const replacement = "new-admin-password-2026";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

beforeAll(async () => {
  t = await createTestDb();
  const keys = operatorKeys({
    OPERATOR_ACTIVE_KEY_VERSION: "test",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ test: randomBytes(32).toString("base64") }),
  });
  const network = operatorNetworkConfig({
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  });
  let now = new Date();
  auth = new OperatorAuthentication(t.db, { keys: () => keys, network, now: () => now });
  const email = `${randomUUID()}@operator.test`;
  const created = await provisionOperator(t.db, email, now);
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": "2001:db8::1011",
  });
  const first = await auth.login({ email, password: created.temporaryPassword }, headers);
  const setup = await auth.beginEnrollment(first.token, PASSWORD, headers);
  const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
  const enrolled = await auth.finishEnrollment(setup.token, code(), headers);
  now = new Date(now.getTime() + 30_000);
  token = (await auth.reauthenticate(enrolled.token, PASSWORD, code(), headers)).token;
});
afterAll(async () => {
  await t?.client.close();
});

async function fixture() {
  const opened = await openTenant(t.db, {
    name: `합성 최초 관리자 ${randomUUID()}`,
    adminEmail: `${randomUUID()}@first-admin.test`,
    confirmDuplicateName: true,
  });
  await consumeEmailToken(t.db, {
    token: opened.inviteToken,
    purpose: "invite",
    password: PASSWORD,
  });
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(t.db, opened.tenantId, fn);
  const secondEmail = `${randomUUID()}@second-admin.test`;
  const second = await run(async (tx) => {
    const created = await createUser(tx, {
      email: secondEmail,
      password: PASSWORD,
      mustChangePassword: false,
    });
    await assignRole(tx, created.userId, { role: "sysadmin" });
    return created;
  });
  // 비대상 세션/메일토큰도 실제로 존재해야 계정 한정 보존 검사가 의미를 가진다.
  await login(t.db, { email: secondEmail, password: PASSWORD });
  await run((tx) => issueEmailToken(tx, second.userId, "reset"));
  const asSecond = <T>(fn: Parameters<typeof withUser<T>>[2]) =>
    withUser(t.db, { tenantId: opened.tenantId, userId: second.userId }, fn);
  const invoke = (key: string, why = reason) =>
    auth.resetTenantFirstAdminPassword(token, opened.tenantId, key, why);
  const state = async () => ({
    users: await t.db
      .select()
      .from(users)
      .where(eq(users.tenantId, opened.tenantId))
      .orderBy(users.id),
    roles: await t.db
      .select()
      .from(userRoles)
      .where(eq(userRoles.tenantId, opened.tenantId))
      .orderBy(userRoles.id),
    sessions: await t.db
      .select()
      .from(sessions)
      .where(eq(sessions.tenantId, opened.tenantId))
      .orderBy(sessions.id),
    tokens: await t.db
      .select()
      .from(emailTokens)
      .where(eq(emailTokens.tenantId, opened.tenantId))
      .orderBy(emailTokens.id),
    customerAudit: await t.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, opened.tenantId))
      .orderBy(auditLogs.id),
    operatorAudit: await t.db
      .select()
      .from(operatorAudit)
      .where(eq(operatorAudit.targetId, opened.tenantId))
      .orderBy(operatorAudit.id),
    requests: await t.db
      .select()
      .from(operatorActionRequests)
      .where(eq(operatorActionRequests.tenantId, opened.tenantId))
      .orderBy(operatorActionRequests.requestKey),
  });
  return { ...opened, run, asSecond, second, invoke, state };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
type State = Awaited<ReturnType<Fixture["state"]>>;
async function issued(c: Fixture, key: string) {
  const result = await c.invoke(key);
  expect(result.status).toBe("issued");
  if (result.status !== "issued") throw new Error("합성 링크 발급 결과를 확인하세요.");
  expect(result).toEqual({
    status: "issued",
    email: c.adminEmail,
    token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    purpose: "reset",
  });
  return result;
}

function auditLink(c: Fixture, before: State, after: State, raw: string, key: string) {
  const customer = after.customerAudit.filter(
    (row) => !before.customerAudit.some((old) => old.id === row.id),
  );
  const operator = after.operatorAudit.filter(
    (row) => !before.operatorAudit.some((old) => old.id === row.id),
  );
  const requests = after.requests.filter((row) => row.requestKey === key);
  expect(customer).toHaveLength(1);
  expect(operator).toHaveLength(1);
  expect(requests).toHaveLength(1);
  expect(customer[0]).toMatchObject({
    action: "password.reset.request",
    targetId: c.adminUserId,
    detail: {
      operator: true,
      reason,
      operatorWorkId: operator[0].id,
      operatorId: operator[0].actorId,
    },
  });
  expect(operator[0]).toMatchObject({
    action: "operator.tenant.first_admin_password_reset",
    targetId: c.tenantId,
  });
  expect(requests[0]).toMatchObject({
    tenantId: c.tenantId,
    actorId: operator[0].actorId,
    action: operator[0].action,
    result: { status: "already_processed" },
  });
  const persisted = JSON.stringify({ customer, operator, requests });
  expect(persisted).not.toContain(raw);
  expect(persisted).not.toContain(c.adminEmail);
  const current = after.tokens.filter(
    (row) => row.userId === c.adminUserId && row.consumedAt === null,
  );
  expect(current).toHaveLength(1);
  expect(current[0]).toMatchObject({ purpose: "reset", tokenHash: hash(raw) });
  expect(current[0].expiresAt.getTime() - current[0].createdAt.getTime()).toBe(86_400_000);
}

function consumedState(c: Fixture, before: State, after: State, raw: string) {
  expect(after.roles).toEqual(before.roles);
  expect(after.operatorAudit).toEqual(before.operatorAudit);
  expect(after.requests).toEqual(before.requests);
  expect(after.users).toHaveLength(before.users.length);
  for (const row of before.users) {
    const actual = after.users.find((value) => value.id === row.id);
    if (row.id !== c.adminUserId) expect(actual).toEqual(row);
    else {
      expect(actual).toEqual({
        ...row,
        passwordHash: expect.any(String),
        mustChangePassword: false,
        failedAttempts: 0,
        lockedUntil: null,
      });
      expect(actual?.passwordHash).not.toBe(row.passwordHash);
    }
  }
  expect(after.sessions).toHaveLength(before.sessions.length);
  for (const row of before.sessions) {
    expect(after.sessions.find((value) => value.id === row.id)).toEqual(
      row.userId === c.adminUserId && row.endedAt === null
        ? { ...row, endedAt: expect.any(Date) }
        : row,
    );
  }
  expect(after.tokens).toHaveLength(before.tokens.length);
  for (const row of before.tokens) {
    expect(after.tokens.find((value) => value.id === row.id)).toEqual(
      row.userId === c.adminUserId && row.consumedAt === null
        ? { ...row, consumedAt: expect.any(Date) }
        : row,
    );
  }
  const added = after.customerAudit.filter(
    (row) => !before.customerAudit.some((old) => old.id === row.id),
  );
  expect(added).toHaveLength(1);
  expect(added[0]).toMatchObject({
    action: "password.reset",
    targetType: "user",
    targetId: c.adminUserId,
    actorUserId: c.adminUserId,
  });
  for (const secret of [raw, c.adminEmail, replacement])
    expect(JSON.stringify(added)).not.toContain(secret);
  expect(
    after.customerAudit.filter((row) => before.customerAudit.some((old) => old.id === row.id)),
  ).toEqual(before.customerAudit);
}

describe("운영사 P10·P11 최초 관리자 활성계정 경계", () => {
  test("활성 최초 관리자는 reset 링크만 받고 소비 때 암호와 모든 세션을 갱신한다", async () => {
    const c = await fixture();
    const oldLink = await c.run((tx) => issueEmailToken(tx, c.adminUserId, "reset"));
    const logins = await Promise.all(
      [0, 1].map(() => login(t.db, { email: c.adminEmail, password: PASSWORD })),
    );
    const before = await c.state();
    const key = randomUUID();
    const link = await issued(c, key);
    const after = await c.state();
    expect(after.users).toEqual(before.users);
    expect(after.roles).toEqual(before.roles);
    expect(after.sessions).toEqual(before.sessions);
    expect(after.tokens.find((row) => row.tokenHash === hash(oldLink.token))).toMatchObject({
      userId: c.adminUserId,
      tokenHash: hash(oldLink.token),
      consumedAt: expect.any(Date),
    });
    auditLink(c, before, after, link.token, key);
    for (const input of [
      { token: oldLink.token, purpose: "reset" as const },
      { token: link.token, purpose: "invite" as const },
    ]) {
      await expect(
        consumeEmailToken(t.db, { ...input, password: replacement }),
      ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
      expect(await c.state()).toEqual(after);
    }
    await consumeEmailToken(t.db, { token: link.token, purpose: "reset", password: replacement });
    const consumed = await c.state();
    consumedState(c, after, consumed, link.token);
    const account = consumed.users.find((row) => row.id === c.adminUserId);
    expect(account?.passwordHash).not.toBe(
      before.users.find((row) => row.id === c.adminUserId)?.passwordHash,
    );
    expect(account).toMatchObject({
      mustChangePassword: false,
      employeeId: null,
      disabledAt: null,
    });
    const ended = consumed.sessions.filter((row) => row.userId === c.adminUserId);
    expect(ended).toHaveLength(2);
    expect(ended.every((row) => row.endedAt !== null)).toBe(true);
    expect(
      consumed.tokens.every((row) => row.userId !== c.adminUserId || row.consumedAt !== null),
    ).toBe(true);
    for (const session of logins) expect(await getSession(t.db, session.token)).toBeNull();
    await expect(
      consumeEmailToken(t.db, { token: link.token, purpose: "reset", password: PASSWORD }),
    ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
    expect(await c.state()).toEqual(consumed);
    await expect(
      login(t.db, { email: c.adminEmail, password: replacement }),
    ).resolves.toMatchObject({ token: expect.any(String) });
    await expect(login(t.db, { email: c.adminEmail, password: PASSWORD })).rejects.toMatchObject({
      code: "LOGIN_FAILED",
    });
  });

  for (const kind of ["linked", "disabled", "revoked"] as const) {
    test(`${kind}: 최초 관리자가 부적격이면 다른 관리자 대체 발급 없이 거부한다`, async () => {
      const c = await fixture();
      if (kind === "linked") {
        const person = await c.run((tx) =>
          hire(tx, "2024-01-01", { name: "합성 관리자 사원", orgId: c.rootOrgId }),
        );
        // 사원 연결 편집 API를 추가하지 않고, 시험 DB의 실제 사원 FK를 갖는 상태만 구성한다.
        await c.run((tx) =>
          tx.update(users).set({ employeeId: person }).where(eq(users.id, c.adminUserId)),
        );
      } else if (kind === "disabled") await c.asSecond((tx) => disableUser(tx, c.adminUserId));
      else await c.asSecond((tx) => removeRole(tx, c.adminUserId, "sysadmin"));
      const before = await c.state();
      expect(before.roles).toContainEqual(
        expect.objectContaining({ userId: c.second.userId, role: "sysadmin" }),
      );
      expect(before.users.find((row) => row.id === c.second.userId)).toMatchObject({
        employeeId: null,
        disabledAt: null,
        mustChangePassword: false,
      });
      const key = randomUUID();
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(c.invoke(key)).rejects.toThrow("고객사 관리자 계정 절차로 확인해 주세요.");
        expect(await c.state()).toEqual(before);
      }
    });
  }

  test("응답 미수신을 가정한 같은 키 재시도는 복원·중복발급하지 않고 새 요청만 링크를 교체한다", async () => {
    const c = await fixture();
    const before = await c.state();
    const key = randomUUID();
    // 실제 HTTP 응답 유실은 아니며, 첫 서비스 응답을 사용하지 못한 호출자의 재시도를 모델링한다.
    const first = await issued(c, key);
    const once = await c.state();
    auditLink(c, before, once, first.token, key);
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(c.invoke(key)).resolves.toEqual({ status: "already_processed" });
      expect(await c.state()).toEqual(once);
    }
    await expect(c.invoke(key, "합성 다른 사유")).rejects.toThrow(
      "이 요청 키는 다른 변경에 이미 사용되었습니다.",
    );
    expect(await c.state()).toEqual(once);
    const newKey = randomUUID();
    const next = await issued(c, newKey);
    expect(next.token).not.toBe(first.token);
    const twice = await c.state();
    auditLink(c, once, twice, next.token, newKey);
    expect(twice.tokens).toHaveLength(once.tokens.length + 1);
    expect(twice.tokens.find((row) => row.tokenHash === hash(first.token))).toMatchObject({
      userId: c.adminUserId,
      tokenHash: hash(first.token),
      consumedAt: expect.any(Date),
    });
    await expect(
      consumeEmailToken(t.db, { token: first.token, purpose: "reset", password: replacement }),
    ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
    expect(await c.state()).toEqual(twice);
    await expect(c.invoke(key)).resolves.toEqual({ status: "already_processed" });
    expect(await c.state()).toEqual(twice);
    await consumeEmailToken(t.db, { token: next.token, purpose: "reset", password: replacement });
    consumedState(c, twice, await c.state(), next.token);
    await expect(
      login(t.db, { email: c.adminEmail, password: replacement }),
    ).resolves.toMatchObject({ token: expect.any(String) });
  });
});
