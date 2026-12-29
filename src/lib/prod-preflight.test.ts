import { describe, expect, it } from "vitest";
import type { AppDbHandle } from "@/db/client";
import { checkProdDb, checkProdEnv } from "./prod-preflight";

const b64Key = (byte: number) => Buffer.alloc(32, byte).toString("base64");

function validProdEnv(): Record<string, string> {
  return {
    NODE_ENV: "production",
    DATABASE_URL: [
      "postgresql://hr:",
      "db-secret-pass",
      "@rds.ap-northeast-2.amazonaws.com:5432/hr_plexus",
    ].join(""),
    DATABASE_SSL_MODE: "verify-full",
    HRIS_ACTIVE_KEY_VERSION: "v1",
    HRIS_ENCRYPTION_KEYS: JSON.stringify({ v1: b64Key(1) }),
    OPERATOR_ACTIVE_KEY_VERSION: "v1",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ v1: b64Key(2) }),
    HELPDESK_ACTIVE_KEY_VERSION: "v1",
    HELPDESK_ENCRYPTION_KEYS: JSON.stringify({ v1: b64Key(3) }),
    ECONTRACT_ACTIVE_KEY_VERSION: "v1",
    ECONTRACT_ENCRYPTION_KEYS: JSON.stringify({ v1: b64Key(4) }),
    ACCOUNT_ACTIVE_KEY_VERSION: "v1",
    ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ v1: b64Key(5) }),
    OPERATOR_ORIGIN: "https://ops.example.com",
    OPERATOR_PROXY_TOKEN: b64Key(6),
    OPERATOR_RATE_LIMIT_KEY: b64Key(7),
    CERTIFICATE_VERIFY_PROXY_TOKEN: b64Key(8),
    CERTIFICATE_RATE_LIMIT_KEY: b64Key(9),
    HELPDESK_REQUEST_HMAC_KEY: b64Key(10),
    EMAIL_DELIVERY_MODE: "disabled",
    HELPDESK_MODEL_MODE: "disabled",
    ECONTRACT_IDENTITY_MODE: "disabled",
    ECONTRACT_KAKAO_MODE: "disabled",
    SUPPORT_PORTAL_URL: "https://support.example.com/hc/ko",
    SUPPORT_EMAIL: "support@example.com",
  };
}

describe("1-10 운영 사전 점검 checkProdEnv(O3)", () => {
  it("운영에서 채용 접수를 열면 실패한다", () => {
    const find = (env: Record<string, string>) =>
      checkProdEnv(env).find((item) => item.name.includes("채용 지원 접수"));
    expect(find(validProdEnv())).toMatchObject({ ok: true, detail: "disabled" });
    expect(find({ ...validProdEnv(), ATS_APPLY_MODE: "mock" })?.ok).toBe(false);
  });

  it("정상 운영 환경변수는 전 항목 통과하고 어떤 비밀값도 출력에 포함하지 않는다", () => {
    const env = validProdEnv();
    const items = checkProdEnv(env);
    expect(items.every((item) => item.ok)).toBe(true);
    const dumped = JSON.stringify(items);
    expect(dumped).not.toContain("db-secret-pass");
    expect(dumped).not.toContain(b64Key(1));
    expect(dumped).not.toContain(b64Key(6));
  });

  it("PGlite만 설정된 경우, 원격 TLS disable, mock 모드, 키 누락, 시험 전용 변수를 각각 실패로 검출한다", () => {
    const pgliteOnly: Record<string, string | undefined> = {
      ...validProdEnv(),
      PGLITE_DATA_DIR: "/srv/hr",
    };
    delete pgliteOnly.DATABASE_URL;
    expect(checkProdEnv(pgliteOnly).find((i) => i.name.includes("DATABASE_URL"))?.ok).toBe(false);

    const noTls = { ...validProdEnv(), DATABASE_SSL_MODE: "disable" };
    expect(checkProdEnv(noTls).find((i) => i.name.includes("DATABASE_URL"))?.ok).toBe(false);

    const mockMail = { ...validProdEnv(), EMAIL_DELIVERY_MODE: "mock" };
    expect(checkProdEnv(mockMail).find((i) => i.name.includes("EMAIL_DELIVERY_MODE"))?.ok).toBe(
      false,
    );

    const mockLlm = { ...validProdEnv(), HELPDESK_MODEL_MODE: "mock" };
    expect(checkProdEnv(mockLlm).find((i) => i.name.includes("HELPDESK_MODEL_MODE"))?.ok).toBe(
      false,
    );

    const missingKey = { ...validProdEnv() };
    delete missingKey.ECONTRACT_ENCRYPTION_KEYS;
    expect(checkProdEnv(missingKey).find((i) => i.name.includes("전자계약"))?.ok).toBe(false);

    const withTestVar = {
      ...validProdEnv(),
      POSTGRES_TEST_URL: "postgresql://postgres@localhost:5432/hr_plexus_test",
    };
    expect(checkProdEnv(withTestVar).find((i) => i.name.includes("시험 전용"))?.ok).toBe(false);

    const reusedKey = {
      ...validProdEnv(),
      ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ v1: b64Key(1) }),
    };
    expect(checkProdEnv(reusedKey).find((i) => i.name.includes("키 분리"))?.ok).toBe(false);

    const devMockModes = {
      ...validProdEnv(),
      NODE_ENV: "development",
      ECONTRACT_IDENTITY_MODE: "mock",
      ECONTRACT_KAKAO_MODE: "mock",
    };
    expect(checkProdEnv(devMockModes).find((i) => i.name.includes("본인인증·카카오톡"))?.ok).toBe(
      false,
    );
  });
});

