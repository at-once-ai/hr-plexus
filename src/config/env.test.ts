import { describe, expect, it } from "vitest";
import {
  accountKeys,
  atsApplyMode,
  atsKeys,
  atsProxyToken,
  EnvError,
  forbiddenProdEnvVars,
  identityCheckMode,
  loadEnv,
} from "./env";

const key = (byte: number) => Buffer.alloc(32, byte).toString("base64");

it("2단계 인증 키는 전용 변수에서만 읽고 형식이 틀리면 이름만 알린다", () => {
  const good = {
    ACCOUNT_ACTIVE_KEY_VERSION: "a",
    ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ a: key(1) }),
  };
  expect(accountKeys(good).active).toBe("a");
  for (const patch of [
    { ACCOUNT_ACTIVE_KEY_VERSION: "b" },
    { ACCOUNT_ENCRYPTION_KEYS: undefined },
    { ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ a: "secret-value" }) },
  ])
    expect(() => accountKeys({ ...good, ...patch })).toThrow(
      /^(?!.*secret-value).*ACCOUNT_ENCRYPTION_KEYS/,
    );
  expect(() =>
    accountKeys({
      ECONTRACT_ACTIVE_KEY_VERSION: "a",
      ECONTRACT_ENCRYPTION_KEYS: good.ACCOUNT_ENCRYPTION_KEYS,
    }),
  ).toThrow("ACCOUNT_ENCRYPTION_KEYS");
});

it("시험용 휴대폰 인증은 운영에서 켤 수 없다", () => {
  expect(identityCheckMode({})).toBe("mock");
  expect(identityCheckMode({ ECONTRACT_IDENTITY_MODE: "disabled" })).toBe("disabled");
  expect(identityCheckMode({ NODE_ENV: "production" })).toBe("disabled");
  for (const source of [
    { NODE_ENV: "production", ECONTRACT_IDENTITY_MODE: "mock" },
    { ECONTRACT_IDENTITY_MODE: "real" },
  ])
    expect(() => identityCheckMode(source)).toThrow("ECONTRACT_IDENTITY_MODE");
});

