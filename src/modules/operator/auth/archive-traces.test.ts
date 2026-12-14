import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import { tenants } from "@/db/tenants";
import { login, setDirectoryPublic, withContext, withUser } from "@/modules/auth";
import { auditLogs, sessions, users } from "@/modules/auth/schema";
import { openTenant } from "@/modules/operator/tenants";
import { cancelReservation, startSubscription } from "@/modules/subscription";
import { moduleSubscriptions } from "@/modules/subscription/schema";
import { PASSWORD } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { operatorActionRequests, operatorAudit } from "./schema";
import { OperatorAuthentication, provisionOperator } from "./service";

let t: Awaited<ReturnType<typeof createTestDb>>;
const initial = new Date("2026-12-14T00:00:00Z");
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

async function fixture() {
  let now = new Date(initial);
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
  const opened = await openTenant(
    t.db,
    {
      name: `P13 합성 ${randomUUID()}`,
      adminEmail: `${randomUUID()}@archive.test`,
      timezone: "Asia/Seoul",
    },
    { now: initial },
  );
  const requestKey = randomUUID();
  const archive = () =>
    auth.archiveTenant(reauth.token, opened.tenantId, requestKey, "합성 잘못 개통 점검");
  const state = async () => ({
    tenant: await t.db.select().from(tenants).where(eq(tenants.id, opened.tenantId)),
    admins: await t.db.select().from(users).where(eq(users.tenantId, opened.tenantId)),
    sessions: await t.db.select().from(sessions).where(eq(sessions.tenantId, opened.tenantId)),
    subscriptions: await t.db
      .select()
      .from(moduleSubscriptions)
      .where(eq(moduleSubscriptions.tenantId, opened.tenantId)),
    audits: await t.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, opened.tenantId))
      .orderBy(auditLogs.id),
    operatorAudits: await t.db
      .select()
      .from(operatorAudit)
      .where(eq(operatorAudit.targetId, opened.tenantId))
      .orderBy(operatorAudit.id),
    requests: await t.db
      .select()
      .from(operatorActionRequests)
      .where(eq(operatorActionRequests.tenantId, opened.tenantId)),
  });
  return { opened, archive, state };
}

describe("운영사 P13 사용 흔적별 정리 보관 거부", () => {
  test("개통 초기 흔적만 있는 대조군은 보관·관리자 중지·감사·멱등을 함께 남긴다", async () => {
    const f = await fixture();
    const before = await f.state();
    expect(before.audits).toHaveLength(5);
    expect(before.tenant[0].archivedAt).toBeNull();
    expect(before.admins[0].disabledAt).toBeNull();
    expect(before.requests).toHaveLength(0);
    const result = await f.archive();
    expect(result).toMatchObject({ status: "archived", workId: expect.any(String) });
    const after = await f.state();
    expect(after.tenant[0].archivedAt).toBeInstanceOf(Date);
    expect(after.admins[0].disabledAt).toBeInstanceOf(Date);
    expect(after.audits).toEqual(expect.arrayContaining(before.audits));
    expect(after.audits).toHaveLength(6);
    expect(after.operatorAudits).toHaveLength(1);
    expect(after.requests).toHaveLength(1);
    const workId = after.operatorAudits[0].id;
    expect(result).toMatchObject({ workId });
    expect(after.operatorAudits[0]).toMatchObject({
      action: "operator.tenant.archive",
      targetId: f.opened.tenantId,
    });
    expect(after.audits.find((row) => row.action === "tenant.archive")).toMatchObject({
      targetType: "tenant",
      targetId: f.opened.tenantId,
      detail: {
        operator: true,
        operatorId: after.operatorAudits[0].actorId,
        operatorWorkId: workId,
      },
    });
    expect(after.requests[0]).toMatchObject({
      actorId: after.operatorAudits[0].actorId,
      action: "operator.tenant.archive",
      result,
    });
    expect(after.sessions).toEqual(before.sessions);
    expect(after.subscriptions).toEqual(before.subscriptions);
    expect(await f.archive()).toEqual(result);
    expect(await f.state()).toEqual(after);
  });

  for (const trace of ["login.fail", "subscription.cancel", "settings.directory_public"] as const) {
    test(`${trace}: 실제 사용 흔적을 보존하며 같은 요청 재시도도 보관을 거부한다`, async () => {
      const f = await fixture();
      const pristine = await f.state();
      expect(pristine.audits).toHaveLength(5);
      if (trace === "login.fail") {
        await expect(
          login(
            t.db,
            { email: f.opened.adminEmail, password: "wrong-password-1234" },
            { now: initial },
          ),
        ).rejects.toMatchObject({ code: "LOGIN_FAILED" });
      } else if (trace === "subscription.cancel") {
        await withContext(
          t.db,
          f.opened.tenantId,
          { kind: "system" },
          async (tx) => {
            const reserved = await startSubscription(tx, {
              module: "hris",
              startDate: "2027-01-01",
              basis: "합성 미래 예약",
            });
            await cancelReservation(tx, { subscriptionId: reserved.id, reason: "합성 예약 취소" });
          },
          { now: initial },
        );
      } else {
        await withUser(
          t.db,
          { tenantId: f.opened.tenantId, userId: f.opened.adminUserId },
          (tx) => setDirectoryPublic(tx, !pristine.tenant[0].directoryPublic),
          { now: initial },
        );
      }
      const used = await f.state();
      expect(used.audits.filter((row) => row.action === trace)).toHaveLength(1);
      expect(used.audits).toEqual(expect.arrayContaining(pristine.audits));
      expect(used.subscriptions).toHaveLength(0);
      expect(used.sessions).toHaveLength(0);
      expect(used.tenant[0].archivedAt).toBeNull();
      expect(used.admins[0].disabledAt).toBeNull();
      expect(used.requests).toHaveLength(0);
      expect(used.operatorAudits).toHaveLength(0);
      if (trace === "login.fail") expect(used.admins[0].failedAttempts).toBe(1);
      if (trace === "subscription.cancel")
        expect(used.audits.some((row) => row.action === "subscription.start")).toBe(true);
      if (trace === "settings.directory_public")
        expect(used.tenant[0].directoryPublic).toBe(!pristine.tenant[0].directoryPublic);
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(f.archive()).rejects.toThrow("초기 흔적만 확인되어야");
        expect(await f.state()).toEqual(used);
      }
    });
  }
});
