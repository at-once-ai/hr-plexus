import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import {
  accountKeys,
  atsApplyMode,
  attendanceLocationEnabled,
  certificateVerificationConfig,
  EnvError,
  econtractKeys,
  emailDeliveryConfig,
  forbiddenProdEnvVars,
  helpdeskKeys,
  helpdeskModelConfig,
  helpdeskRequestKey,
  identityCheckMode,
  isProduction,
  kakaoDeliveryMode,
  loadEnv,
  operatorKeys,
  operatorNetworkConfig,
  operatorOrigin,
  recordKeys,
  supportConfig,
} from "@/config/env";
import type { AppDbHandle } from "@/db/client";
import { MIGRATIONS_FOLDER } from "@/db/migrate";

export type PreflightItem = {
  name: string;
  ok: boolean;
  detail: string;
};

type Source = Record<string, string | undefined>;

function safeReason(error: unknown): string {
  if (error instanceof EnvError) return error.message;
  return "설정 값을 확인하세요.";
}

function check(name: string, fn: () => string): PreflightItem {
  try {
    return { name, ok: true, detail: fn() };
  } catch (error) {
    return { name, ok: false, detail: safeReason(error) };
  }
}

function keyFingerprint(material: Buffer | string): string {
  return createHash("sha256").update(material).digest("hex");
}

