import { beforeEach, expect, test, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  session: vi.fn(),
  live: vi.fn(),
  factor: vi.fn(),
  business: vi.fn(),
  convert: vi.fn(),
  create: vi.fn(),
  revise: vi.fn(),
  page: vi.fn(),
  received: vi.fn(),
  outside: vi.fn(),
  cookie: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: stubs.cookie }) }));
vi.mock("../../../session", () => ({
  currentSession: stubs.session,
  sessionToken: async () => "synthetic-token",
}));
vi.mock("@/modules/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth")>()),
  withLiveSession: stubs.live,
  withSession: (_db: unknown, _session: unknown, fn: (tx: unknown) => unknown) => fn({}),
  SecondFactor: class {
    require = stubs.factor;
  },
}));
vi.mock("@/modules/econtract", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/econtract")>()),
  requireBusiness: stubs.business,
  convertPdf: stubs.convert,
  ContractDrafts: class {
    createUpload = stubs.create;
    reviseUpload = stubs.revise;
    page = stubs.page;
  },
  ContractSigning: class {
    page = stubs.received;
  },
  ContractExternal: class {
    page = stubs.outside;
  },
}));

import { AuthError } from "@/modules/auth";
import { ContractError } from "@/modules/econtract";
import { GET as outsidePage } from "../../sign/page/route";
import { GET as page } from "../page/route";
import { POST } from "./route";

const INFO = { title: "합성", signerTitle: "대표", external: { name: "외주연" } };
const OPTIONS = { ...INFO, companySignerId: "x", companySignerName: null };
const FILE = { fileHash: "h", pages: [] };
async function call(
  options: unknown = OPTIONS,
  { origin = "http://localhost" as string | null, size = 3 } = {},
) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(size)], "합성.pdf"));
  form.set("options", typeof options === "string" ? options : JSON.stringify(options));
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  return POST(
    new Request("http://localhost/api/econtract/upload", {
      method: "POST",
      body,
      headers: {
        "content-type": encoded.headers.get("content-type") ?? "",
        "content-length": String(body.byteLength),
        ...(origin ? { origin } : {}),
      },
    }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  stubs.session.mockResolvedValue({
    tenantId: "회사",
    userId: "synthetic",
    mustChangePassword: false,
  });
  stubs.live.mockImplementation(async (_db, _token, fn) => fn({}, { userId: "synthetic" }));
  stubs.convert.mockResolvedValue(FILE);
  stubs.create.mockResolvedValue({ id: "계약", revision: 1 });
  stubs.revise.mockResolvedValue({ id: "계약", revision: 2 });
  stubs.cookie.mockImplementation((name: string) =>
    name === "hr_sign" ? { value: "세션" } : undefined,
  );
  const image = Buffer.from([0xff, 0xd8, 0xff]);
  stubs.page.mockResolvedValue(image);
  stubs.received.mockResolvedValue({ image, revision: 1 });
  stubs.outside.mockResolvedValue(image);
});

test("올리면 만들고, 계약 번호가 있으면 파일을 바꾸며, 바꾼 뒤 권한을 다시 확인한다", async () => {
  const created = await call();
  expect(await created.json()).toEqual({ result: { id: "계약", revision: 1 } });
  expect(created.headers.get("cache-control")).toBe("private, no-store");
  expect(stubs.convert).toHaveBeenCalledWith(
    new Uint8Array(3),
    { tenant: "회사", user: "synthetic" },
    expect.any(AbortSignal),
  );
  expect(stubs.create).toHaveBeenCalledWith({}, OPTIONS, FILE);
  expect(stubs.business).toHaveBeenCalledTimes(2);
  expect(stubs.factor).toHaveBeenCalledTimes(2);
  await call({ ...INFO, id: "계약", expectedRevision: 1 });
  expect(stubs.revise).toHaveBeenCalledWith({}, "계약", 1, INFO, FILE);
  expect(stubs.create).toHaveBeenCalledOnce();
});

test("다른 사이트·큰 파일·모르는 항목·권한이나 인증이 없는 사람의 파일은 바꾸지 않는다", async () => {
  for (const origin of [null, "https://evil.test"])
    expect((await call(OPTIONS, { origin })).status).toBe(403);
  expect((await call(OPTIONS, { size: 10 * 1024 * 1024 + 1 })).status).toBe(413);
  for (const options of [{ ...OPTIONS, extra: 1 }, "[]", "{", "null", '{"title":1,"title":2}'])
    expect((await call(options)).status).toBe(400);
  stubs.business.mockRejectedValueOnce(new ContractError("NOT_FOUND", "합성 권한 없음"));
  expect((await call()).status).toBe(400);
  stubs.factor.mockRejectedValueOnce(new AuthError("SECOND_FACTOR_REQUIRED", "합성 인증 필요"));
  expect((await call()).status).toBe(400);
  for (const session of [null, { userId: "x", mustChangePassword: true }]) {
    stubs.session.mockResolvedValueOnce(session);
    expect((await call()).status).toBe(401);
  }
  expect(stubs.convert).not.toHaveBeenCalled();
  // 바꾸는 사이에 권한을 거두면 저장하지 않는다.
  stubs.business
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new ContractError("NOT_FOUND", "합성 권한 없음"));
  expect((await call()).status).toBe(400);
  expect(stubs.convert).toHaveBeenCalledOnce();
  expect(stubs.create).not.toHaveBeenCalled();
});

test("파일을 거절한 까닭은 알려 주고 내부 오류는 숨긴다", async () => {
  stubs.convert.mockRejectedValueOnce(new ContractError("INPUT", "합성 거절"));
  const refused = await call();
  expect([refused.status, await refused.json()]).toEqual([400, { error: "합성 거절" }]);
  stubs.convert.mockRejectedValueOnce(new Error("비밀 내부 오류"));
  const failed = await call();
  expect(failed.status).toBe(503);
  expect(JSON.stringify(await failed.json())).not.toContain("비밀");
});

test("쪽 그림은 저장하지 않게 주고, 받은 계약과 외부인은 각자의 길로만 연다", async () => {
  const ask = (query: string) => new Request(`http://localhost/x?${query}`);
  for (const [response, stub, args] of [
    [await page(ask("id=a&page=2")), stubs.page, [{}, "a", 2]],
    [await page(ask("id=a&page=2&view=received")), stubs.received, [{}, "a", 2]],
    [await outsidePage(ask("id=a&page=2")), stubs.outside, ["세션", "a", 2]],
  ] as const) {
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(stub).toHaveBeenCalledOnce();
    expect(stub).toHaveBeenCalledWith(...args);
  }
  stubs.page.mockRejectedValueOnce(new ContractError("NOT_FOUND", "합성"));
  expect((await page(ask("id=a&page=9"))).status).toBe(404);
  stubs.outside.mockRejectedValueOnce(new Error("비밀 내부 오류"));
  const failed = await outsidePage(ask("id=a&page=1"));
  expect([failed.status, await failed.text()]).toEqual([503, ""]);
  stubs.session.mockResolvedValueOnce(null);
  expect((await page(ask("id=a&page=1"))).status).toBe(401);
});
