import { beforeEach, expect, test, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  session: vi.fn(),
  live: vi.fn(),
  original: vi.fn(),
  copy: vi.fn(),
  record: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("../../../../session", () => ({
  currentSession: stubs.session,
  sessionToken: async () => "synthetic-token",
}));
vi.mock("@/modules/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth")>()),
  withLiveSession: stubs.live,
}));
vi.mock("@/modules/econtract", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/econtract")>()),
  companyTime: async () => "2026-12-26 10:00:00",
  ContractDocuments: class {
    original = stubs.original;
    copy = stubs.copy;
    record = stubs.record;
  },
}));

import { ContractError } from "@/modules/econtract";
import { POST } from "./route";

function call(input: unknown, origin: string | null = "http://localhost") {
  const body = JSON.stringify(input);
  return POST(
    new Request("http://localhost/api/econtract/document/download", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
        ...(origin ? { origin } : {}),
      },
    }),
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  stubs.session.mockResolvedValue({ email: "a@synthetic.test", mustChangePassword: false });
  stubs.live.mockImplementation(async (_db, _token, fn) => fn({}, {}));
  stubs.original.mockResolvedValue({ number: "EC-20261226-ABCDEFGH", pdf: Buffer.from("원본") });
  stubs.copy.mockResolvedValue(Buffer.from("사본"));
});

test("사본을 기록한 뒤에만 내주고 저장하지 않게 한다", async () => {
  const response = await call({ id: "x", reason: null });
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer()).toString()).toBe("사본");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-disposition")).toBe(
    'attachment; filename="EC-20261226-ABCDEFGH.pdf"',
  );
  expect(stubs.copy).toHaveBeenCalledWith(Buffer.from("원본"), {
    email: "a@synthetic.test",
    at: "2026-12-26 10:00:00",
  });
  expect(stubs.record).toHaveBeenCalledWith({}, "x", Buffer.from("사본"), null);
});

test("기록하지 못하면 파일을 내주지 않고 내부 오류를 숨긴다", async () => {
  stubs.record.mockRejectedValueOnce(new ContractError("NOT_FOUND", "합성 권한 없음"));
  const refused = await call({ id: "x", reason: null });
  expect([refused.status, await refused.json()]).toEqual([400, { error: "합성 권한 없음" }]);
  stubs.original.mockRejectedValueOnce(new Error("합성 임금 3000000"));
  const failed = await call({ id: "x", reason: null });
  expect(failed.status).toBe(503);
  expect(await failed.text()).not.toContain("3000000");
});

test("다른 사이트·미인증·잘못된 입력은 읽기 전에 거부한다", async () => {
  for (const origin of [null, "http://foreign.test"])
    expect((await call({ id: "x" }, origin)).status).toBe(403);
  for (const session of [null, { mustChangePassword: true }]) {
    stubs.session.mockResolvedValueOnce(session);
    expect((await call({ id: "x" })).status).toBe(401);
  }
  for (const input of [{}, { id: 1 }, { id: "x", email: "다른 사람" }])
    expect((await call(input)).status).toBe(400);
  expect(stubs.original).not.toHaveBeenCalled();
});