function healthyRoles() {
  return [
    "app_user",
    "operator_auth",
    "operator_tenant_reader",
    "operator_tenant_metrics_owner",
    "operator_subscription_reader",
    "operator_credit_reader",
    "operator_archive_check_owner",
  ].map((rolname) => ({
    rolname,
    rolsuper: false,
    rolbypassrls: false,
    rolcanlogin: false,
    rolcreatedb: false,
    rolcreaterole: false,
    rolinherit: rolname === "app_user" || rolname === "operator_auth",
    rolreplication: false,
    is_member_of_any: false,
    has_inherit_grant: false,
    has_set_grant: false,
    has_unprivileged_admin_grant: false,
    can_temp: false,
  }));
}

function mockPostgresHandle(overrides: {
  appliedMigrations?: number;
  roles?: ReturnType<typeof healthyRoles>;
  rlsIntegrity?: { public_policies: number; row_security_fns: number; archive_gap_tables: number };
  denyAnnouncements?: boolean;
  denyOperatorTenants?: boolean;
}): AppDbHandle {
  const responses = [
    { rows: [{ num: 180000 }] },
    { rows: [{ count: overrides.appliedMigrations ?? 999 }] },
    { rows: [{ allowed: false }] },
    { rows: overrides.roles ?? healthyRoles() },
    {
      rows: [
        overrides.rlsIntegrity ?? {
          public_policies: 0,
          row_security_fns: 0,
          archive_gap_tables: 0,
        },
      ],
    },
  ];
  let idx = 0;
  const db = {
    execute: async () => responses[idx++] ?? { rows: [] },
  };
  const pool = {
    connect: async () => ({
      query: async (text: string) => {
        if (text.includes("operator_announcements") && overrides.denyAnnouncements !== false) {
          const err = new Error("permission denied") as Error & { code?: string };
          err.code = "42501";
          throw err;
        }
        if (text.includes("public.tenants") && overrides.denyOperatorTenants !== false) {
          const err = new Error("permission denied") as Error & { code?: string };
          err.code = "42501";
          throw err;
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  return {
    kind: "postgres",
    db: db as unknown as AppDbHandle["db"],
    pool: pool as unknown as Extract<AppDbHandle, { kind: "postgres" }>["pool"],
    close: async () => {},
  };
}

describe("1-10 운영 DB 사전 점검 checkProdDb(RDS 호환·최소 권한)", () => {
  it("정상 RDS 최소 권한·RLS 무결성·양방향 42501 격리 상태면 6개 항목 모두 통과한다", async () => {
    const items = await checkProdDb(mockPostgresHandle({}));
    expect(items).toHaveLength(6);
    expect(items.every((item) => item.ok)).toBe(true);
  });

  it("BYPASSRLS·INHERIT 부여·비권한 ADMIN·PUBLIC RLS 정책·보관 검사 누락·양방향 격리 누락을 각각 실패로 검출한다", async () => {
    const withBypass = healthyRoles();
    withBypass[2].rolbypassrls = true;
    expect(
      (await checkProdDb(mockPostgresHandle({ roles: withBypass }))).find((i) =>
        i.name.includes("7종"),
      )?.ok,
    ).toBe(false);

    const withInheritGrant = healthyRoles();
    withInheritGrant[0].has_inherit_grant = true;
    expect(
      (await checkProdDb(mockPostgresHandle({ roles: withInheritGrant }))).find((i) =>
        i.name.includes("7종"),
      )?.ok,
    ).toBe(false);

    const withUnprivAdmin = healthyRoles();
    withUnprivAdmin[6].has_unprivileged_admin_grant = true;
    expect(
      (await checkProdDb(mockPostgresHandle({ roles: withUnprivAdmin }))).find((i) =>
        i.name.includes("7종"),
      )?.ok,
    ).toBe(false);

    expect(
      (
        await checkProdDb(
          mockPostgresHandle({
            rlsIntegrity: { public_policies: 1, row_security_fns: 0, archive_gap_tables: 0 },
          }),
        )
      ).find((i) => i.name.includes("RLS 정책"))?.ok,
    ).toBe(false);

    expect(
      (
        await checkProdDb(
          mockPostgresHandle({
            rlsIntegrity: { public_policies: 0, row_security_fns: 0, archive_gap_tables: 1 },
          }),
        )
      ).find((i) => i.name.includes("RLS 정책"))?.ok,
    ).toBe(false);

    expect(
      (await checkProdDb(mockPostgresHandle({ denyOperatorTenants: false }))).find((i) =>
        i.name.includes("양방향 표 격리"),
      )?.ok,
    ).toBe(false);
  });
});
