import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Db } from "@/db/client";
import type { TransactionalEmail } from "@/modules/email/sender";

const runtime = vi.hoisted(() => ({
  db: undefined as Db | undefined,
  cookie: null as string | null,
  source: {} as Record<string, string | undefined>,
  send: vi.fn<(message: TransactionalEmail) => Promise<"mocked">>(),
}));
vi.mock("@/db/client", async (original) => ({
  ...(await original<typeof import("@/db/client")>()),
  getDb: () => {
    if (!runtime.db) throw new Error("합성 시험 DB가 준비되지 않았습니다.");
    return runtime.db;
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "operator_session" && runtime.cookie ? { value: runtime.cookie } : undefined,
  }),
}));
vi.mock("@/config/env", async (original) => {
  const actual = await original<typeof import("@/config/env")>();
  type Source = Record<string, string | undefined>;
  return {
    ...actual,
    operatorKeys: (source?: Source) => actual.operatorKeys(source ?? runtime.source),
    operatorNetworkConfig: (source?: Source) =>
      actual.operatorNetworkConfig(source ?? runtime.source),
    operatorOrigin: (source?: Source) => actual.operatorOrigin(source ?? runtime.source),
    isProduction: (source?: Source) => actual.isProduction(source ?? runtime.source),
    emailDeliveryConfig: (source?: Source) => actual.emailDeliveryConfig(source ?? runtime.source),
  };
});
// 외부 전송 경계만 대체한다. 실제 dispatch/템플릿/운영사 서비스/요청 경계는 실행한다.
vi.mock("@/modules/email/sender", () => ({ sendEmail: runtime.send }));

import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import { consumeEmailToken, login } from "@/modules/auth";
import { auditLogs, emailTokens, sessions, userRoles, users } from "@/modules/auth/schema";
import { OperatorAuthentication, openTenant } from "@/modules/operator";
import { operatorActionRequests, operatorAudit } from "@/modules/operator/auth/schema";
import { provisionOperator } from "@/modules/operator/commands";
import { PASSWORD } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { POST } from "./tenants/[tenantId]/first-admin-password-reset/route";

let t: Awaited<ReturnType<typeof createTestDb>>;
let operatorToken: string;
let operatorId: string;
const origin = "http://localhost:3100";
const reason = "합성 메일 전달 점검 요청";
const providerError = "합성 공급자 내부 오류: 공개 금지";
const replacement = "new-mail-admin-1234";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

beforeAll(async () => {
  t = await createTestDb();
  runtime.db = t.db;
  runtime.source = {
    NODE_ENV: "test",
    EMAIL_DELIVERY_MODE: "mock",
    APP_ORIGIN: origin,
    OPERATOR_ACTIVE_KEY_VERSION: "test",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ test: randomBytes(32).toString("base64") }),
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  };
  let now = new Date(Date.now() - 30_000);
  const network = operatorNetworkConfig();
  const auth = new OperatorAuthentication(t.db, { keys: operatorKeys, network, now: () => now });
  const email = `${randomUUID()}@operator.test`;
  const created = await provisionOperator(t.db, email, now);
  operatorId = created.userId;
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": "2001:db8::111",
  });
  const first = await auth.login({ email, password: created.temporaryPassword }, headers);
  const setup = await auth.beginEnrollment(first.token, PASSWORD, headers);
  const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
  const enrolled = await auth.finishEnrollment(setup.token, code(), headers);
  now = new Date();
  operatorToken = (await auth.reauthenticate(enrolled.token, PASSWORD, code(), headers)).token;
});
beforeEach(() => {
  runtime.cookie = operatorToken;
  runtime.send.mockReset().mockResolvedValue("mocked");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  runtime.db = undefined;
  await t?.client.close();
});

