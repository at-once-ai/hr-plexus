// 1-10 백업·복구 리허설 검증(O4). 사용: POSTGRES_TEST_URL=... npm run db:backup:verify
// 실제 PostgreSQL 18 시험 DB에 합성 데이터(암호화 인사기록카드·운영사 공지 포함)를 적재한 뒤
// pg_dump(--format=custom, 소유자 보존) → 새 빈 DB(hr_plexus_restore_verify) pg_restore →
// 복호화·RLS·SECURITY DEFINER 함수 소유자(pg_proc.proowner) 일치·operator_auth 실행·42501 격리를 검증한다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { TOTP } from "otpauth";
import pg from "pg";
import {
  operatorKeys,
  operatorNetworkConfig,
  pgToolConnection,
  postgresTestUrl,
  recordKeys,
} from "@/config/env";
import type { Db } from "@/db/client";
import { MIGRATIONS_FOLDER } from "@/db/migrate";
import { withContext } from "@/modules/auth";
import { RecordCards } from "@/modules/hris";
import { OperatorAuthentication } from "@/modules/operator";
import { provisionOperator } from "@/modules/operator/commands";
import { startSubscription } from "@/modules/subscription";
import { listPublishedAnnouncements } from "@/modules/support";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";

const RESTORE_DB = "hr_plexus_restore_verify";

function pgBin(tool: "pg_dump" | "pg_restore"): string {
  if (process.platform === "win32") {
    const winPath = `C:\\Program Files\\PostgreSQL\\18\\bin\\${tool}.exe`;
    if (existsSync(winPath)) return winPath;
  }
  return tool;
}

function replaceDbName(rawUrl: string, nextDb: string): string {
  const url = new URL(rawUrl);
  url.pathname = `/${nextDb}`;
  return url.href;
}

async function definerOwners(pool: pg.Pool): Promise<Record<string, string>> {
  const res = await pool.query<{ fn: string; owner: string }>(`
    select p.oid::regprocedure::text as fn, pg_get_userbyid(p.proowner) as owner
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prosecdef
    order by 1
  `);
  return Object.fromEntries(res.rows.map((r) => [r.fn, r.owner]));
}

