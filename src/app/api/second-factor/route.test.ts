import { beforeEach, expect, test, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  session: vi.fn(),
  live: vi.fn(),
  act: vi.fn(),
  remember: vi.fn(),
  forget: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("../../session", () => ({
  currentSession: stubs.session,
  sessionToken: async () => "synthetic-token",
  TRUST_COOKIE: "hr_trusted",
  trustCookieOptions: () => ({ httpOnly: true, sameSite: "strict", path: "/", maxAge: 60 }),
}));
vi.mock("@/modules/auth", async (importOriginal) => {
  const record = (name: string) => (_tx: unknown, _session: unknown, value: string) =>
    stubs.act(name, value);
  return {
    ...(await importOriginal<typeof import("@/modules/auth")>()),
    withLiveSession: stubs.live,
    rememberBrowser: stubs.remember,
    forgetBrowsers: stubs.forget,
    recordAudit: async () => undefined,
    SecondFactor: class {
      begin = record("begin");
      finish = record("finish");
      verify = record("verify");
      release = record("release");
    },
  };
});

import { AuthError } from "@/modules/auth";
import { POST } from "./[operation]/route";

function call(operation: string, input: unknown, origin: string | null = "http://localhost") {
  const body = JSON.stringify(input);
  return POST(
    new Request(`http://localhost/api/second-factor/${operation}`, {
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
  stubs.session.mockResolvedValue({ userId: "synthetic", mustChangePassword: false });
  stubs.live.mockImplementation(async (_db, _token, fn) => fn({}, {}));
  stubs.act.mockResolvedValue(null);
  stubs.remember.mockResolvedValue("remembered");
});

test("정해진 처리와 항목만 넘기고 응답을 저장하지 않게 한다", async () => {
  for (const [operation, input] of [
    ["begin", { password: "합성" }],
    ["finish", { code: "123456" }],
    ["verify", { code: "123456" }],
    ["release", { code: "123456" }],
  ] as const) {
    const response = await call(operation, input);
    expect(response.status, operation).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(stubs.act).toHaveBeenLastCalledWith(operation, Object.values(input)[0]);
  }
});

test("번호가 맞고 고른 경우에만 브라우저를 기억하고 값은 쿠키로만 준다", async () => {
  const cookie = (response: Response) => response.headers.get("set-cookie") ?? "";
  for (const operation of ["verify", "finish"]) {
    expect(cookie(await call(operation, { code: "123456" }))).toBe("");
    const response = await call(operation, { code: "123456", remember: true });
    expect(cookie(response)).toMatch(/hr_trusted=remembered;.*HttpOnly/i);
    expect(await response.text()).not.toContain("remembered");
  }
  stubs.remember.mockClear();
  stubs.act.mockResolvedValueOnce(new AuthError("SECOND_FACTOR_FAILED", "합성 실패"));
  expect(cookie(await call("verify", { code: "123456", remember: true }))).toBe("");
  expect(stubs.remember).not.toHaveBeenCalled();
  expect(cookie(await call("forget", {}))).toMatch(/hr_trusted=;/);
  expect(stubs.forget).toHaveBeenCalledOnce();
});

test("다른 사이트·미인증·잘못된 입력은 처리 전에 거부한다", async () => {
  for (const origin of [null, "http://foreign.test"])
    expect((await call("verify", { code: "123456" }, origin)).status).toBe(403);
  for (const session of [null, { mustChangePassword: true }]) {
    stubs.session.mockResolvedValueOnce(session);
    expect((await call("verify", { code: "123456" })).status).toBe(401);
  }
  for (const [operation, input] of [
    ["constructor", {}],
    ["reset", { code: "123456" }],
    ["verify", {}],
    ["verify", { code: 123456 }],
    ["verify", { code: "1".repeat(101) }],
    ["verify", { code: "123456", userId: "다른 계정" }],
    ["begin", { code: "123456" }],
    ["verify", { code: "123456", remember: "true" }],
    ["release", { code: "123456", remember: true }],
    ["forget", { code: "123456" }],
  ] as const)
    expect((await call(operation, input)).status, operation).toBe(400);
  expect(stubs.act).not.toHaveBeenCalled();
});

test("인증 실패는 알리고 내부 오류 내용은 싣지 않는다", async () => {
  stubs.act.mockResolvedValueOnce(new AuthError("SECOND_FACTOR_FAILED", "합성 실패"));
  const refused = await call("verify", { code: "123456" });
  expect([refused.status, await refused.json()]).toEqual([400, { error: "합성 실패" }]);
  stubs.act.mockRejectedValueOnce(new Error("합성 비밀 내부 오류"));
  const failed = await call("verify", { code: "123456" });
  expect(failed.status).toBe(503);
  expect(await failed.text()).not.toContain("합성 비밀");
});