// 1-10 운영 환경 사전 점검(O3): 비밀값을 절대 출력하지 않고 운영 필수 설정을 전수 검증한다.
export function checkProdEnv(source?: Source): PreflightItem[] {
  const items: PreflightItem[] = [];
  const fingerprints = new Map<string, string>();
  const duplicates: string[] = [];

  const registerKey = (label: string, material: Buffer | string) => {
    const fp = keyFingerprint(material);
    const existing = fingerprints.get(fp);
    if (existing) {
      duplicates.push(`${existing}↔${label}`);
    } else {
      fingerprints.set(fp, label);
    }
  };

  items.push({
    name: "실행 모드(NODE_ENV)",
    ok: isProduction(source),
    detail: isProduction(source) ? "production" : "NODE_ENV=production 설정이 필요합니다.",
  });

  items.push(
    check("PostgreSQL 연결·TLS(DATABASE_URL)", () => {
      const env = loadEnv(source);
      if (!env.postgres) {
        throw new EnvError(["DATABASE_URL (운영에서는 PGlite가 아닌 실제 PostgreSQL 필수)"]);
      }
      return `호스트 ${env.postgres.host}, TLS=${env.postgres.sslMode}, poolMax=${env.postgres.poolMax}, timeout=${env.postgres.statementTimeoutMs}ms`;
    }),
  );

  items.push(
    check("HRIS·증명서 암호화 키", () => {
      const k = recordKeys(source);
      for (const [ver, buf] of k.keys.entries()) registerKey(`HRIS(${ver})`, buf);
      return `활성 버전 ${k.active} (등록 ${k.keys.size}개)`;
    }),
  );
  items.push(
    check("운영사 인증 암호화 키", () => {
      const k = operatorKeys(source);
      for (const [ver, buf] of k.keys.entries()) registerKey(`OPERATOR(${ver})`, buf);
      return `활성 버전 ${k.active} (등록 ${k.keys.size}개)`;
    }),
  );
  items.push(
    check("헬프데스크 암호화 키", () => {
      const k = helpdeskKeys(source);
      for (const [ver, buf] of k.keys.entries()) registerKey(`HELPDESK(${ver})`, buf);
      return `활성 버전 ${k.active} (등록 ${k.keys.size}개)`;
    }),
  );
  items.push(
    check("전자계약 암호화 키", () => {
      const k = econtractKeys(source);
      for (const [ver, buf] of k.keys.entries()) registerKey(`ECONTRACT(${ver})`, buf);
      return `활성 버전 ${k.active} (등록 ${k.keys.size}개)`;
    }),
  );
  items.push(
    check("계정 2단계 인증 암호화 키", () => {
      const k = accountKeys(source);
      for (const [ver, buf] of k.keys.entries()) registerKey(`ACCOUNT(${ver})`, buf);
      return `활성 버전 ${k.active} (등록 ${k.keys.size}개)`;
    }),
  );
  items.push(
    check("운영사 전용 HTTPS Origin·프록시 키", () => {
      const origin = operatorOrigin(source);
      const net = operatorNetworkConfig(source);
      registerKey("OPERATOR_PROXY_TOKEN", Buffer.from(net.proxyToken, "base64"));
      registerKey("OPERATOR_RATE_LIMIT_KEY", net.rateKey);
      if (!origin) throw new EnvError(["OPERATOR_ORIGIN"]);
      return `${origin} + 프록시/빈도제한 키 설정됨`;
    }),
  );
  items.push(
    check("증명서 공개 확인 프록시·빈도제한 키", () => {
      const cert = certificateVerificationConfig(source);
      registerKey("CERTIFICATE_VERIFY_PROXY_TOKEN", Buffer.from(cert.proxyToken, "base64"));
      registerKey("CERTIFICATE_RATE_LIMIT_KEY", cert.rateKey);
      return "프록시/빈도제한 키 설정됨";
    }),
  );
  items.push(
    check("헬프데스크 요청 HMAC 키", () => {
      const hmac = helpdeskRequestKey(source);
      registerKey("HELPDESK_REQUEST_HMAC_KEY", hmac);
      return "32바이트 HMAC 키 설정됨";
    }),
  );
  items.push({
    name: "도메인별 암호화·프록시·HMAC 키 분리",
    ok: duplicates.length === 0,
    detail:
      duplicates.length === 0
        ? `서로 다른 키 ${fingerprints.size}개 확인`
        : `키 재사용 금지(${duplicates.join(", ")})`,
  });
  items.push(
    check("메일 발송 모드(EMAIL_DELIVERY_MODE)", () => {
      const cfg = emailDeliveryConfig(source);
      if (cfg.mode === "mock") {
        throw new EnvError(["EMAIL_DELIVERY_MODE (운영에서는 mock 금지)"]);
      }
      return `mode=${cfg.mode}, region=${cfg.region}`;
    }),
  );
  items.push(
    check("헬프데스크 모델 모드(HELPDESK_MODEL_MODE)", () => {
      const cfg = helpdeskModelConfig(source);
      if (cfg.mode === "mock") {
        throw new EnvError(["HELPDESK_MODEL_MODE (운영에서는 mock 금지)"]);
      }
      return `mode=${cfg.mode}`;
    }),
  );
  items.push(
    check("전자계약 본인인증·카카오톡 모드", () => {
      const idMode = identityCheckMode(source);
      const kakaoMode = kakaoDeliveryMode(source);
      if (idMode === "mock" || kakaoMode === "mock") {
        throw new EnvError([
          "ECONTRACT_IDENTITY_MODE / ECONTRACT_KAKAO_MODE (운영에서는 mock 금지)",
        ]);
      }
      return `identity=${idMode}, kakao=${kakaoMode}`;
    }),
  );
  items.push(
    check("출퇴근 위치 확인(ATTENDANCE_LOCATION_MODE)", () =>
      attendanceLocationEnabled(source)
        ? "enabled — 위치정보 사업 등록·신고와 동의 문구의 법무 확인을 마쳤는지 다시 확인하세요"
        : "disabled",
    ),
  );
  items.push(
    check("채용 지원 접수(ATS_APPLY_MODE)", () => {
      const mode = atsApplyMode(source);
      if (mode === "mock") throw new EnvError(["ATS_APPLY_MODE (운영에서는 disabled만 허용)"]);
      return mode;
    }),
  );
  items.push(
    check("고객센터 외부 연결(SUPPORT_PORTAL_URL/EMAIL)", () => {
      const cfg = supportConfig(source);
      return cfg.portalUrl || cfg.email
        ? `포털=${cfg.portalUrl ? "설정됨" : "미설정"}, 이메일=${cfg.email ? "설정됨" : "미설정"}`
        : "안내 모드(미설정)";
    }),
  );

  const forbiddenInProd = forbiddenProdEnvVars(source);
  items.push({
    name: "개발·시험 전용 변수 비노출",
    ok: forbiddenInProd.length === 0,
    detail:
      forbiddenInProd.length === 0
        ? "시험 전용 변수 없음"
        : `운영에서 제거 필요: ${forbiddenInProd.join(", ")}`,
  });

  return items;
}