describe("1-10 PostgreSQL 연결·TLS 환경변수 검증(O2)", () => {
  const secretPass = "super-secret-pg-pass-999";
  const pgUrl = (scheme: string, rest: string) =>
    [scheme, "://hr:", secretPass, "@", rest].join("");

  it("운영 DATABASE_URL은 기본 verify-full TLS와 안전한 풀·타임아웃을 적용하고 쿼리 sslmode를 정리한다", () => {
    const env = loadEnv({
      NODE_ENV: "production",
      DATABASE_URL: pgUrl(
        "postgresql",
        "rds.ap-northeast-2.amazonaws.com:5432/hr_plexus?sslmode=verify-full",
      ),
      DATABASE_POOL_MAX: "20",
      DATABASE_STATEMENT_TIMEOUT_MS: "30000",
    });
    expect(env.production).toBe(true);
    expect(env.postgres).toMatchObject({
      host: "rds.ap-northeast-2.amazonaws.com",
      port: 5432,
      database: "hr_plexus",
      user: "hr",
      password: secretPass,
      isLoopback: false,
      sslMode: "verify-full",
      caCert: null,
      poolMax: 20,
      statementTimeoutMs: 30000,
    });
  });

  it("위치 확인 설정의 오타는 요청이 아니라 시작할 때 막는다", () => {
    expect(() => loadEnv({ ATTENDANCE_LOCATION_MODE: "on" })).toThrow(/ATTENDANCE_LOCATION_MODE/);
  });

  it("운영 원격 DB에서 TLS 비활성화·위험 쿼리 파라미터(ssl/host/options/중복 sslmode)를 차단하고 비밀번호를 노출하지 않는다", () => {
    const remoteUrl = pgUrl("postgres", "db.internal:5432/hr_plexus");
    const loopbackUrl = pgUrl("postgres", "127.0.0.1:5432/hr_plexus");
    for (const source of [
      { NODE_ENV: "production", DATABASE_URL: remoteUrl, DATABASE_SSL_MODE: "disable" },
      { NODE_ENV: "production", DATABASE_URL: `${remoteUrl}?sslmode=disable` },
      { NODE_ENV: "production", DATABASE_URL: `${remoteUrl}?SSLMODE=disable` },
      { NODE_ENV: "production", DATABASE_URL: `${remoteUrl}?sslmode=prefer` },
      { NODE_ENV: "production", DATABASE_URL: `${remoteUrl}%ZZ` },
      { NODE_ENV: "production", DATABASE_URL: `${remoteUrl}?ssl=0` },
      { NODE_ENV: "production", DATABASE_URL: `${remoteUrl}?ssl=no-verify` },
      { NODE_ENV: "production", DATABASE_URL: `${remoteUrl}?sslmode=verify-full&sslmode=disable` },
      {
        NODE_ENV: "production",
        DATABASE_URL: `${loopbackUrl}?host=rds.internal`,
        DATABASE_SSL_MODE: "disable",
      },
      { NODE_ENV: "production", DATABASE_URL: `${remoteUrl}?options=-c%20statement_timeout=0` },
      {
        NODE_ENV: "production",
        DATABASE_URL: `${remoteUrl}?sslmode=require`,
        DATABASE_SSL_MODE: "verify-full",
      },
      { NODE_ENV: "production", DATABASE_URL: pgUrl("mysql", "db.internal/hr_plexus") },
      { NODE_ENV: "production", DATABASE_URL: pgUrl("postgres", "db.internal/") },
      { NODE_ENV: "production", DATABASE_URL: `${remoteUrl}\n` },
    ]) {
      let msg = "";
      try {
        loadEnv(source);
      } catch (e) {
        expect(e).toBeInstanceOf(EnvError);
        msg = (e as Error).message;
      }
      expect(msg.length).toBeGreaterThan(0);
      expect(msg).not.toContain(secretPass);
    }
  });

  it("로컬 loopback PostgreSQL은 명시적 disable을 허용하고 CA 인증서·풀 상한을 검증한다", () => {
    const localProd = loadEnv({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://postgres@127.0.0.1:5432/hr_plexus",
      DATABASE_SSL_MODE: "disable",
    });
    expect(localProd.postgres?.sslMode).toBe("disable");
    expect(localProd.postgres?.isLoopback).toBe(true);

    const ipv6Prod = loadEnv({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://postgres@[::1]:5432/hr_plexus",
      DATABASE_SSL_MODE: "disable",
    });
    expect(ipv6Prod.postgres?.host).toBe("::1");
    expect(ipv6Prod.postgres?.isLoopback).toBe(true);

    const withCa = loadEnv({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://hr@rds.example.com:5432/hr_plexus",
      DATABASE_CA_CERT: "-----BEGIN CERTIFICATE-----\\nMIIB\\n-----END CERTIFICATE-----",
    });
    expect(withCa.postgres?.caCert).toContain("\nMIIB\n");

    expect(() =>
      loadEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://hr@rds.example.com:5432/hr_plexus",
        DATABASE_CA_CERT: "not-a-pem",
      }),
    ).toThrow("DATABASE_CA_CERT");
    expect(() =>
      loadEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://postgres@127.0.0.1:5432/hr_plexus",
        DATABASE_SSL_MODE: "disable",
        DATABASE_CA_CERT: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----",
      }),
    ).toThrow("DATABASE_CA_CERT");
    expect(() =>
      loadEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://hr@rds.example.com:5432/hr_plexus",
        DATABASE_SSL_MODE: "require",
        DATABASE_CA_CERT: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----",
      }),
    ).toThrow("DATABASE_CA_CERT");
    expect(() =>
      loadEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://hr@rds.example.com:5432/hr_plexus",
        DATABASE_POOL_MAX: "0",
      }),
    ).toThrow("DATABASE_POOL_MAX");
    expect(() =>
      loadEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://hr@rds.example.com:5432/hr_plexus",
        DATABASE_STATEMENT_TIMEOUT_MS: "500",
      }),
    ).toThrow("DATABASE_STATEMENT_TIMEOUT_MS");
  });

  it("운영 금지 개발·시험 전용 변수를 감지한다", () => {
    expect(forbiddenProdEnvVars({})).toEqual([]);
    expect(
      forbiddenProdEnvVars({
        POSTGRES_TEST_URL: "postgresql://postgres@localhost:5432/hr_plexus_test",
        AI_EVALUATION_MODE: "openai",
      }),
    ).toEqual(["AI_EVALUATION_MODE", "POSTGRES_TEST_URL"]);
  });
});

describe("채용 접수 설정", () => {
  const key = (byte: number) => Buffer.alloc(32, byte).toString("base64");
  const valid = {
    ATS_ACTIVE_KEY_VERSION: "v1",
    ATS_ENCRYPTION_KEYS: JSON.stringify({ v1: key(1) }),
    ATS_LOOKUP_KEY: key(2),
  };
  it("개발에서만 열리고 운영에서는 닫힌다", () => {
    expect(atsApplyMode({})).toBe("mock");
    expect(atsApplyMode({ NODE_ENV: "production" })).toBe("disabled");
    expect(() => atsApplyMode({ NODE_ENV: "production", ATS_APPLY_MODE: "mock" })).toThrow();
    expect(() => atsApplyMode({ ATS_APPLY_MODE: "live" })).toThrow();
  });
  it("키가 없거나 형식이 다르면 값을 밝히지 않고 멈춘다", () => {
    expect(atsKeys(valid).lookup).toHaveLength(32);
    for (const over of [
      { ATS_LOOKUP_KEY: "" },
      { ATS_LOOKUP_KEY: "secret-value" },
      { ATS_ENCRYPTION_KEYS: "{}" },
    ]) {
      let message = "";
      try {
        atsKeys({ ...valid, ...over });
      } catch (error) {
        message = String(error);
      }
      expect(message).toContain("ATS_");
      expect(message).not.toContain("secret-value");
    }
    expect(atsProxyToken({})).toBeNull();
    expect(() => atsProxyToken({ ATS_PROXY_TOKEN: "short" })).toThrow();
  });
});
