// Amazon RDS for PostgreSQL 18 비슈퍼유저(rds_superuser: NOSUPERUSER NOBYPASSRLS CREATEROLE) 호환 검증.
// 1) 비슈퍼유저 마스터 계정(rds_sim_master)으로 빈 DB에 0000~0056 전체 마이그레이션을 최초 적용한다.
// 2) 마스터 계정과 최소 권한 런타임 로그인 계정(rds_app_runtime) 모두에서 checkProdDb(6항목)를 통과한다.
// 3) 최소 권한 런타임 계정으로 실제 앱 핵심 경로(login·getSession·consumeEmailToken·ContractExternal·verifyCertificate·
//    withTenantSystemSession 쓰기·고객사 RLS·운영사 조회 함수 7종·0028~0055 표 포함 보관 검사·NULL/타사 42501)를 전수 검증한다.
// 4) 비슈퍼유저 계정에서 0055→0056 업그레이드(잔존 row_security=off·PUBLIC 정책 정리) 경로를 검증한다.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { TOTP } from "otpauth";
import pg from "pg";
import { operatorKeys, operatorNetworkConfig, postgresTestUrl } from "@/config/env";
import type { AppDbHandle, Db } from "@/db/client";
import { MIGRATIONS_FOLDER } from "@/db/migrate";
import { checkProdDb } from "@/lib/prod-preflight";
import { CareerIntake, purgeUnconfirmedApplications } from "@/modules/ats";
import { consumeEmailToken, getSession, login, withContext } from "@/modules/auth";
import { employees } from "@/modules/core-hr/schema";
import { ContractExternal } from "@/modules/econtract";
import { verifyCertificate } from "@/modules/hris/certificates";
import { OperatorAuthentication, openTenant } from "@/modules/operator";
import { provisionOperator } from "@/modules/operator/commands";
import { recordCreditUsage, startSubscription } from "@/modules/subscription";
import { listPublishedAnnouncements } from "@/modules/support";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";

const APP_ROLES = [
  "app_user",
  "operator_auth",
  "operator_tenant_reader",
  "operator_tenant_metrics_owner",
  "operator_subscription_reader",
  "operator_credit_reader",
  "operator_archive_check_owner",
] as const;

