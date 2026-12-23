import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EnvError, econtractKeys } from "@/config/env";
import { seal, unseal } from "./crypto";

describe("전자계약 별도 키와 표준 봉투 기능 정확성", () => {
  it("별도 환경변수만 읽고 값 없는 오류를 반환한다", () => {
    const value = randomBytes(32).toString("base64");
    expect(
      econtractKeys({
        ECONTRACT_ACTIVE_KEY_VERSION: "test",
        ECONTRACT_ENCRYPTION_KEYS: JSON.stringify({ test: value }),
      }).keys.get("test")?.length,
    ).toBe(32);
    try {
      econtractKeys({
        HRIS_ACTIVE_KEY_VERSION: "test",
        HRIS_ENCRYPTION_KEYS: JSON.stringify({ test: value }),
      });
      throw new Error("오류 누락");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      expect(String(error)).not.toContain(value);
    }
  });
  it("본문 왕복 및 고객사/문서/판 주소 결합을 확인한다", () => {
    const keys = { active: "test", keys: new Map([["test", randomBytes(32)]]) };
    const address = { tenant: "tenant", document: "document", revision: 1 };
    const envelope = seal({ text: "합성 본문" }, address, keys);
    expect(JSON.stringify(envelope)).not.toContain("합성 본문");
    expect(unseal(envelope, address, keys)).toEqual({ text: "합성 본문" });
    for (const patch of [{ tenant: "other" }, { document: "other" }, { revision: 2 }])
      expect(() => unseal(envelope, { ...address, ...patch }, keys)).toThrow();
    expect(() => unseal(envelope, address, { active: "other", keys: new Map() })).toThrow();
  });
});