async function main() {
  const sourceUrl = postgresTestUrl();
  const adminUrl = replaceDbName(sourceUrl, "postgres");
  const restoreUrl = replaceDbName(sourceUrl, RESTORE_DB);
  const dumpDir = join(".data", `backup-verify-${randomUUID().slice(0, 8)}`);
  const dumpFile = join(dumpDir, "hr-plexus.dump");
  mkdirSync(dumpDir, { recursive: true });

  const adminPool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  const sourcePool = new pg.Pool({ connectionString: sourceUrl, max: 3 });
  let restorePool: pg.Pool | null = null;

  try {
    // 1) 원본 시험 DB 초기화 및 전체 마이그레이션(0000~0055) 적용
    await sourcePool.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    await sourcePool.query("DROP SCHEMA IF EXISTS drizzle CASCADE;");
    await migrate(drizzle(sourcePool), { migrationsFolder: MIGRATIONS_FOLDER });
    const sourceDb = drizzle(sourcePool) as unknown as Db;
    const sourceOwners = await definerOwners(sourcePool);
    assert.ok(Object.keys(sourceOwners).length > 0, "SECURITY DEFINER 함수가 있어야 합니다.");

    // 2) 합성 고객사 2곳(A/B) + 암호화 인사기록카드 + 게시 공지 적재
    const companyA = await setupAuthCompany(sourceDb);
    const companyB = await setupAuthCompany(sourceDb);
    const rKeys = recordKeys({
      HRIS_ACTIVE_KEY_VERSION: "bk1",
      HRIS_ENCRYPTION_KEYS: JSON.stringify({ bk1: randomBytes(32).toString("base64") }),
    });
    const cards = new RecordCards(() => rKeys);
    await withContext(
      sourceDb,
      companyA.tenantId,
      { kind: "system" },
      async (tx) => {
        await startSubscription(tx, {
          module: "hris",
          startDate: TODAY,
          basis: "backup-verify",
        });
      },
      { today: TODAY },
    );
    await withContext(
      sourceDb,
      companyA.tenantId,
      { kind: "user", userId: companyA.users.admin },
      (tx) => cards.configure(tx, 0, { "basic.phone": true, "basic.address": true }),
      { today: TODAY },
    );
    await withContext(
      sourceDb,
      companyA.tenantId,
      { kind: "user", userId: companyA.users.hrAll },
      (tx) =>
        cards.save(
          tx,
          companyA.people.a1,
          "basic",
          0,
          [{ phone: "010-1234-5678", address: "서울시 강남구 백업검증로 10" }],
          "백업 리허설",
        ),
      { today: TODAY },
    );

    const opKeys = operatorKeys({
      OPERATOR_ACTIVE_KEY_VERSION: "opbk",
      OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ opbk: randomBytes(32).toString("base64") }),
    });
    const opNet = operatorNetworkConfig({
      OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
      OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
    });
    let now = new Date("2026-12-28T09:00:00Z");
    const opAuth = new OperatorAuthentication(sourceDb, {
      keys: () => opKeys,
      network: opNet,
      now: () => now,
    });
    const opEmail = `backup-op-${randomUUID().slice(0, 8)}@operator-pg.test`;
    const createdOp = await provisionOperator(sourceDb, opEmail, now);
    const opHeaders = new Headers({
      "x-operator-proxy-token": opNet.proxyToken,
      "x-operator-client-ip": "2001:db8::210",
    });
    const opPass = "backup-verify-op-pass-1234";
    const opLogin = await opAuth.login(
      { email: opEmail, password: createdOp.temporaryPassword },
      opHeaders,
    );
    const opSetup = await opAuth.beginEnrollment(opLogin.token, opPass, opHeaders);
    const code = () => new TOTP({ secret: opSetup.secret }).generate({ timestamp: now.getTime() });
    const opEnrolled = await opAuth.finishEnrollment(opSetup.token, code(), opHeaders);
    now = new Date(now.getTime() + 30_000);
    const opReauth = await opAuth.reauthenticate(opEnrolled.token, opPass, code(), opHeaders);
    const annDraft = await opAuth.createAnnouncementDraft(opReauth.token, randomUUID(), {
      kind: "maintenance",
      title: "백업 복구 리허설 점검 공지",
      body: "복구 DB에서도 동일하게 조회되어야 합니다.",
      maintenanceStart: "2026-12-31T01:00:00+09:00",
      maintenanceEnd: "2026-12-31T02:00:00+09:00",
    });
    const annPub = await opAuth.publishAnnouncement(opReauth.token, randomUUID(), {
      announcementId: annDraft.id,
      expectedVersion: 1,
    });

    // 3) pg_dump (--format=custom, 소유자 보존 — SECURITY DEFINER 최소권한 소유자 유지, 비밀번호는 환경변수로만 전달)
    const dumpConn = pgToolConnection(sourceUrl);
    execFileSync(pgBin("pg_dump"), ["--format=custom", "--file", dumpFile, dumpConn.cleanUrl], {
      env: dumpConn.env,
      stdio: "pipe",
    });

    // 4) 새 빈 DB 생성 및 pg_restore (소유자 보존, 실패 시 즉시 중단)
    await adminPool.query(`DROP DATABASE IF EXISTS "${RESTORE_DB}" WITH (FORCE)`);
    await adminPool.query(`CREATE DATABASE "${RESTORE_DB}"`);
    const restoreConn = pgToolConnection(restoreUrl);
    execFileSync(
      pgBin("pg_restore"),
      ["--exit-on-error", "--dbname", restoreConn.cleanUrl, dumpFile],
      { env: restoreConn.env, stdio: "pipe" },
    );

    // 5) 복구 DB 검증: SECURITY DEFINER 소유자 보존 · 암호화 복호화 · RLS · 42501 격리 · operator_auth 호출 · 공지 조회
    restorePool = new pg.Pool({ connectionString: restoreUrl, max: 3 });
    const restoreDb = drizzle(restorePool) as unknown as Db;

    // 5-a) 모든 SECURITY DEFINER 함수의 소유자(operator_tenant_reader 등)가 원본과 100% 일치
    const restoredOwners = await definerOwners(restorePool);
    assert.deepEqual(restoredOwners, sourceOwners);

    // 5-b) 복구 DB에서 operator_auth 역할로 운영사 목록 함수 정상 실행
    const opListCount = await restoreDb.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_auth`);
      const rows = await tx.execute(
        sql`select count(*)::int as n from operator_list_tenants('', 'all', 0, 50) where tenant_id is not null`,
      );
      return Number((rows.rows[0] as { n: number }).n);
    });
    assert.ok(opListCount >= 2);

    // 5-c) 복구 DB에서 별도 키로 암호화 인사기록카드 정상 복호화
    const restoredCard = await withContext(
      restoreDb,
      companyA.tenantId,
      { kind: "user", userId: companyA.users.hrAll },
      (tx) => cards.card(tx, companyA.people.a1, "basic"),
      { today: TODAY },
    );
    const basicSection = restoredCard.sections.find((s) => s.section === "basic");
    assert.ok(basicSection);
    assert.equal(basicSection.rows[0]?.phone, "010-1234-5678");
    assert.equal(basicSection.rows[0]?.address, "서울시 강남구 백업검증로 10");

    // 5-d) 복구 DB에서 고객사 B 사용자는 고객사 A 사원을 볼 수 없음(RLS 유지)
    const crossTenant = await withContext(
      restoreDb,
      companyB.tenantId,
      { kind: "user", userId: companyB.users.hrAll },
      async (tx) => {
        const rows = await tx.execute(
          sql`select count(*)::int as n from employees where id = ${companyA.people.a1}::uuid`,
        );
        return Number((rows.rows[0] as { n: number }).n);
      },
      { today: TODAY },
    );
    assert.equal(crossTenant, 0);

    // 5-e) 복구 DB에서도 app_user의 operator_announcements 직접 조회는 42501 차단
    await assert.rejects(
      restoreDb.transaction(async (tx) => {
        await tx.execute(sql`set local role app_user`);
        await tx.execute(sql`select * from operator_announcements`);
      }),
      (err: { cause?: { code?: string }; code?: string }) =>
        err?.cause?.code === "42501" || err?.code === "42501",
    );

    // 5-f) 복구 DB에서 전용 함수로 게시 공지 조회 정상
    const restoredAnns = await withContext(
      restoreDb,
      companyA.tenantId,
      { kind: "user", userId: companyA.users.a1 },
      (tx) => listPublishedAnnouncements(tx),
      { today: TODAY },
    );
    assert.ok(restoredAnns.some((item) => item.id === annPub.id));

    console.log(
      `실제 PostgreSQL 18 백업·복구 리허설 통과 (소유자 보존 ${Object.keys(restoredOwners).length}함수·복호화·RLS·operator_auth·42501격리·공지조회 확인)`,
    );
  } finally {
    if (restorePool) {
      try {
        await restorePool.end();
      } catch {}
    }
    try {
      await sourcePool.end();
    } catch {}
    try {
      await adminPool.query(`DROP DATABASE IF EXISTS "${RESTORE_DB}" WITH (FORCE)`);
    } catch {}
    try {
      await adminPool.end();
    } catch {}
    try {
      rmSync(dumpDir, { recursive: true, force: true });
    } catch {}
  }
}

await main();
