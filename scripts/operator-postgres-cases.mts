import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { tenants } from "@/db/tenants";
import { consumeEmailToken } from "@/modules/auth";
import { auditLogs, sessions, users } from "@/modules/auth/schema";
import { headcountAsOf, withTenant } from "@/modules/core-hr";
import { organizations, orgFacts } from "@/modules/core-hr/schema";
import { OperatorAuthentication, openTenant } from "@/modules/operator";
import {
  operatorActionRequests,
  operatorRateLimits,
  operatorSessions,
  operatorUsers,
} from "@/modules/operator/auth/schema";
import { administerOperator, provisionOperator } from "@/modules/operator/commands";
import { creditUsages, moduleSubscriptions } from "@/modules/subscription/schema";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function operatorPostgresCases(db: Db, blockedRace: Race, coreTenantId: string) {
  const keys = operatorKeys({
    OPERATOR_ACTIVE_KEY_VERSION: "pg",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ pg: randomBytes(32).toString("base64") }),
  });
  const network = operatorNetworkConfig({
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  });
  const headers = () =>
    new Headers({
      "x-operator-proxy-token": network.proxyToken,
      "x-operator-client-ip": `2001:db8:${randomBytes(8).toString("hex").match(/.{4}/g)?.join(":")}::1`,
    });
  let now = new Date("2026-12-05T00:00:00Z");
  const options = { keys: () => keys, network, now: () => now };
  const auth = new OperatorAuthentication(db, options);
  const email = `${randomUUID()}@operator-pg.test`;
  const user = await provisionOperator(db, email, now);
  const h = headers();
  const password = "operator-pg-test-1234";
  const login = await auth.login({ email, password: user.temporaryPassword }, h);
  const setup = await auth.beginEnrollment(login.token, password, h);
  const secret = setup.secret;
  const code = () => new TOTP({ secret }).generate({ timestamp: now.getTime() });
  const enrolled = await auth.finishEnrollment(setup.token, code(), h);
  // 목록 함수는 운영사 인증 역할을 통해서만 최소 설정·구독 결과를 반환한다.
  const { rows: todayRows } = await db.execute(
    sql`select (now() at time zone 'Asia/Seoul')::date::text as today`,
  );
  const today = (todayRows[0] as { today: string }).today;
  const tenantIds = Array.from({ length: 52 }, () => randomUUID());
  await db.insert(tenants).values(
    tenantIds.map((id, i) => ({
      id,
      name: i === 0 ? "PG 합성 목록 대상" : `PG 합성 목록 ${i}`,
      timezone: "Asia/Seoul",
      createdAt: new Date("2025-01-01T00:00:00Z"),
    })),
  );
  await db.insert(moduleSubscriptions).values({
    tenantId: tenantIds[0],
    module: "hris",
    startDate: today,
    endDate: null,
    basis: "합성 검증",
  });
  const accountIds = [randomUUID(), randomUUID()];
  await db.insert(users).values([
    {
      id: accountIds[0],
      tenantId: tenantIds[0],
      email: `${accountIds[0]}@synthetic.test`,
      passwordHash: "synthetic-hash",
    },
    {
      id: accountIds[1],
      tenantId: tenantIds[0],
      email: `${accountIds[1]}@synthetic.test`,
      passwordHash: "synthetic-hash",
      disabledAt: new Date(),
    },
  ]);
  const thisMonth = `${today.slice(0, 7)}-01`;
  const previousMonthDate = new Date(`${thisMonth}T00:00:00Z`);
  previousMonthDate.setUTCMonth(previousMonthDate.getUTCMonth() - 1);
  const previousMonth = previousMonthDate.toISOString().slice(0, 10);
  const [use] = await db
    .insert(creditUsages)
    .values({
      tenantId: tenantIds[0],
      kind: "use",
      module: "hris",
      feature: "synthetic use",
      credits: 12,
      userId: accountIds[0],
      billingMonth: thisMonth,
    })
    .returning({ id: creditUsages.id });
  await db.insert(creditUsages).values([
    {
      tenantId: tenantIds[0],
      kind: "correction",
      module: "hris",
      feature: "synthetic correction",
      credits: -5,
      billingMonth: thisMonth,
      correctsId: use.id,
      reason: "synthetic reason must not be exposed",
    },
    {
      tenantId: tenantIds[0],
      kind: "use",
      module: "hris",
      feature: "synthetic prior month",
      credits: 100,
      userId: accountIds[0],
      billingMonth: previousMonth,
    },
  ]);
  const tenantPage = await auth.listTenants(enrolled.token, { page: 1 });
  assert.equal(tenantPage.items.length, 50);
  assert.ok(tenantPage.total >= 52);
  const pastEnd = await auth.listTenants(enrolled.token, { page: 2001 });
  assert.equal(pastEnd.items.length, 0);
  assert.equal(pastEnd.total, tenantPage.total);
  const matched = await auth.listTenants(enrolled.token, {
    search: "목록 대상",
    status: "active",
  });
  assert.equal(matched.items.length, 1);
  assert.equal(matched.items[0].tenantId, tenantIds[0]);
  assert.deepEqual(matched.items[0].modules, ["HRIS"]);
  assert.deepEqual(
    {
      headcount: matched.items[0].headcount,
      accounts: matched.items[0].accounts,
      creditsThisMonth: matched.items[0].creditsThisMonth,
    },
    { headcount: 0, accounts: 2, creditsThisMonth: 7 },
  );
  assert.ok(!JSON.stringify(matched).match(/email|empNo|employeeId|usage|audit|basis|password/i));
  const periods = await auth.listTenantSubscriptions(enrolled.token, tenantIds[0]);
  assert.equal(periods.length, 1);
  assert.deepEqual(periods[0], {
    id: periods[0].id,
    module: "hris",
    startDate: today,
    endDate: null,
    version: 1,
  });
  assert.ok(!JSON.stringify(periods).match(/basis|tenant|email|employee|user|credit/i));
  const { rows: ownerRows } = await db.execute(sql`
    select r.rolcanlogin, r.rolbypassrls, pg_get_userbyid(p.proowner) as owner,
      p.prosecdef as security_definer,
      has_column_privilege('operator_tenant_reader', 'tenants', 'id', 'select') as can_tenant_id,
      has_column_privilege('operator_tenant_reader', 'tenants', 'directory_public', 'select') as can_extra_tenant_column,
      has_table_privilege('operator_tenant_reader', 'employees', 'select') as can_employees
    from pg_roles r cross join pg_proc p
    where r.rolname = 'operator_tenant_reader' and p.proname = 'operator_list_tenants'
  `);
  assert.equal(ownerRows.length, 1);
  assert.deepEqual(ownerRows[0], {
    rolcanlogin: false,
    rolbypassrls: false,
    owner: "operator_tenant_reader",
    security_definer: true,
    can_tenant_id: true,
    can_extra_tenant_column: false,
    can_employees: false,
  });
  const { rows: metricsOwnerRows } = await db.execute(sql`
    select r.rolcanlogin, r.rolbypassrls, pg_get_userbyid(p.proowner) as owner,
      p.prosecdef as security_definer,
      has_column_privilege('operator_tenant_metrics_owner', 'emp_facts', 'employee_id', 'select') as can_fact_key,
      has_column_privilege('operator_tenant_reader', 'emp_facts', 'employee_id', 'select') as reader_can_fact_key,
      has_column_privilege('operator_tenant_metrics_owner', 'users', 'email', 'select') as can_user_email,
      has_column_privilege('operator_tenant_metrics_owner', 'credit_usages', 'reason', 'select') as can_credit_reason
    from pg_roles r cross join pg_proc p
    where r.rolname = 'operator_tenant_metrics_owner' and p.proname = 'operator_tenant_metrics'
  `);
  assert.equal(metricsOwnerRows.length, 1);
  assert.deepEqual(metricsOwnerRows[0], {
    rolcanlogin: false,
    rolbypassrls: false,
    owner: "operator_tenant_metrics_owner",
    security_definer: true,
    can_fact_key: true,
    reader_can_fact_key: false,
    can_user_email: false,
    can_credit_reason: false,
  });
  const { rows: subscriptionOwnerRows } = await db.execute(sql`
    select r.rolcanlogin, r.rolbypassrls, pg_get_userbyid(p.proowner) as owner,
      p.prosecdef as security_definer,
      has_column_privilege('operator_subscription_reader', 'module_subscriptions', 'start_date', 'select') as can_start_date,
      has_column_privilege('operator_subscription_reader', 'module_subscriptions', 'basis', 'select') as can_basis,
      has_table_privilege('operator_auth', 'module_subscriptions', 'select') as auth_can_read_table,
      has_function_privilege('operator_auth', 'operator_tenant_subscriptions(uuid)', 'execute') as auth_can_call
    from pg_roles r cross join pg_proc p
    where r.rolname = 'operator_subscription_reader' and p.proname = 'operator_tenant_subscriptions'
  `);
  assert.equal(subscriptionOwnerRows.length, 1);
  assert.deepEqual(subscriptionOwnerRows[0], {
    rolcanlogin: false,
    rolbypassrls: false,
    owner: "operator_subscription_reader",
    security_definer: true,
    can_start_date: true,
    can_basis: false,
    auth_can_read_table: false,
    auth_can_call: true,
  });
  const { rows: creditOwnerRows } = await db.execute(sql`
    select r.rolcanlogin, r.rolbypassrls, pg_get_userbyid(p.proowner) as owner,
      p.prosecdef as security_definer,
      has_column_privilege('operator_credit_reader', 'credit_usages', 'feature', 'select') as can_feature,
      has_column_privilege('operator_credit_reader', 'credit_usages', 'reason', 'select') as can_reason,
      has_column_privilege('operator_credit_reader', 'credit_usages', 'user_id', 'select') as can_user_id,
      has_table_privilege('operator_auth', 'credit_usages', 'select') as auth_can_read_table,
      has_function_privilege('operator_auth', p.oid, 'execute') as auth_can_call,
      p.proname as function_name
    from pg_roles r cross join pg_proc p
    where r.rolname = 'operator_credit_reader'
      and p.proname in ('operator_tenant_credit_months', 'operator_tenant_credit_entries')
    order by p.proname
  `);
  assert.equal(creditOwnerRows.length, 2);
  for (const row of creditOwnerRows) {
    assert.deepEqual(row, {
      rolcanlogin: false,
      rolbypassrls: false,
      owner: "operator_credit_reader",
      security_definer: true,
      can_feature: false,
      can_reason: false,
      can_user_id: false,
      auth_can_read_table: false,
      auth_can_call: true,
      function_name: row.function_name,
    });
  }
  const { rows: archiveOwnerRows } = await db.execute(sql`
    select r.rolcanlogin, r.rolbypassrls, pg_get_userbyid(p.proowner) as owner,
      p.prosecdef as security_definer,
      exists (
        select 1 from unnest(coalesce(p.proconfig, array[]::text[])) cfg
        where cfg like 'row_security=%'
      ) as has_row_security_override
    from pg_roles r cross join pg_proc p
    where r.rolname = 'operator_archive_check_owner'
      and p.proname = 'operator_tenant_has_nonbootstrap_rows'
  `);
  assert.equal(archiveOwnerRows.length, 1);
  assert.deepEqual(archiveOwnerRows[0], {
    rolcanlogin: false,
    rolbypassrls: false,
    owner: "operator_archive_check_owner",
    security_definer: true,
    has_row_security_override: false,
  });
  const { rows: activeMemberships } = await db.execute(sql`
    select r.rolname
    from pg_roles r
    join pg_auth_members m on m.member = r.oid or (m.roleid = r.oid and (m.inherit_option or m.set_option))
    where r.rolname in (
      'operator_tenant_reader',
      'operator_tenant_metrics_owner',
      'operator_subscription_reader',
      'operator_credit_reader',
      'operator_archive_check_owner'
    )
  `);
  assert.deepEqual(activeMemberships, []);
  const { rows: rowSecurityOffFns } = await db.execute(sql`
    select p.proname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and exists (
        select 1 from unnest(coalesce(p.proconfig, array[]::text[])) cfg
        where cfg like 'row_security=%'
      )
  `);
  assert.deepEqual(rowSecurityOffFns, []);
  const { rows: publicPolicies } = await db.execute(sql`
    select c.relname, p.polname
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and p.polroles = array[0::oid]
  `);
  assert.deepEqual(publicPolicies, []);
  const { rows: archiveGapTables } = await db.execute(sql`
    with archive_targets as (
      select c.oid as relid, c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relkind in ('r', 'p')
        and c.relrowsecurity
        and c.relname not in (
          'tenants', 'users', 'user_roles', 'sessions', 'auth_email_tokens',
          'module_subscriptions', 'organizations', 'org_facts', 'changes',
          'audit_logs', 'credit_usages', 'operator_action_requests'
        )
        and exists (
          select 1 from pg_attribute a
          where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
        )
    ), archive_role as (
      select oid from pg_roles where rolname = 'operator_archive_check_owner'
    )
    select t.relname
    from archive_targets t
    cross join archive_role ar
    where not has_column_privilege(ar.oid, t.relid, 'tenant_id', 'SELECT')
       or not exists (
         select 1 from pg_policy p
         where p.polrelid = t.relid
           and p.polpermissive
           and p.polcmd in ('r', '*')
           and ar.oid = any(p.polroles)
       )
       or exists (
         select 1 from pg_policy p
         where p.polrelid = t.relid
           and not p.polpermissive
           and p.polcmd in ('r', '*')
           and (ar.oid = any(p.polroles) or p.polroles = array[0::oid])
       )
  `);
  assert.deepEqual(archiveGapTables, []);
  const subscriptionEmail = `${randomUUID()}@operator-pg.test`;
  const subscriptionUser = await provisionOperator(db, subscriptionEmail, now);
  const subscriptionHeaders = headers();
  const subscriptionLogin = await auth.login(
    { email: subscriptionEmail, password: subscriptionUser.temporaryPassword },
    subscriptionHeaders,
  );
  const subscriptionSetup = await auth.beginEnrollment(
    subscriptionLogin.token,
    "operator-subscription-test-1234",
    subscriptionHeaders,
  );
  const subscriptionCode = () =>
    new TOTP({ secret: subscriptionSetup.secret }).generate({ timestamp: now.getTime() });
  const subscriptionEnrolled = await auth.finishEnrollment(
    subscriptionSetup.token,
    subscriptionCode(),
    subscriptionHeaders,
  );
  now = new Date(now.getTime() + 30_000);
  const reauthenticated = await auth.reauthenticate(
    subscriptionEnrolled.token,
    "operator-subscription-test-1234",
    subscriptionCode(),
    subscriptionHeaders,
  );
  const creditList = await auth.listTenantCredits(
    reauthenticated.token,
    tenantIds[0],
    thisMonth.slice(0, 7),
  );
  assert.equal(creditList.items.length, 2);
  assert.equal(
    creditList.items.some((entry) => entry.feature === "기타 기능"),
    true,
  );
  assert.equal(JSON.stringify(creditList).includes("synthetic reason must not be exposed"), false);
  assert.equal(JSON.stringify(creditList).includes(accountIds[0]), false);
  const correctedCredit = await auth.correctTenantCredit(
    reauthenticated.token,
    tenantIds[0],
    randomUUID(),
    { usageId: use.id, credits: 2, expectedRemaining: 7, reason: "합성 운영사 크레딧 정정" },
  );
  assert.ok(correctedCredit.id);
  const simultaneousCorrections = await Promise.allSettled([
    auth.correctTenantCredit(reauthenticated.token, tenantIds[0], randomUUID(), {
      usageId: use.id,
      credits: 1,
      expectedRemaining: 5,
      reason: "합성 동시 크레딧 정정 A",
    }),
    auth.correctTenantCredit(reauthenticated.token, tenantIds[0], randomUUID(), {
      usageId: use.id,
      credits: 1,
      expectedRemaining: 5,
      reason: "합성 동시 크레딧 정정 B",
    }),
  ]);
  assert.equal(simultaneousCorrections.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(simultaneousCorrections.filter((result) => result.status === "rejected").length, 1);
  const correctedList = await auth.listTenantCredits(
    reauthenticated.token,
    tenantIds[0],
    thisMonth.slice(0, 7),
  );
  assert.equal(correctedList.months.find((row) => row.module === "hris")?.total, 4);
  const requestKey = randomUUID();
  const startInput = {
    module: "hris",
    startDate: today,
    basis: "합성 운영사 계약 참조",
    expectedVersion: 0,
  };
  const started = await auth.startTenantSubscription(
    reauthenticated.token,
    tenantIds[2],
    requestKey,
    startInput,
  );
  assert.deepEqual(
    await auth.startTenantSubscription(reauthenticated.token, tenantIds[2], requestKey, startInput),
    started,
    "같은 요청 키 재시도는 기존 결과만 반환해야 한다.",
  );
  const changed = await auth.changeTenantSubscriptionEndDate(
    reauthenticated.token,
    tenantIds[2],
    randomUUID(),
    {
      subscriptionId: started.id,
      endDate: today,
      reason: "합성 연장 확인",
      expectedVersion: 1,
    },
  );
  assert.deepEqual(changed, { ok: true });
  const tomorrowDate = new Date(`${today}T00:00:00Z`);
  tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
  const reservation = await auth.startTenantSubscription(
    reauthenticated.token,
    tenantIds[3],
    randomUUID(),
    {
      module: "attendance",
      startDate: tomorrowDate.toISOString().slice(0, 10),
      basis: "합성 예약 참조",
      expectedVersion: 0,
    },
  );
  assert.deepEqual(
    await auth.cancelTenantSubscriptionReservation(
      reauthenticated.token,
      tenantIds[3],
      randomUUID(),
      { subscriptionId: reservation.id, reason: "합성 취소", expectedVersion: 1 },
    ),
    { ok: true },
  );
  now = new Date(now.getTime() + 30_000);
  const passwordResetReauth = await auth.reauthenticate(
    reauthenticated.token,
    "operator-subscription-test-1234",
    subscriptionCode(),
    subscriptionHeaders,
  );
  const initialTenantName = `PG 합성 첫 관리자 ${randomUUID()}`;
  const opened = await openTenant(db, {
    name: initialTenantName,
    adminEmail: `${randomUUID()}@first-admin.synthetic.test`,
    timezone: "Asia/Seoul",
    confirmDuplicateName: true,
  });
  const customerSessionId = randomUUID();
  await withTenant(db, opened.tenantId, (tx) =>
    tx.insert(sessions).values({
      id: customerSessionId,
      userId: opened.adminUserId,
      tokenHash: "b".repeat(64),
      createdAt: now,
      lastSeenAt: now,
    }),
  );
  const resetKey = randomUUID();
  const resetReason = "합성 PostgreSQL 재발급 시험";
  const issued = await auth.resetTenantFirstAdminPassword(
    passwordResetReauth.token,
    opened.tenantId,
    resetKey,
    resetReason,
  );
  assert.equal(issued.status, "issued");
  if (issued.status !== "issued") throw new Error("첫 관리자 이메일 링크 시험 실패");
  assert.match(issued.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(issued.purpose, "invite");
  const replay = await auth.resetTenantFirstAdminPassword(
    passwordResetReauth.token,
    opened.tenantId,
    resetKey,
    resetReason,
  );
  assert.deepEqual(replay, { status: "already_processed" });
  const [resetUser] = await db.select().from(users).where(eq(users.id, opened.adminUserId));
  assert.equal(resetUser.mustChangePassword, true);
  assert.notEqual(resetUser.passwordHash, issued.token);
  const [endedCustomerSession] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, customerSessionId));
  assert.equal(endedCustomerSession.endedAt, null);
  const [resetLog] = await db
    .select()
    .from(auditLogs)
    .where(
      sql`${auditLogs.tenantId} = ${opened.tenantId} and ${auditLogs.action} = 'account.invite.send' and ${auditLogs.detail}->>'reason' = ${resetReason}`,
    );
  assert.ok(resetLog);
  assert.equal(JSON.stringify(resetLog).includes(opened.adminEmail), false);
  const [resetRequest] = await db
    .select()
    .from(operatorActionRequests)
    .where(eq(operatorActionRequests.requestKey, resetKey));
  assert.deepEqual(resetRequest.result, { status: "already_processed" });
  assert.equal(JSON.stringify(resetRequest).includes(issued.token), false);
  const [tokenRecord] = await db
    .execute(
      sql`select token_hash from auth_email_tokens where user_id = ${opened.adminUserId} and purpose = 'invite' order by created_at desc limit 1`,
    )
    .then((result) => result.rows as { token_hash: string }[]);
  assert.notEqual(tokenRecord.token_hash, issued.token);
  assert.match(tokenRecord.token_hash, /^[a-f0-9]{64}$/);
  await consumeEmailToken(db, {
    token: issued.token,
    purpose: "invite",
    password: "first-admin-password-77",
  });
  const [endedAfterUse] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, customerSessionId));
  assert.ok(endedAfterUse.endedAt);
  const duplicateName = `PG 합성 중복 표시 ${randomUUID()}`;
  await db.insert(tenants).values({
    id: randomUUID(),
    name: duplicateName,
    timezone: "Asia/Seoul",
  });
  const renameInput = {
    name: duplicateName,
    reason: "합성 이름 변경 검증",
    expectedVersion: 1,
    confirmDuplicateName: false,
  };
  await assert.rejects(
    auth.renameTenant(passwordResetReauth.token, opened.tenantId, randomUUID(), renameInput),
    (error: unknown) =>
      (error as { message?: string }).message?.includes("동명이인임을 확인") === true,
  );
  const renamed = await auth.renameTenant(
    passwordResetReauth.token,
    opened.tenantId,
    randomUUID(),
    { ...renameInput, confirmDuplicateName: true },
  );
  assert.deepEqual(renamed, { name: duplicateName, version: 2, duplicateNameCount: 1 });
  const [renamedTenant] = await db.select().from(tenants).where(eq(tenants.id, opened.tenantId));
  assert.equal(renamedTenant.nameVersion, 2);
  const [renamedRoot] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.tenantId, opened.tenantId));
  const [rootNameFact] = await db
    .select()
    .from(orgFacts)
    .where(and(eq(orgFacts.orgId, renamedRoot.id), eq(orgFacts.dimension, "name")));
  assert.equal(rootNameFact.textValue, initialTenantName);
  const renamedListing = await auth.listTenants(passwordResetReauth.token, {
    search: opened.tenantId,
  });
  assert.equal(renamedListing.items[0].nameVersion, 2);
  assert.equal(renamedListing.items[0].name, duplicateName);
  const archiveName = `PG 합성 정리 보관 ${randomUUID()}`;
  const archiveTarget = await openTenant(db, {
    name: archiveName,
    adminEmail: `${randomUUID()}@archive.synthetic.test`,
    timezone: "Asia/Seoul",
    confirmDuplicateName: true,
  });
  const archivedResult = await auth.archiveTenant(
    passwordResetReauth.token,
    archiveTarget.tenantId,
    randomUUID(),
    "합성 PostgreSQL 정리 보관 확인",
  );
  assert.equal(archivedResult.status, "archived");
  const archivedList = await auth.listTenants(passwordResetReauth.token, {
    search: archiveTarget.tenantId,
    status: "archived",
  });
  assert.equal(archivedList.items.length, 1);
  assert.equal(archivedList.items[0].status, "archived");
  const { rows: archivedLoginLookup } = await db.execute(
    sql`select * from auth_find_user(${archiveTarget.adminEmail})`,
  );
  assert.equal(archivedLoginLookup.length, 0);
  await assert.rejects(
    auth.archiveTenant(
      passwordResetReauth.token,
      tenantIds[3],
      randomUUID(),
      "구독 이력으로 인한 보관 거부 합성 시험",
    ),
    (error: unknown) =>
      (error as { message?: string }).message?.includes("초기 흔적만 확인") === true ||
      (error as { message?: string }).message?.includes("기존 운영사 변경 이력") === true,
  );
  const coreTenantCount = await withTenant(db, coreTenantId, async (tx) =>
    headcountAsOf(tx, today),
  );
  assert.equal(coreTenantCount, 11, "휴직 포함·퇴사 제외 headcount는 11이어야 한다.");
  const coreTenantListing = await auth.listTenants(enrolled.token, { search: coreTenantId });
  assert.equal(coreTenantListing.items.length, 1);
  assert.equal(coreTenantListing.items[0].headcount, coreTenantCount);
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_auth`);
      await tx.execute(sql`select * from tenants`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_auth`);
      await tx.execute(sql`select * from module_subscriptions`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_user`);
      await tx.execute(sql`select * from operator_tenant_subscriptions(${tenantIds[0]}::uuid)`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_auth`);
      await tx.execute(sql`select reason from credit_usages`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_user`);
      await tx.execute(sql`select * from operator_list_tenants('', 'all', 0, 50)`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );
  const onlyOne = (results: PromiseSettledResult<unknown>[]) => {
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  };

  // 같은 코드·서로 다른 도전의 경쟁: 사용자 행 잠금으로 구간을 한 번만 소비한다.
  const first = await auth.login({ email, password }, h);
  const second = await auth.login({ email, password }, h);
  now = new Date(now.getTime() + 30_000);
  onlyOne(
    await Promise.allSettled([
      auth.completeLogin(first.token, code(), h),
      auth.completeLogin(second.token, code(), h),
    ]),
  );

  // 보호된 업무 세션의 사용자 잠금을 잡고 복구코드 경쟁의 실제 대기를 확인한다.
  const recoveryA = await auth.login({ email, password }, h);
  const recoveryB = await auth.login({ email, password }, h);
  const observed = (mark: (tx: Tx) => Promise<void>) =>
    ({
      transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
        db.transaction(async (tx) => {
          await mark(tx);
          return fn(tx);
        }),
    }) as Db;
  const recovery = await blockedRace(
    async (ready, gate) =>
      auth.withSession(enrolled.token, async () => {
        ready();
        await gate;
      }),
    (mark) =>
      new OperatorAuthentication(observed(mark), options).recover(
        recoveryA.token,
        enrolled.recoveryCodes[0],
        h,
      ),
  );
  assert.ok(recovery.every((r) => r.status === "fulfilled"));
  await assert.rejects(auth.recover(recoveryB.token, enrolled.recoveryCodes[0], h));
  await assert.rejects(auth.withSession(enrolled.token, async () => true));

  // 복구 직후 중지/등록 완료가 경쟁하면 사용자 잠금 뒤 현재 상태를 다시 확인한다.
  const recoveryResult = recovery[1];
  assert.equal(recoveryResult.status, "fulfilled");
  if (recoveryResult.status !== "fulfilled") throw new Error("복구 시험 실패");
  const pendingToken = (recoveryResult.value as { token: string }).token;
  const pending = await auth.beginEnrollment(pendingToken, null, h);
  const pendingCode = new TOTP({ secret: pending.secret }).generate({ timestamp: now.getTime() });
  const disableRace = await blockedRace(
    (ready, gate) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_auth`);
        await tx
          .select()
          .from(operatorUsers)
          .where(eq(operatorUsers.id, user.userId))
          .for("update");
        await tx
          .update(operatorUsers)
          .set({ disabledAt: now, generation: sql`${operatorUsers.generation} + 1` })
          .where(eq(operatorUsers.id, user.userId));
        await tx.delete(operatorSessions).where(eq(operatorSessions.userId, user.userId));
        ready();
        await gate;
      }),
    (mark) =>
      new OperatorAuthentication(observed(mark), options).finishEnrollment(
        pendingToken,
        pendingCode,
        h,
      ),
  );
  assert.equal(disableRace[0].status, "fulfilled");
  assert.equal(disableRace[1].status, "rejected");
  await assert.rejects(administerOperator(db, user.userId, "recover", now));

  // 같은 IP의 서로 다른 계정 요청20개 한도를 병렬 트랜잭션에서 보장한다.
  const many = await provisionOperator(db, `${randomUUID()}@operator-pg.test`, now);
  const [manyUser] = await db.select().from(operatorUsers).where(eq(operatorUsers.id, many.userId));
  const shared = headers();
  const requests = await Promise.allSettled(
    Array.from({ length: 21 }, () =>
      auth.login({ email: manyUser.email, password: many.temporaryPassword }, shared),
    ),
  );
  assert.equal(requests.filter((r) => r.status === "fulfilled").length, 20);
  assert.equal(requests.filter((r) => r.status === "rejected").length, 1);
  const rates = await db.select().from(operatorRateLimits);
  assert.ok(rates.some((r) => r.attempts === 21));

  // 고객용 역할과 운영사 인증 역할이 서로의 데이터에 직접 접근하지 못한다.
  for (const query of [
    sql`select * from operator_users`,
    sql`select * from operator_sessions`,
    sql`select * from operator_audit`,
    sql`select * from operator_recovery_codes`,
  ]) {
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role app_user`);
        await tx.execute(query);
      }),
      (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
    );
  }
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_auth`);
      await tx.execute(sql`select * from employees`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );
  // 잠금 대기 도중 미활동/절대/재인증 기한을 넘으면 새 업무를 허용하지 않는다.
  for (const lockTarget of ["user", "session"] as const) {
    for (const boundary of ["idle", "absolute", "reauth"] as const) {
      const accountEmail = `${randomUUID()}@operator-pg.test`;
      const person = await provisionOperator(db, accountEmail, now);
      const requestHeaders = headers();
      const stage = await auth.login(
        { email: accountEmail, password: person.temporaryPassword },
        requestHeaders,
      );
      const registration = await auth.beginEnrollment(stage.token, password, requestHeaders);
      const generate = () =>
        new TOTP({ secret: registration.secret }).generate({ timestamp: now.getTime() });
      let session = await auth.finishEnrollment(registration.token, generate(), requestHeaders);
      if (boundary === "reauth") {
        now = new Date(now.getTime() + 30_000);
        const renewed = await auth.reauthenticate(
          session.token,
          password,
          generate(),
          requestHeaders,
        );
        session = { ...session, token: renewed.token };
      }
      const start = now;
      if (boundary === "absolute") {
        // 절대 기한을 단독으로 시험하도록 마지막 활동은 충분히 최근으로 둔다.
        now = new Date(start.getTime() + 8 * 60 * 60_000 - 30_000);
        await db
          .update(operatorSessions)
          .set({ lastSeenAt: now })
          .where(eq(operatorSessions.userId, person.userId));
      }
      let executed = false;
      const advance = () => {
        now = new Date(
          start.getTime() +
            (boundary === "idle"
              ? 15 * 60_000
              : boundary === "absolute"
                ? 8 * 60 * 60_000
                : 5 * 60_000),
        );
      };
      const race = await blockedRace(
        (ready, gate) =>
          lockTarget === "user"
            ? auth.withSession(session.token, async () => {
                ready();
                await gate;
                advance();
              })
            : db.transaction(async (tx) => {
                await tx.execute(sql`set local role operator_auth`);
                await tx
                  .select()
                  .from(operatorSessions)
                  .where(eq(operatorSessions.userId, person.userId))
                  .for("update");
                ready();
                await gate;
                advance();
              }),
        (mark) =>
          new OperatorAuthentication(observed(mark), options).withSession(
            session.token,
            async () => {
              executed = true;
            },
            boundary === "reauth",
          ),
      );
      assert.equal(race[0].status, "fulfilled");
      assert.equal(race[1].status, "rejected");
      assert.equal(executed, false);
    }
  }
  console.log(
    "실제 PostgreSQL 운영사 인증·D4~D8 경계20종 통과(TOTP 중복·복구/중지 잠금·IP 병렬 제한·역할 격리·목록/구독·멱등·크레딧 최소권한/잔여량 동시정정·첫 관리자 재발급·표시 이름·정리 보관/로그인 차단)",
  );
}
