import { randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { helpdeskKeyDbPath, helpdeskKeys } from "@/config/env";
import { decryptRegulation, encryptRegulation } from "./crypto";

test("키 도구는 명시적 DB 경로 없이는 기본 개발DB를 선택하지 않는다", () => {
  expect(() => helpdeskKeyDbPath({})).toThrow(/PGLITE_DATA_DIR/);
  expect(() => helpdeskKeyDbPath({ PGLITE_DATA_DIR: "  " })).toThrow(/PGLITE_DATA_DIR/);
  expect(helpdeskKeyDbPath({ PGLITE_DATA_DIR: "./.data/synthetic-key-test" })).toBe(
    "./.data/synthetic-key-test",
  );
});

test("규정 암호문은 고객사·문서·버전에 결합하고 변조/키누락 때 평문으로 대체하지 않는다", () => {
  const keys = helpdeskKeys({
    HELPDESK_ACTIVE_KEY_VERSION: "test",
    HELPDESK_ENCRYPTION_KEYS: JSON.stringify({ test: randomBytes(32).toString("base64") }),
  });
  const at = { tenant: randomUUID(), document: randomUUID(), version: randomUUID() };
  const sealed = encryptRegulation({ title: "합성 원문" }, at, keys);
  expect(decryptRegulation(sealed, at, keys)).toEqual({ title: "합성 원문" });
  expect(
    decryptRegulation(
      sealed,
      {
        tenant: at.tenant.toUpperCase(),
        document: at.document.toUpperCase(),
        version: at.version.toUpperCase(),
      },
      keys,
    ),
  ).toEqual({ title: "합성 원문" });
  for (const patch of [
    { tenant: randomUUID() },
    { document: randomUUID() },
    { version: randomUUID() },
  ])
    expect(() => decryptRegulation(sealed, { ...at, ...patch }, keys)).toThrow(/키 설정/);
  expect(() => decryptRegulation({ ...sealed, ciphertext: "AAAA" }, at, keys)).toThrow(/키 설정/);
  expect(() => decryptRegulation(sealed, at, { active: "missing", keys: new Map() })).toThrow(
    /키 설정/,
  );
});
test("규정 키 설정 오류는 별도 환경변수 이름만 알려준다", () => {
  expect(() =>
    helpdeskKeys({
      HELPDESK_ACTIVE_KEY_VERSION: "test",
      HELPDESK_ENCRYPTION_KEYS: '{"test":"비밀값형식오류"}',
    }),
  ).toThrow(/HELPDESK_ACTIVE_KEY_VERSION/);
  expect(() => helpdeskKeys({})).toThrow(/HELPDESK_ENCRYPTION_KEYS/);
});
