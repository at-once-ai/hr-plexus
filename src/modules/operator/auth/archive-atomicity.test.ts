import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import { tenants } from "@/db/tenants";
import { auditLogs, sessions, userRoles, users } from "@/modules/auth/schema";
import { changes, organizations, orgFacts } from "@/modules/core-hr/schema";
import { openTenant } from "@/modules/operator/tenants";
import { moduleSubscriptions } from "@/modules/subscription/schema";
import { PASSWORD } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { operatorActionRequests, operatorAudit, operatorSessions } from "./schema";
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
  // 합성 예외는 시험 DB에만 설치하고 제품 함수나 권한은 바꾸지 않는다.
  await t.db.execute(sql`
    create function p17_archive_fail() returns trigger language plpgsql as $$
    begin
      raise exception 'P17 archive synthetic failure: %', TG_TABLE_NAME using errcode = 'P0001';
    end $$
  `);
  await t.db.execute(sql`revoke all on function p17_archive_fail() from public`);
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
      name: `P17 합성 ${randomUUID()}`,
      adminEmail: `${randomUUID()}@archive.test`,
      timezone: "Asia/Seoul",
    },
    { now: initial },
  );
  const requestKey = randomUUID();
  // 실패 시 운영사 세션 갱신도 되돌아가는지 확인한다.
  now = new Date(now.getTime() + 1_000);
  const archive = () =>
    auth.archiveTenant(reauth.token, opened.tenantId, requestKey, "P17 합성 원자성 확인");
  const state = async () => ({
    tenant: await t.db.select().from(tenants).where(eq(tenants.id, opened.tenantId)),
    admins: await t.db.select().from(users).where(eq(users.tenantId, opened.tenantId)),
    sessions: await t.db.select().from(sessions).where(eq(sessions.tenantId, opened.tenantId)),
    subscriptions: await t.db
      .select()
      .from(moduleSubscriptions)
      .where(eq(moduleSubscriptions.tenantId, opened.tenantId)),
    roles: await t.db
      .select()
      .from(userRoles)
      .where(eq(userRoles.tenantId, opened.tenantId))
      .orderBy(userRoles.id),
    organizations: await t.db
      .select()
      .from(organizations)
      .where(eq(organizations.tenantId, opened.tenantId))
      .orderBy(organizations.id),
    orgFacts: await t.db
      .select()
      .from(orgFacts)
      .where(eq(orgFacts.tenantId, opened.tenantId))
      .orderBy(orgFacts.id),
    changes: await t.db
      .select()
      .from(changes)
      .where(eq(changes.tenantId, opened.tenantId))
      .orderBy(changes.id),
    audits: await t.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, opened.tenantId))
      .orderBy(auditLogs.id),
    operatorAudits: await t.db
      .select()
      .from(operatorAudit)
      .where(eq(operatorAudit.targetId, opened.tenantId)),
    requests: await t.db
      .select()
      .from(operatorActionRequests)
      .where(eq(operatorActionRequests.tenantId, opened.tenantId)),
    operatorSessions: await t.db
      .select({
        id: operatorSessions.id,
        lastSeenAt: operatorSessions.lastSeenAt,
        reauthenticatedAt: operatorSessions.reauthenticatedAt,
        expiresAt: operatorSessions.expiresAt,
        failures: operatorSessions.failures,
        generation: operatorSessions.generation,
      })
      .from(operatorSessions)
      .where(eq(operatorSessions.userId, created.userId))
      .orderBy(operatorSessions.id),
  });
  return { opened, archive, state };
}

const stages = [
  {
    name: "고객사 감사",
    table: "audit_logs",
    install: sql`create trigger p17_archive_failure before insert on audit_logs
      for each row when (NEW.action = 'tenant.archive') execute function p17_archive_fail()`,
    remove: sql`drop trigger p17_archive_failure on audit_logs`,
  },
  {
    name: "관리자 중지",
    table: "users",
    install: sql`create trigger p17_archive_failure before update on users
      for each row when (OLD.disabled_at is null and NEW.disabled_at is not null)
      execute function p17_archive_fail()`,
    remove: sql`drop trigger p17_archive_failure on users`,
  },
  {
    name: "고객사 보관",
    table: "tenants",
    install: sql`create trigger p17_archive_failure before update on tenants
      for each row when (OLD.archived_at is null and NEW.archived_at is not null)
      execute function p17_archive_fail()`,
    remove: sql`drop trigger p17_archive_failure on tenants`,
  },
  {
    name: "운영사 감사",
    table: "operator_audit",
    install: sql`create trigger p17_archive_failure before insert on operator_audit
      for each row when (NEW.action = 'operator.tenant.archive') execute function p17_archive_fail()`,
    remove: sql`drop trigger p17_archive_failure on operator_audit`,
  },
  {
    name: "멱등 기록",
    table: "operator_action_requests",
    install: sql`create trigger p17_archive_failure before insert on operator_action_requests
      for each row when (NEW.action = 'operator.tenant.archive') execute function p17_archive_fail()`,
    remove: sql`drop trigger p17_archive_failure on operator_action_requests`,
  },
];

describe("운영사 P17 정리 보관 저장 단계별 원자성", () => {
  for (const stage of stages) {
    test(`${stage.name} 실패는 전체 롤백되고 복구 후 같은 요청은 한 번만 성공한다`, async () => {
      const f = await fixture();
      const before = await f.state();
      expect(before.audits).toHaveLength(5);
      expect(before.tenant[0].archivedAt).toBeNull();
      expect(before.admins[0].disabledAt).toBeNull();
      expect(before.requests).toHaveLength(0);
      expect(before.operatorAudits).toHaveLength(0);
      await t.db.execute(stage.install);
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          await expect(f.archive()).rejects.toMatchObject({
            cause: { code: "P0001", message: `P17 archive synthetic failure: ${stage.table}` },
          });
          expect(await f.state()).toEqual(before);
        }
      } finally {
        await t.db.execute(stage.remove);
      }
      const result = await f.archive();
      expect(result).toMatchObject({ status: "archived", workId: expect.any(String) });
      const after = await f.state();
      expect(after.tenant[0].archivedAt).toBeInstanceOf(Date);
      expect(after.admins[0].disabledAt).toBeInstanceOf(Date);
      expect(after.audits).toEqual(expect.arrayContaining(before.audits));
      expect(after.audits).toHaveLength(6);
      expect(after.operatorAudits).toHaveLength(1);
      expect(after.requests).toHaveLength(1);
      const audit = after.operatorAudits[0];
      expect(result).toMatchObject({ workId: audit.id });
      expect(audit).toMatchObject({
        action: "operator.tenant.archive",
        targetId: f.opened.tenantId,
      });
      expect(after.audits.find((row) => row.action === "tenant.archive")).toMatchObject({
        targetType: "tenant",
        targetId: f.opened.tenantId,
        detail: { operator: true, operatorId: audit.actorId, operatorWorkId: audit.id },
      });
      expect(after.requests[0]).toMatchObject({
        actorId: audit.actorId,
        action: "operator.tenant.archive",
        result,
      });
      expect(after.sessions).toEqual(before.sessions);
      expect(after.subscriptions).toEqual(before.subscriptions);
      for (const key of ["roles", "organizations", "orgFacts", "changes"] as const)
        expect(after[key]).toEqual(before[key]);
      expect(await f.archive()).toEqual(result);
      expect(await f.state()).toEqual(after);
    });
  }
});
