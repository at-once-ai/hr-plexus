import { describe, expect, it } from "vitest";
import { checkProdEnv } from "./prod-preflight";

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