async function fixture(active: boolean) {
  const c = await openTenant(t.db, {
    name: `합성 메일 고객사 ${randomUUID()}`,
    adminEmail: `${randomUUID()}@mail-admin.test`,
    confirmDuplicateName: true,
  });
  if (active) {
    await consumeEmailToken(t.db, { token: c.inviteToken, purpose: "invite", password: PASSWORD });
    await login(t.db, { email: c.adminEmail, password: PASSWORD });
  }
  const state = async () => ({
    users: await t.db.select().from(users).where(eq(users.tenantId, c.tenantId)).orderBy(users.id),
    roles: await t.db
      .select()
      .from(userRoles)
      .where(eq(userRoles.tenantId, c.tenantId))
      .orderBy(userRoles.id),
    sessions: await t.db
      .select()
      .from(sessions)
      .where(eq(sessions.tenantId, c.tenantId))
      .orderBy(sessions.id),
    tokens: await t.db
      .select()
      .from(emailTokens)
      .where(eq(emailTokens.tenantId, c.tenantId))
      .orderBy(emailTokens.id),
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
  });
  return { ...c, state, active, purpose: active ? ("reset" as const) : ("invite" as const) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type State = Awaited<ReturnType<Fixture["state"]>>;

function call(
  c: Fixture,
  key: string,
  options: { origin?: string | null; cookie?: string | null; raw?: string } = {},
) {
  runtime.cookie = options.cookie === undefined ? operatorToken : options.cookie;
  const body = options.raw ?? JSON.stringify({ reason });
  const request = new Request(
    `${origin}/operator/api/tenants/${c.tenantId}/first-admin-password-reset`,
    {
      method: "POST",
      headers: {
        host: "localhost:3100",
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
        "idempotency-key": key,
        ...(options.origin === null ? {} : { origin: options.origin ?? origin }),
      },
      body,
    },
  );
  return POST(request, { params: Promise.resolve({ tenantId: c.tenantId }) });
}

function sentLink(c: Fixture, index: number) {
  const message = runtime.send.mock.calls[index]?.[0];
  expect(message).toBeDefined();
  const link = message.text.split("\n").find((line) => line.startsWith(origin));
  expect(link).toBeDefined();
  if (!link) throw new Error("합성 메일 링크를 찾을 수 없습니다.");
  const url = new URL(link);
  const raw = new URLSearchParams(url.hash.slice(1)).get("token");
  expect(raw).toMatch(/^[A-Za-z0-9_-]{43}$/);
  if (!raw) throw new Error("합성 토큰을 찾을 수 없습니다.");
  expect(message.to).toBe(c.adminEmail);
  expect(url.pathname).toBe(c.active ? "/password-reset" : "/account/activate");
  expect(url.search).toBe("");
  expect(message.html).toContain(link);
  return raw;
}

async function responseIs(
  response: Response,
  expected: Record<string, unknown>,
  c: Fixture,
  secrets: string[] = [],
) {
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  const text = await response.text();
  expect(JSON.parse(text)).toEqual(expected);
  const serialized = text + JSON.stringify([...response.headers]);
  for (const secret of [c.adminEmail, reason, providerError, operatorToken, ...secrets])
    expect(serialized).not.toContain(secret);
}

function issuedState(c: Fixture, before: State, after: State, raw: string, key: string) {
  expect(after.users).toEqual(before.users);
  expect(after.roles).toEqual(before.roles);
  expect(after.sessions).toEqual(before.sessions);
  expect(after.tokens).toHaveLength(before.tokens.length + 1);
  for (const row of before.tokens)
    expect(after.tokens.find((value) => value.id === row.id)).toEqual(
      row.consumedAt === null ? { ...row, consumedAt: expect.any(Date) } : row,
    );
  const current = after.tokens.filter((row) => row.consumedAt === null);
  expect(current).toHaveLength(1);
  expect(current[0]).toMatchObject({
    userId: c.adminUserId,
    purpose: c.purpose,
    tokenHash: hash(raw),
  });
  expect(current[0].expiresAt.getTime() - current[0].createdAt.getTime()).toBe(86_400_000);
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
    action: c.active ? "password.reset.request" : "account.invite.send",
    targetId: c.adminUserId,
    detail: { operator: true, reason, operatorId, operatorWorkId: operator[0].id },
  });
  expect(operator[0]).toMatchObject({
    actorId: operatorId,
    targetId: c.tenantId,
    action: "operator.tenant.first_admin_password_reset",
  });
  expect(requests[0]).toMatchObject({
    actorId: operatorId,
    tenantId: c.tenantId,
    action: operator[0].action,
    result: { status: "already_processed" },
  });
  for (const secret of [raw, c.adminEmail, providerError])
    expect(JSON.stringify({ customer, operator, requests })).not.toContain(secret);
}

