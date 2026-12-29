import { beforeEach, expect, test, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  apply: vi.fn(),
  finish: vi.fn(),
  confirm: vi.fn(),
  attach: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/modules/ats", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ats")>()),
  CareerIntake: class {
    apply = stubs.apply;
    finish = stubs.finish;
    confirm = stubs.confirm;
    attach = stubs.attach;
  },
}));

import { AtsError } from "@/modules/ats";
import { POST } from "./[operation]/route";
import { POST as upload } from "./file/route";

const ORIGIN = "http://localhost:3100";
const send = (operation: string, body: unknown, headers: Record<string, string> = {}) => {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return POST(
    new Request(`${ORIGIN}/api/careers/${operation}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(text)),
        ...headers,
      },
      body: text,
    }),
    { params: Promise.resolve({ operation }) },
  );
};
const application = {
  slug: "co",
  postingId: "p",
  version: 2,
  ticket: "t",
  consent: true,
  notice: "v",
  application: { name: "합성" },
};
const none = () => {
  for (const stub of Object.values(stubs)) expect(stub).not.toHaveBeenCalled();
};

beforeEach(() => vi.resetAllMocks());

test("다른 사이트, 모르는 처리, 허용하지 않은 항목, 큰 요청을 거부한다", async () => {
  expect((await send("apply", application, { origin: "https://evil.example" })).status).toBe(403);
  expect((await send("constructor", {})).status).toBe(404);
  expect((await send("apply", { ...application, tenantId: "x" })).status).toBe(400);
  expect((await send("apply", { ...application, application: [] })).status).toBe(400);
  expect((await send("confirm", { slug: "co", token: "x".repeat(5000) })).status).toBe(400);
  none();
});

test("접수 처리를 부르고 저장하지 못하게 하는 머리글을 붙인다", async () => {
  const response = await send("apply", application, { "x-ats-client-ip": "203.0.113.9" });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  // 증명 없이 보낸 접속 주소는 믿지 않는다.
  expect(stubs.apply).toHaveBeenCalledWith(
    "co",
    "unknown",
    expect.objectContaining({ version: 2 }),
  );
});

test("업무 오류는 상태 코드로, 내부 오류는 일반 문구로 답하고 기록하지 않는다", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const [code, status] of [
    ["LIMITED", 429],
    ["CONFLICT", 409],
    ["BUSY", 503],
    ["GONE", 410],
  ] as const) {
    stubs.confirm.mockRejectedValueOnce(new AtsError(code, "안내"));
    const response = await send("confirm", { slug: "co", token: "t" });
    expect([response.status, await response.json()]).toEqual([status, { error: "안내" }]);
  }
  stubs.apply.mockRejectedValueOnce(new Error("insert ... 비밀이름"));
  const failed = await send("apply", application);
  expect(failed.status).toBe(500);
  expect(JSON.stringify(await failed.json())).not.toContain("비밀이름");
  // 어디서 난 어떤 종류의 오류인지만 남는다.
  expect(log.mock.calls).toEqual([["[careers]", "apply", "UNKNOWN"]]);
});

test("첨부는 출처와 크기를 확인하고, 서비스가 허락한 뒤에만 읽는다", async () => {
  const file = (headers: Record<string, string>) =>
    upload(
      new Request(`${ORIGIN}/api/careers/file`, {
        method: "POST",
        headers: {
          "x-career-slug": "co",
          "x-career-ticket": "t",
          "x-career-file": "1",
          ...headers,
        },
        body: "x",
      }),
    );
  expect((await file({})).status).toBe(403);
  none();
  stubs.attach.mockImplementation((_s, _c, _t, _n, read) => read());
  const big = await file({
    origin: ORIGIN,
    "content-length": String(11 * 1024 * 1024),
    "content-type": "multipart/form-data; boundary=x",
  });
  expect(big.status).toBe(400);
  expect((await big.json()).error).toContain("10MB");
  expect(stubs.attach.mock.calls[0].slice(0, 4)).toEqual(["co", "unknown", "t", 1]);
});
