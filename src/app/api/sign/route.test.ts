import { beforeEach, expect, test, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  cookie: vi.fn(),
  act: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: stubs.cookie }) }));
vi.mock("@/modules/econtract", async (importOriginal) => {
  const record =
    (name: string) =>
    async (...rest: unknown[]) =>
      stubs.act(name, ...rest);
  return {
    ...(await importOriginal<typeof import("@/modules/econtract")>()),
    ContractExternal: class {
      open = record("open");
      verify = record("verify");
      sign = record("sign");
      decline = record("decline");
      leave = record("leave");
      download = record("download");
    },
  };
});

import { ContractError } from "@/modules/econtract";
import { POST } from "./[operation]/route";

function call(operation: string, input: unknown = {}, origin: string | null = "http://localhost") {
  const body = JSON.stringify(input);
  return POST(
    new Request(`http://localhost/api/sign/${operation}`, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
        ...(origin ? { origin } : {}),
      },
    }),
    { params: Promise.resolve({ operation }) },
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  stubs.cookie.mockImplementation((name: string) =>
    name === "hr_sign" ? { value: "세션" } : undefined,
  );
  stubs.act.mockResolvedValue({ ok: 1 });
});

test("본인 확인 값은 쿠키로만 주고 응답 본문에는 넣지 않는다", async () => {
  stubs.act.mockResolvedValue("비밀값");
  const response = await call("verify", { token: "t", notice: true, name: "합성", phone: "010" });
  expect(stubs.act).toHaveBeenCalledWith("verify", "t", {
    notice: true,
    name: "합성",
    phone: "010",
  });
  const cookie = decodeURIComponent(response.headers.get("set-cookie") ?? "");
  expect(cookie).toMatch(/hr_sign=비밀값;.*HttpOnly/i);
  expect(cookie).toMatch(/SameSite=strict/i);
  expect(await response.text()).not.toContain("비밀값");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

test("정해진 항목만 넘기고 직원 로그인 쿠키는 읽지 않는다", async () => {
  const input = {
    id: "계약",
    expectedRevision: 1,
    consent: true,
    signature: { type: "typed", name: "합성" },
    name: "합성",
    phone: "010",
  };
  expect((await call("sign", input)).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("sign", "세션", input, {
    ip: null,
    browser: expect.any(String),
  });
  for (const operation of ["decline", "leave"]) {
    const response = await call(
      operation,
      operation === "decline" ? { id: "계약", expectedRevision: 1, reason: "합성" } : {},
    );
    expect(response.headers.get("set-cookie")).toMatch(/hr_sign=;/);
  }
  expect(stubs.cookie.mock.calls.every(([name]) => name === "hr_sign")).toBe(true);
});

test("다른 사이트·모르는 처리·잘못된 항목은 업무 전에 거부하고 내부 오류는 숨긴다", async () => {
  for (const origin of [null, "https://evil.test"])
    expect((await call("open", { token: "t" }, origin)).status).toBe(403);
  for (const [operation, input] of [
    ["other", {}],
    ["open", { token: "t", extra: 1 }],
    ["sign", { expectedRevision: "1" }],
    ["decline", { reason: "합성" }],
  ] as const)
    expect((await call(operation, input)).status, operation).toBe(400);
  expect(stubs.act).not.toHaveBeenCalled();
  stubs.act.mockRejectedValueOnce(new ContractError("NOT_FOUND", "합성 만료"));
  expect(await (await call("open", { token: "t" })).json()).toEqual({ error: "합성 만료" });
  stubs.act.mockRejectedValueOnce(new Error("비밀 내부 오류"));
  const failed = await call("open", { token: "t" });
  expect(failed.status).toBe(503);
  expect(await failed.text()).not.toContain("비밀");
});