describe("운영사 P11 최초 관리자 메일 핸들러 통합", () => {
  for (const active of [false, true]) {
    for (const failure of [true, false]) {
      test(`${active ? "reset" : "invite"}·${failure ? "발송실패" : "성공응답 미수신 가정"}: 같은키 재발송 없이 새키로만 링크 교체`, async () => {
        const c = await fixture(active);
        if (failure) runtime.send.mockRejectedValueOnce(new Error(providerError));
        const before = await c.state();
        const key = randomUUID();
        const first = await call(c, key);
        expect(runtime.send).toHaveBeenCalledTimes(1);
        const raw = sentLink(c, 0);
        // 첫 응답은 비밀 비노출 검사에만 사용한다. 네트워크에서 실제 유실시킨 것은 아니다.
        await responseIs(
          first,
          failure ? { status: "delivery_failed" } : { status: "issued", delivery: "mocked" },
          c,
          [raw],
        );
        const once = await c.state();
        issuedState(c, before, once, raw, key);
        for (let retry = 0; retry < 2; retry++) {
          await responseIs(await call(c, key), { status: "already_processed" }, c, [raw]);
          expect(runtime.send).toHaveBeenCalledTimes(1);
          expect(await c.state()).toEqual(once);
        }
        const nextKey = randomUUID();
        const next = await call(c, nextKey);
        expect(runtime.send).toHaveBeenCalledTimes(2);
        const nextRaw = sentLink(c, 1);
        expect(nextRaw).not.toBe(raw);
        await responseIs(next, { status: "issued", delivery: "mocked" }, c, [raw, nextRaw]);
        const twice = await c.state();
        issuedState(c, once, twice, nextRaw, nextKey);
        await expect(
          consumeEmailToken(t.db, { token: raw, purpose: c.purpose, password: replacement }),
        ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
        expect(await c.state()).toEqual(twice);
        await responseIs(await call(c, key), { status: "already_processed" }, c, [raw, nextRaw]);
        expect(runtime.send).toHaveBeenCalledTimes(2);
        expect(await c.state()).toEqual(twice);
        await consumeEmailToken(t.db, {
          token: nextRaw,
          purpose: c.purpose,
          password: replacement,
        });
        const consumed = await c.state();
        expect(consumed.roles).toEqual(twice.roles);
        expect(consumed.operatorAudit).toEqual(twice.operatorAudit);
        expect(consumed.requests).toEqual(twice.requests);
        expect(consumed.tokens).toHaveLength(twice.tokens.length);
        for (const row of twice.tokens)
          expect(consumed.tokens.find((value) => value.id === row.id)).toEqual(
            row.consumedAt === null ? { ...row, consumedAt: expect.any(Date) } : row,
          );
        const oldAccount = twice.users.find((row) => row.id === c.adminUserId);
        expect(oldAccount).toBeDefined();
        expect(consumed.users.find((row) => row.id === c.adminUserId)).toEqual({
          ...oldAccount,
          passwordHash: expect.any(String),
          mustChangePassword: false,
          failedAttempts: 0,
          lockedUntil: null,
        });
        expect(consumed.users.find((row) => row.id === c.adminUserId)?.passwordHash).not.toBe(
          oldAccount?.passwordHash,
        );
        const completion = consumed.customerAudit.filter(
          (row) => !twice.customerAudit.some((old) => old.id === row.id),
        );
        expect(completion).toHaveLength(1);
        expect(completion[0]).toMatchObject({
          action: active ? "password.reset" : "account.invite.accept",
          actorUserId: c.adminUserId,
          targetId: c.adminUserId,
        });
        for (const secret of [raw, nextRaw, c.adminEmail, replacement])
          expect(JSON.stringify(completion)).not.toContain(secret);
        expect(consumed.users.find((row) => row.id === c.adminUserId)).toMatchObject({
          mustChangePassword: false,
        });
        const targetSessions = consumed.sessions.filter((row) => row.userId === c.adminUserId);
        expect(targetSessions).toHaveLength(active ? 1 : 0);
        expect(targetSessions.every((row) => row.endedAt instanceof Date)).toBe(true);
        await expect(
          consumeEmailToken(t.db, { token: nextRaw, purpose: c.purpose, password: PASSWORD }),
        ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
        expect(await c.state()).toEqual(consumed);
        await expect(
          login(t.db, { email: c.adminEmail, password: replacement }),
        ).resolves.toMatchObject({ token: expect.any(String) });
        for (const log of [console.error, console.warn, console.log])
          expect(log).not.toHaveBeenCalled();
      });
    }
  }

  test("Origin/쿠키/키/본문 경계 거부는 업무 상태를 바꾸거나 메일을 보내지 않는다", async () => {
    const c = await fixture(true);
    const before = await c.state();
    for (const item of [
      { key: randomUUID(), options: { origin: null }, status: 403 },
      { key: randomUUID(), options: { cookie: null }, status: 401 },
      { key: "bad-key", options: {}, status: 400 },
      {
        key: randomUUID(),
        options: { raw: JSON.stringify({ reason, token: "허용하지 않는 값" }) },
        status: 400,
      },
      { key: randomUUID(), options: { raw: '{"reason":"합성1","reason":"합성2"}' }, status: 400 },
    ]) {
      const response = await call(c, item.key, item.options);
      expect(response.status).toBe(item.status);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: "운영사 요청을 확인할 수 없습니다." });
      const serialized = text + JSON.stringify([...response.headers]);
      for (const secret of [
        c.adminEmail,
        reason,
        providerError,
        operatorToken,
        "허용하지 않는 값",
        "합성1",
        "합성2",
      ])
        expect(serialized).not.toContain(secret);
      expect(await c.state()).toEqual(before);
      expect(runtime.send).not.toHaveBeenCalled();
    }
    for (const log of [console.error, console.warn, console.log])
      expect(log).not.toHaveBeenCalled();
  });
});
