import { expect, it } from "vitest";
import { accountKeys, identityCheckMode } from "./env";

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