function baseConnectionTarget(): { host: string; port: number } {
  const url = new URL(postgresTestUrl());
  const rawHost = url.hostname;
  const host =
    rawHost.startsWith("[") && rawHost.endsWith("]")
      ? rawHost.slice(1, -1)
      : rawHost || "127.0.0.1";
  const port = url.port ? Number(url.port) : 5432;
  return { host, port };
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export async function rdsCompatPostgresCases(adminPool: pg.Pool) {
  const existing = await adminPool.query<{ rolname: string }>(
    `select rolname from pg_roles where rolname = any($1::text[])`,
    [APP_ROLES],
  );
  assert.equal(
    existing.rows.length,
    0,
    `RDS 비슈퍼유저 최초 부트스트랩 검증은 앱 역할이 없는 초기 클러스터에서 실행되어야 합니다(기존 역할: ${existing.rows.map((r) => r.rolname).join(", ")})`,
  );

  const suffix = randomBytes(4).toString("hex");
  const masterRole = `rds_sim_master_${suffix}`;
  const runtimeRole = `rds_app_runtime_${suffix}`;
  const rdsDbName = `hr_rds_compat_${suffix}`;
  const masterPassword = randomBytes(18).toString("hex");
  const runtimePassword = randomBytes(18).toString("hex");
  const { host, port } = baseConnectionTarget();

  let masterPool: pg.Pool | null = null;
  let runtimePool: pg.Pool | null = null;

  try {
    await adminPool.query(
      `CREATE ROLE ${masterRole} LOGIN PASSWORD ${sqlLiteral(masterPassword)} NOSUPERUSER CREATEDB CREATEROLE INHERIT NOREPLICATION NOBYPASSRLS`,
    );
    await adminPool.query(
      `CREATE ROLE ${runtimeRole} LOGIN PASSWORD ${sqlLiteral(runtimePassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
    );
    await adminPool.query(`CREATE DATABASE ${rdsDbName} OWNER ${masterRole}`);

    masterPool = new pg.Pool({
      host,
      port,
      database: rdsDbName,
      user: masterRole,
      password: masterPassword,
      max: 4,
      statement_timeout: 20000,
    });
    masterPool.on("error", () => {});

    // 1) Amazon RDS rds_superuser 동등 권한(비슈퍼·비BYPASSRLS)으로 0000~0056 전체 마이그레이션 적용
    const masterDrizzle = drizzle(masterPool);
    await migrate(masterDrizzle, { migrationsFolder: MIGRATIONS_FOLDER });
    const masterDb = masterDrizzle as unknown as Db;

    // 2) 마스터 계정 기준 checkProdDb 검증(6항목)
    const masterPreflight = await checkProdDb({
      kind: "postgres",
      db: masterDb,
      pool: masterPool,
      close: async () => {},
    } satisfies AppDbHandle);
    assert.equal(masterPreflight.length, 6);
    assert.ok(
      masterPreflight.every((item) => item.ok),
      `RDS 마스터 checkProdDb 실패: ${JSON.stringify(masterPreflight.filter((i) => !i.ok))}`,
    );

    // 3) Runbook 2.1 #3 규격대로 최소 권한 런타임 로그인 계정 구성
    await masterPool.query(`GRANT USAGE ON SCHEMA public TO ${runtimeRole}`);
    await masterPool.query(`GRANT app_user TO ${runtimeRole} WITH SET TRUE, INHERIT FALSE`);
    await masterPool.query(`GRANT operator_auth TO ${runtimeRole} WITH SET TRUE, INHERIT FALSE`);
    await masterPool.query(
      `GRANT EXECUTE ON FUNCTION public.app_verify_certificate(text, text, text) TO ${runtimeRole}`,
    );
    await masterPool.query(
      `GRANT EXECUTE ON FUNCTION public.app_career_tenant(text), public.app_career_rate(uuid, text, text), public.app_career_file_rate(text), public.app_ats_schedule_tenant(text), public.app_ats_purge_unconfirmed() TO ${runtimeRole}`,
    );
    await masterPool.query(`GRANT USAGE ON SCHEMA drizzle TO ${runtimeRole}`);
    await masterPool.query(`GRANT SELECT ON TABLE drizzle.__drizzle_migrations TO ${runtimeRole}`);

    runtimePool = new pg.Pool({
      host,
      port,
      database: rdsDbName,
      user: runtimeRole,
      password: runtimePassword,
      max: 4,
      statement_timeout: 20000,
    });
    runtimePool.on("error", () => {});
    const runtimeDrizzle = drizzle(runtimePool);
    const runtimeDb = runtimeDrizzle as unknown as Db;

    // 4) 최소 권한 런타임 계정 checkProdDb(6항목) 통과 + 운영사 내부 소유 역할 5종 SET ROLE 차단 확인
    const runtimePreflight = await checkProdDb({
      kind: "postgres",
      db: runtimeDb,
      pool: runtimePool,
      close: async () => {},
    } satisfies AppDbHandle);
    assert.equal(runtimePreflight.length, 6);
    assert.ok(
      runtimePreflight.every((item) => item.ok),
      `RDS 런타임 계정 checkProdDb 실패: ${JSON.stringify(runtimePreflight.filter((i) => !i.ok))}`,
    );
    for (const check of [
      { role: "operator_tenant_reader", query: sql`SET LOCAL ROLE operator_tenant_reader` },
      {
        role: "operator_tenant_metrics_owner",
        query: sql`SET LOCAL ROLE operator_tenant_metrics_owner`,
      },
      {
        role: "operator_subscription_reader",
        query: sql`SET LOCAL ROLE operator_subscription_reader`,
      },
      { role: "operator_credit_reader", query: sql`SET LOCAL ROLE operator_credit_reader` },
      {
        role: "operator_archive_check_owner",
        query: sql`SET LOCAL ROLE operator_archive_check_owner`,
      },
    ]) {
      await assert.rejects(
        runtimeDb.transaction(async (tx) => {
          await tx.execute(check.query);
        }),
        (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
        `${runtimeRole}은 ${check.role}로 전환할 수 없어야 합니다.`,
      );
    }

    // 5) 고객사 2곳 + 빈 고객사 2곳(1곳은 보관 대상, 1곳은 0028~0055 추가 표 단독 행 보유) + 운영사 공지·구독·크레딧 적재
    const companyA = await setupAuthCompany(masterDb);
    const companyB = await setupAuthCompany(masterDb);
    const emptyTenant = await openTenant(masterDb, {
      name: `RDS 빈 고객사 ${suffix}`,
      adminEmail: `rds-empty-${suffix}@synthetic.test`,
      timezone: "Asia/Seoul",
      confirmDuplicateName: true,
    });
    const post27Tenant = await openTenant(masterDb, {
      name: `RDS 0045표 고객사 ${suffix}`,
      adminEmail: `rds-post27-${suffix}@synthetic.test`,
      timezone: "Asia/Seoul",
      confirmDuplicateName: true,
    });

    const { rows: todayRows } = await masterPool.query<{ today: string }>(
      `select to_char((now() AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') as today`,
    );
    const seoulToday = todayRows[0].today;
    await withContext(
      masterDb,
      companyA.tenantId,
      { kind: "system" },
      async (tx) => {
        await startSubscription(tx, {
          module: "hris",
          startDate: seoulToday,
          basis: "rds-compat-verify",
        });
      },
      { today: seoulToday },
    );
    const recordedUsage = await withContext(
      masterDb,
      companyA.tenantId,
      { kind: "user", userId: companyA.users.a1 },
      async (tx) =>
        recordCreditUsage(tx, {
          module: "hris",
          feature: "rds-compat-feature",
          credits: 5,
        }),
      { today: seoulToday },
    );

    let now = new Date("2026-12-28T03:00:00Z");
    const opEmail = `rds-op-${suffix}@synthetic.test`;
    const opUser = await provisionOperator(masterDb, opEmail, now);
    const opNetwork = operatorNetworkConfig({
      OPERATOR_ORIGIN: "https://ops.example.test",
      OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
      OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
    });
    const opKeys = operatorKeys({
      OPERATOR_ACTIVE_KEY_VERSION: "rk1",
      OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ rk1: randomBytes(32).toString("base64") }),
    });
    const opAuth = new OperatorAuthentication(runtimeDb, {
      keys: () => opKeys,
      network: opNetwork,
      now: () => now,
    });
    const opHeaders = new Headers({
      "x-operator-proxy-token": opNetwork.proxyToken,
      "x-operator-client-ip": "198.51.100.77",
    });
    const loginRes = await opAuth.login(
      { email: opEmail, password: opUser.temporaryPassword },
      opHeaders,
    );
    const enrollRes = await opAuth.beginEnrollment(loginRes.token, "rds-op-pass-1234", opHeaders);
    const totp = () =>
      new TOTP({ secret: enrollRes.secret }).generate({ timestamp: now.getTime() });
    const session = await opAuth.finishEnrollment(enrollRes.token, totp(), opHeaders);
    now = new Date(now.getTime() + 30_000);
    const reauth = await opAuth.reauthenticate(
      session.token,
      "rds-op-pass-1234",
      totp(),
      opHeaders,
    );
    const draft = await opAuth.createAnnouncementDraft(reauth.token, randomUUID(), {
      kind: "maintenance",
      title: "RDS 호환 정기 점검 안내",
      body: "비슈퍼유저 환경 공지 전파 확인",
      maintenanceStart: "2026-12-29T01:00:00Z",
      maintenanceEnd: "2026-12-29T02:00:00Z",
    });
    await opAuth.publishAnnouncement(reauth.token, randomUUID(), {
      announcementId: draft.id,
      expectedVersion: 1,
    });

    // 6) 최소 권한 런타임 계정(rds_app_runtime)으로 실제 앱 경로 5종 실측 검증
    // 6a) withContext(..., { now })를 거치는 login() + getSession()
    const issuedInvite = await opAuth.resetTenantFirstAdminPassword(
      reauth.token,
      post27Tenant.tenantId,
      randomUUID(),
      "RDS 런타임 초대 토큰 검증",
    );
    assert.equal(issuedInvite.status, "issued");
    if (issuedInvite.status !== "issued") throw new Error("초대 토큰 발급 실패");

    // 6b) consumeEmailToken(runtimeDb) — auth_find_email_token의 SET LOCAL ROLE app_user 경유 확인
    await consumeEmailToken(runtimeDb, {
      token: issuedInvite.token,
      purpose: "invite",
      password: "rds-runtime-admin-pass-1!",
    });
    const userLoggedIn = await login(runtimeDb, {
      email: post27Tenant.adminEmail,
      password: "rds-runtime-admin-pass-1!",
    });
    const liveSession = await getSession(runtimeDb, userLoggedIn.token);
    assert.equal(liveSession?.tenantId, post27Tenant.tenantId);

    // 6c) ContractExternal(runtimeDb).open() — app_econtract_link_tenant의 SET LOCAL ROLE app_user 경유 확인
    await assert.rejects(
      new ContractExternal(runtimeDb).open("A".repeat(43)),
      (error: unknown) => (error as { name?: string }).name === "ContractError",
    );

    // 6d) verifyCertificate(runtimeDb) — runtimeRole 허용 + app_user는 여전히 42501 차단 확인
    const verifyRes = await verifyCertificate(runtimeDb, "B".repeat(32), null, "c".repeat(64));
    assert.equal(verifyRes, null);
    await assert.rejects(
      runtimeDb.transaction(async (tx) => {
        await tx.execute(sql`set local role app_user`);
        await tx.execute(
          sql`select app_verify_certificate(${"d".repeat(64)}, ${"c".repeat(64)}, null::text)`,
        );
      }),
      (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
    );

    // 6d-2) 채용 접수 함수도 런타임 계정만 부른다. 없는 회사 주소는 밝히지 않는다.
    await assert.rejects(
      new CareerIntake(runtimeDb).page("no-such-company"),
      (error: unknown) => (error as { code?: string }).code === "NOT_FOUND",
    );
    assert.equal(await purgeUnconfirmedApplications(runtimeDb), 0);

    // 6e) 고객사 RLS 격리·공지·보관 검사(0028~0055 단독 표·빈 고객사·NULL/타사 42501)
    const crossTenant = await withContext(
      runtimeDb,
      companyA.tenantId,
      { kind: "system" },
      (tx) => tx.select().from(employees).where(eq(employees.id, companyB.people.a1)),
      { today: TODAY },
    );
    assert.equal(crossTenant.length, 0, "RDS 런타임 환경에서 타 고객사 직원이 보이면 안 됩니다.");

    const announcements = await withContext(
      runtimeDb,
      companyA.tenantId,
      { kind: "system" },
      (tx) => listPublishedAnnouncements(tx, 10),
      { today: TODAY },
    );
    assert.equal(announcements.length, 1);
    assert.equal(announcements[0].title, "RDS 호환 정기 점검 안내");

    await withContext(
      runtimeDb,
      post27Tenant.tenantId,
      { kind: "system" },
      async (tx) => {
        await tx.execute(sql`
          insert into public.auth_trusted_browsers (tenant_id, user_id, token_hash, created_at, expires_at)
          values (
            ${post27Tenant.tenantId}::uuid,
            ${post27Tenant.adminUserId}::uuid,
            ${randomBytes(32).toString("hex")},
            '2026-12-28T03:00:00Z'::timestamptz,
            '2027-01-05T03:00:00Z'::timestamptz
          )
        `);
      },
      { today: TODAY },
    );
    const hasRowsPost27 = await withContext(
      runtimeDb,
      post27Tenant.tenantId,
      { kind: "system" },
      (tx) =>
        tx.execute<{ has_rows: boolean }>(
          sql`select operator_tenant_has_nonbootstrap_rows(${post27Tenant.tenantId}::uuid) as has_rows`,
        ),
      { today: TODAY },
    );
    assert.equal(
      hasRowsPost27.rows[0].has_rows,
      true,
      "0028~0055 추가 표 단독 행도 정리 보관 검사에서 감지되어야 합니다.",
    );

    const hasRowsEmpty = await withContext(
      runtimeDb,
      emptyTenant.tenantId,
      { kind: "system" },
      (tx) =>
        tx.execute<{ has_rows: boolean }>(
          sql`select operator_tenant_has_nonbootstrap_rows(${emptyTenant.tenantId}::uuid) as has_rows`,
        ),
      { today: TODAY },
    );
    assert.equal(hasRowsEmpty.rows[0].has_rows, false);

    // NULL·타 고객사 문맥 호출은 모두 42501 fail-closed
    await assert.rejects(
      runtimeDb.transaction(async (tx) => {
        await tx.execute(sql`set local role app_user`);
        await tx.execute(sql`select operator_tenant_has_nonbootstrap_rows(null::uuid)`);
      }),
      (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
    );
    await assert.rejects(
      withContext(
        runtimeDb,
        emptyTenant.tenantId,
        { kind: "system" },
        (tx) =>
          tx.execute(
            sql`select operator_tenant_has_nonbootstrap_rows(${companyA.tenantId}::uuid) as has_rows`,
          ),
        { today: TODAY },
      ),
      (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
    );

    // 7) 최소 권한 런타임 계정(rds_app_runtime)으로 운영사 조회 함수 7종 + withTenantSystemSession 쓰기 경로 검증
    const listed = await opAuth.listTenants(reauth.token, { search: companyA.tenantId });
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].tenantId, companyA.tenantId);
    assert.ok(listed.items[0].headcount > 0);
    assert.ok(listed.items[0].accounts > 0);
    assert.equal(listed.items[0].creditsThisMonth, 5);

    const subs = await opAuth.listTenantSubscriptions(reauth.token, companyA.tenantId);
    assert.equal(subs.length, 1);
    assert.equal(subs[0].module, "hris");

    const credits = await opAuth.listTenantCredits(
      reauth.token,
      companyA.tenantId,
      seoulToday.slice(0, 7),
    );
    assert.equal(credits.months.length, 1);
    assert.equal(credits.months[0].total, 5);

    await opAuth.correctTenantCredit(reauth.token, companyA.tenantId, randomUUID(), {
      usageId: recordedUsage.id,
      credits: 2,
      expectedRemaining: 5,
      reason: "RDS 런타임 크레딧 정정 확인",
    });
    const renamed = await opAuth.renameTenant(reauth.token, post27Tenant.tenantId, randomUUID(), {
      name: `RDS 변경 이름 ${suffix}`,
      reason: "RDS 런타임 이름 변경 확인",
      expectedVersion: 1,
      confirmDuplicateName: true,
    });
    assert.equal(renamed.version, 2);

    const archived = await opAuth.archiveTenant(
      reauth.token,
      emptyTenant.tenantId,
      randomUUID(),
      "RDS 런타임 정리 보관 확인",
    );
    assert.equal(archived.status, "archived");

    // 8) 비슈퍼유저 0055→0056 업그레이드 경로 검증: 잔존 row_security=off·PUBLIC 정책을 0056이 무오류 정리하는지 실측
    await masterPool.query(
      `GRANT operator_tenant_reader TO ${masterRole} WITH INHERIT TRUE, SET TRUE`,
    );
    await masterPool.query(
      `ALTER FUNCTION public.operator_list_tenants(text, text, integer, integer) SET row_security = off`,
    );
    await masterPool.query(`REVOKE INHERIT OPTION FOR operator_tenant_reader FROM ${masterRole}`);
    await masterPool.query(`REVOKE SET OPTION FOR operator_tenant_reader FROM ${masterRole}`);
    await masterPool.query(`ALTER POLICY tenant_isolation ON public.tenants TO PUBLIC`);

    const upgradeSql = readFileSync(join(MIGRATIONS_FOLDER, "0056_rds_rls_compat.sql"), "utf8");
    const upgradeStmts = upgradeSql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    const upgradeClient = await masterPool.connect();
    try {
      await upgradeClient.query("BEGIN");
      for (const stmt of upgradeStmts) {
        await upgradeClient.query(stmt);
      }
      await upgradeClient.query("COMMIT");
    } catch (err) {
      await upgradeClient.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      upgradeClient.release();
    }

    const postUpgradePreflight = await checkProdDb({
      kind: "postgres",
      db: runtimeDb,
      pool: runtimePool,
      close: async () => {},
    } satisfies AppDbHandle);
    assert.ok(
      postUpgradePreflight.every((item) => item.ok),
      `0055→0056 비슈퍼유저 업그레이드 후 checkProdDb 실패: ${JSON.stringify(postUpgradePreflight.filter((i) => !i.ok))}`,
    );

    console.log(
      "Amazon RDS 비슈퍼유저(NOSUPERUSER NOBYPASSRLS CREATEROLE) 전체 마이그레이션·최소 권한 런타임 5경로·withTenantSystemSession·0028~0055 보관 검사·0055→0056 업그레이드 통과",
    );
  } finally {
    await runtimePool?.end().catch(() => {});
    await masterPool?.end().catch(() => {});
    await adminPool.query(`DROP DATABASE IF EXISTS ${rdsDbName} WITH (FORCE)`).catch(() => {});
    for (const role of [...APP_ROLES, runtimeRole, masterRole]) {
      await adminPool.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
    }
  }
}
