import { describe, expect, test } from "vitest";
import {
  OperatorRequestError,
  operatorCookieOptions,
  operatorHostAllowed,
  operatorOriginAllowed,
  readOperatorJson,
} from "./shared";

function bodyRequest(body: string, length = Buffer.byteLength(body)) {
  return new Request("http://localhost:3000/operator/api/auth/login", {
    method: "POST",
    headers: { "content-length": String(length), "content-type": "application/json" },
    body,
  });
}

describe("운영사 HTTP 경계", () => {
  test("운영사 출처만 허용하고 쓰기 요청의 Origin 누락을 거부한다", () => {
    const source = { NODE_ENV: "development" };
    expect(
      operatorOriginAllowed(
        new Request("http://localhost:3000/operator/api/auth/login", {
          method: "POST",
          headers: { host: "localhost:3000", origin: "http://localhost:3000" },
        }),
        true,
        source,
      ),
    ).toBe(true);
    expect(
      operatorOriginAllowed(
        new Request("http://localhost:3000/operator/api/auth/login", { method: "POST" }),
        true,
        source,
      ),
    ).toBe(false);
    expect(
      operatorOriginAllowed(
        new Request("http://localhost:3000/operator/api/auth/login", {
          method: "POST",
          headers: { host: "localhost:3000", origin: "https://other.example" },
        }),
        true,
        source,
      ),
    ).toBe(false);
    expect(
      operatorOriginAllowed(
        new Request("http://localhost:3000/operator/api/auth/login", {
          method: "POST",
          headers: { host: "localhost:3000", origin: "http://localhost:3000/attacker" },
        }),
        true,
        source,
      ),
    ).toBe(false);
    expect(
      operatorHostAllowed(
        new Headers({
          host: "localhost:3000",
          "x-forwarded-host": "attacker.example",
        }),
        "http://localhost:3000",
        source,
      ),
    ).toBe(true);
    expect(
      operatorHostAllowed(
        new Headers({ host: "localhost:3000,attacker.example" }),
        "http://localhost:3000",
        source,
      ),
    ).toBe(false);
  });

  test("운영에서는 설정된 HTTPS 출처와 일치할 때만 연다", () => {
    const source = {
      NODE_ENV: "production",
      OPERATOR_ORIGIN: "https://operator.example.test",
    };
    expect(
      operatorOriginAllowed(
        new Request("https://operator.example.test/operator/api/tenants", {
          headers: { host: "operator.example.test" },
        }),
        false,
        source,
      ),
    ).toBe(true);
    expect(
      operatorHostAllowed(
        new Headers({
          host: "attacker.example.test",
          "x-forwarded-host": "operator.example.test",
          "x-forwarded-proto": "https",
        }),
        "https://operator.example.test/operator/api/tenants",
        source,
      ),
    ).toBe(false);
    expect(
      operatorHostAllowed(
        new Headers({
          host: "operator.example.test",
          "x-forwarded-host": "attacker.example.test",
          "x-forwarded-proto": "https",
        }),
        "https://operator.example.test/operator/api/tenants",
        source,
      ),
    ).toBe(true);
    expect(
      operatorHostAllowed(
        new Headers({
          host: "operator.example.test",
          "x-forwarded-host": "operator.example.test,attacker.example.test",
          "x-forwarded-proto": "https",
        }),
        "https://operator.example.test/operator/api/tenants",
        source,
      ),
    ).toBe(true);
    expect(
      operatorOriginAllowed(
        new Request("https://other.example.test/operator/api/tenants", {
          headers: { host: "other.example.test" },
        }),
        false,
        source,
      ),
    ).toBe(false);
    expect(() =>
      operatorOriginAllowed(new Request("https://operator.example.test"), false, {
        NODE_ENV: "production",
      }),
    ).toThrow();
  });

  test("인증 쿠키는 운영사 경로·Strict·HttpOnly이며 단계별 만료가 다르다", () => {
    expect(operatorCookieOptions("enroll", { NODE_ENV: "test" })).toEqual({
      httpOnly: true,
      secure: false,
      sameSite: "strict",
      path: "/operator",
      maxAge: 300,
    });
    expect(operatorCookieOptions("session", { NODE_ENV: "production" })).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/operator",
      maxAge: 8 * 60 * 60,
    });
  });

  test("업무별 크기는 승인된 한글·이스케이프를 수용하고 인증 상한은 유지한다", async () => {
    const escaped = `{"body":"${"\\ud83d\\ude00".repeat(5000)}"}`;
    await expect(
      readOperatorJson(bodyRequest(escaped), ["body"], "announcement"),
    ).resolves.toMatchObject({ body: "😀".repeat(5000) });
    await expect(readOperatorJson(bodyRequest(escaped), ["body"])).rejects.toMatchObject({
      status: 413,
    });
    await expect(
      readOperatorJson(bodyRequest("{}", 65_537), [], "announcement"),
    ).rejects.toMatchObject({ status: 413 });
    await expect(readOperatorJson(bodyRequest("{}", 16_385), [], "mutation")).rejects.toMatchObject(
      { status: 413 },
    );
  });

  test("JSON 입력 크기·필드·객체 모양을 제한한다", async () => {
    await expect(
      readOperatorJson(bodyRequest('{"email":"a@example.test"}'), ["email"]),
    ).resolves.toEqual({
      email: "a@example.test",
    });
    await expect(
      readOperatorJson(bodyRequest('{"email":"a","extra":true}'), ["email"]),
    ).rejects.toBeInstanceOf(OperatorRequestError);
    await expect(
      readOperatorJson(bodyRequest('{"email":"first","email":"second"}'), ["email"]),
    ).rejects.toBeInstanceOf(OperatorRequestError);
    await expect(
      readOperatorJson(bodyRequest('{"email":"first","em\\u0061il":"second"}'), ["email"]),
    ).rejects.toBeInstanceOf(OperatorRequestError);
    await expect(
      readOperatorJson(bodyRequest('{"__proto__":{"email":"hidden"}}'), ["email"]),
    ).rejects.toBeInstanceOf(OperatorRequestError);
    await expect(readOperatorJson(bodyRequest("[]"), ["email"])).rejects.toBeInstanceOf(
      OperatorRequestError,
    );
    await expect(readOperatorJson(bodyRequest("{}", 5000), ["email"])).rejects.toMatchObject({
      status: 413,
    });
    await expect(
      readOperatorJson(
        new Request("http://localhost:3000/operator/api/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
        ["email"],
      ),
    ).rejects.toBeInstanceOf(OperatorRequestError);
    await expect(readOperatorJson(bodyRequest("{}", 3), ["email"])).rejects.toBeInstanceOf(
      OperatorRequestError,
    );
    await expect(readOperatorJson(bodyRequest("abc", 2), ["email"])).rejects.toMatchObject({
      status: 413,
    });
  });
});