export async function checkProdDb(handle: AppDbHandle): Promise<PreflightItem[]> {
  const items: PreflightItem[] = [];
  if (handle.kind !== "postgres") {
    return [
      {
        name: "실제 PostgreSQL 연결",
        ok: false,
        detail: "PGlite가 아닌 실제 PostgreSQL 연결(DATABASE_URL)이 필요합니다.",
      },
    ];
  }

  try {
    const ver = await handle.db.execute<{ num: number }>(
      sql`select current_setting('server_version_num')::int as num`,
    );
    const num = Number(ver.rows[0]?.num ?? 0);
    const major = Math.floor(num / 10000);
    items.push({
      name: "PostgreSQL 버전 확인",
      ok: major >= 16,
      detail: major >= 16 ? `PostgreSQL ${major} 연결 정상` : `지원 버전(16+) 미만: ${major}`,
    });
  } catch {
    items.push({
      name: "PostgreSQL 버전 확인",
      ok: false,
      detail: "DB 연결 또는 버전 조회에 실패했습니다.",
    });
    return items;
  }

  try {
    const journal = JSON.parse(readFileSync(`${MIGRATIONS_FOLDER}/meta/_journal.json`, "utf8")) as {
      entries: { tag: string }[];
    };
    const expected = journal.entries.length;
    const applied = await handle.db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`,
    );
    const actual = Number(applied.rows[0]?.count ?? 0);
    items.push({
      name: "DB 마이그레이션 적용 상태",
      ok: actual >= expected,
      detail: `적용 ${actual}건 / 기준 ${expected}건`,
    });
  } catch {
    items.push({
      name: "DB 마이그레이션 적용 상태",
      ok: false,
      detail: "마이그레이션 이력을 확인하지 못했습니다(npm run db:migrate 필요).",
    });
  }

  try {
    const createAllowed = await handle.db.execute<{ allowed: boolean }>(
      sql`select has_schema_privilege('app_user', 'public', 'CREATE') as allowed`,
    );
    const canCreate = Boolean(createAllowed.rows[0]?.allowed);
    items.push({
      name: "app_user public 스키마 생성 차단",
      ok: !canCreate,
      detail: canCreate ? "app_user의 public CREATE 권한을 회수해야 합니다." : "차단됨",
    });
  } catch {
    items.push({
      name: "app_user public 스키마 생성 차단",
      ok: false,
      detail: "app_user 역할 권한을 확인하지 못했습니다.",
    });
  }

  try {
    const roleFlags = await handle.db.execute<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcanlogin: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolinherit: boolean;
      rolreplication: boolean;
      is_member_of_any: boolean;
      has_inherit_grant: boolean;
      has_set_grant: boolean;
      has_unprivileged_admin_grant: boolean;
      can_temp: boolean;
    }>(sql`
      select r.rolname, r.rolsuper, r.rolbypassrls, r.rolcanlogin,
        r.rolcreatedb, r.rolcreaterole, r.rolinherit, r.rolreplication,
        exists (select 1 from pg_auth_members m where m.member = r.oid) as is_member_of_any,
        exists (
          select 1 from pg_auth_members m where m.roleid = r.oid and m.inherit_option
        ) as has_inherit_grant,
        exists (
          select 1 from pg_auth_members m where m.roleid = r.oid and m.set_option
        ) as has_set_grant,
        exists (
          select 1 from pg_auth_members m
          join pg_roles gm on gm.oid = m.member
          where m.roleid = r.oid and m.admin_option and not gm.rolsuper and not gm.rolcreaterole
        ) as has_unprivileged_admin_grant,
        has_database_privilege(r.rolname, current_database(), 'TEMP') as can_temp
      from pg_roles r
      where r.rolname in (
        'app_user',
        'operator_auth',
        'operator_tenant_reader',
        'operator_tenant_metrics_owner',
        'operator_subscription_reader',
        'operator_credit_reader',
        'operator_archive_check_owner'
      )
      order by r.rolname
    `);
    const rows = roleFlags.rows;
    const readerRoleNames = new Set([
      "operator_tenant_reader",
      "operator_tenant_metrics_owner",
      "operator_subscription_reader",
      "operator_credit_reader",
      "operator_archive_check_owner",
    ]);
    const ok =
      rows.length === 7 &&
      rows.every((row) => {
        if (
          row.rolsuper ||
          row.rolbypassrls ||
          row.rolcanlogin ||
          row.rolcreatedb ||
          row.rolcreaterole ||
          row.rolreplication ||
          row.is_member_of_any ||
          row.has_inherit_grant ||
          row.has_unprivileged_admin_grant
        ) {
          return false;
        }
        if (readerRoleNames.has(row.rolname)) {
          return !row.rolinherit && !row.has_set_grant;
        }
        return true;
      });
    const appTemp = rows.find((row) => row.rolname === "app_user")?.can_temp;
    items.push({
      name: "DB 내부 역할 7종 최소 권한(비슈퍼·비BYPASSRLS·RDS 호환)",
      ok,
      detail: ok
        ? `7종 모두 비슈퍼·비BYPASSRLS·비로그인·INHERIT 부여 0, 운영사 소유 역할 5종 SET/비권한 ADMIN 0 (참고: app_user TEMP=${appTemp ? "허용(운영 축소 검토)" : "차단"})`
        : "내부 역할 7종 중 누락되었거나 과도한 권한·멤버십이 있습니다.",
    });
  } catch {
    items.push({
      name: "DB 내부 역할 7종 최소 권한(비슈퍼·비BYPASSRLS·RDS 호환)",
      ok: false,
      detail: "역할 권한 속성을 확인하지 못했습니다.",
    });
  }

  try {
    const rlsIntegrity = await handle.db.execute<{
      public_policies: number;
      row_security_fns: number;
      archive_gap_tables: number;
    }>(sql`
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
      select
        (
          select count(*)::int from pg_policy p
          join pg_class c on c.oid = p.polrelid
          join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and p.polroles = array[0::oid]
        ) as public_policies,
        (
          select count(*)::int from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'
            and exists (
              select 1 from unnest(coalesce(p.proconfig, array[]::text[])) cfg
              where cfg like 'row_security=%'
            )
        ) as row_security_fns,
        (
          select count(*)::int from archive_targets t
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
        ) as archive_gap_tables
    `);
    const row = rlsIntegrity.rows[0];
    const ok =
      Boolean(row) &&
      Number(row.public_policies) === 0 &&
      Number(row.row_security_fns) === 0 &&
      Number(row.archive_gap_tables) === 0;
    items.push({
      name: "RLS 정책 한정·row_security 미사용·보관 검사 표 무결성",
      ok,
      detail: ok
        ? "PUBLIC 대상 RLS 정책 0, row_security 재정의 함수 0, 비초기 표 보관 검사 정책 누락 0"
        : `PUBLIC 정책=${row?.public_policies ?? "?"}, row_security 함수=${row?.row_security_fns ?? "?"}, 보관 검사 누락 표=${row?.archive_gap_tables ?? "?"}`,
    });
  } catch {
    items.push({
      name: "RLS 정책 한정·row_security 미사용·보관 검사 표 무결성",
      ok: false,
      detail: "RLS 정책 및 보관 검사 무결성을 확인하지 못했습니다.",
    });
  }

  try {
    let deniedAnnouncements = false;
    let deniedOperatorTenants = false;
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      try {
        await client.query("SET LOCAL ROLE app_user");
        await client.query("SAVEPOINT sp_ann");
        try {
          await client.query("SELECT 1 FROM public.operator_announcements LIMIT 1");
        } catch (err) {
          const code = (err as { code?: string })?.code;
          if (code === "42501") deniedAnnouncements = true;
          await client.query("ROLLBACK TO SAVEPOINT sp_ann");
        }
        await client.query("RESET ROLE");
        await client.query("SET LOCAL ROLE operator_auth");
        await client.query("SAVEPOINT sp_ten");
        try {
          await client.query("SELECT 1 FROM public.tenants LIMIT 1");
        } catch (err) {
          const code = (err as { code?: string })?.code;
          if (code === "42501") deniedOperatorTenants = true;
          await client.query("ROLLBACK TO SAVEPOINT sp_ten");
        }
      } finally {
        await client.query("ROLLBACK").catch(() => {});
      }
    } finally {
      client.release();
    }
    items.push({
      name: "DB 역할 전환·양방향 표 격리",
      ok: deniedAnnouncements && deniedOperatorTenants,
      detail:
        deniedAnnouncements && deniedOperatorTenants
          ? "app_user→operator_announcements 및 operator_auth→tenants 양방향 42501 차단 확인"
          : "app_user·operator_auth 역할 전환 또는 양방향 표 격리를 확인하세요.",
    });
  } catch {
    items.push({
      name: "DB 역할 전환·양방향 표 격리",
      ok: false,
      detail: "연결 계정이 app_user·operator_auth로 SET LOCAL ROLE 할 수 있는지 확인하세요.",
    });
  }

  return items;
}
