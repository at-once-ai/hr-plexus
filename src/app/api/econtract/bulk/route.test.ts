import { beforeEach, expect, test, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  session: vi.fn(),
  live: vi.fn(),
  factor: vi.fn(),
  notify: vi.fn(),
  notifyEmployees: vi.fn(),
  check: vi.fn(),
  request: vi.fn(),
  sheet: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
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
  ContractBulk: class {
    check = stubs.check;
    request = stubs.request;
    sheet = stubs.sheet;
  },
  notifyBatchSigner: stubs.notify,
  notifyBatchEmployees: stubs.notifyEmployees,
}));

import { AuthError } from "@/modules/auth";
import { ContractError } from "@/modules/econtract";
import { POST } from "./[step]/route";
import { GET } from "./template/route";

const OPTIONS = {
  template: { id: null, kind: "employment", revision: 1 },
  companySignerId: "x",
  companySignerName: null,
  common: {},
  days: 7,
};
async function call(
  step: string,
  options: unknown = OPTIONS,
  { origin = "http://localhost" as string | null, size = 3 } = {},
) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(size)], "합성.xlsx"));
  form.set("options", typeof options === "string" ? options : JSON.stringify(options));
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  return POST(
    new Request(`http://localhost/api/econtract/bulk/${step}`, {
      method: "POST",
      body,
      headers: {
        "content-type": encoded.headers.get("content-type") ?? "",
        "content-length": String(body.byteLength),
        ...(origin ? { origin } : {}),
      },
    }),
    { params: Promise.resolve({ step }) },
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  stubs.session.mockResolvedValue({ userId: "synthetic", mustChangePassword: false });
  stubs.live.mockImplementation(async (_db, _token, fn) => fn({}, { userId: "synthetic" }));
  stubs.factor.mockResolvedValue(undefined);
  stubs.check.mockResolvedValue({ ok: true, rows: [], digest: "d" });
  stubs.request.mockResolvedValue({ id: "묶음", count: 2, solo: false });
  stubs.sheet.mockResolvedValue({ name: "합성/서식", file: Buffer.from([1]) });
  stubs.notify.mockResolvedValue("mocked");
  stubs.notifyEmployees.mockResolvedValue({ sent: 2, failed: 0 });
});

test("검사는 메일 없이 결과만, 요청은 확인한 내용과 함께 넘기고 한 번 안내한다", async () => {
  const checked = await call("check");
  expect(checked.status).toBe(200);
  expect(checked.headers.get("cache-control")).toBe("private, no-store");
  expect(stubs.check).toHaveBeenCalledWith({}, new Uint8Array(3), OPTIONS);
  expect(stubs.notify).not.toHaveBeenCalled();
  const confirm = { digest: "d", amounts: true, duplicates: false };
  const response = await call("request", { ...OPTIONS, ...confirm });
  expect(await response.json()).toEqual({
    result: { id: "묶음", count: 2, solo: false, mail: "mocked" },
  });
  expect(stubs.request).toHaveBeenCalledWith({}, new Uint8Array(3), OPTIONS, confirm);
  expect(stubs.notify).toHaveBeenCalledOnce();
  expect(stubs.notifyEmployees).not.toHaveBeenCalled();

  // 직원 단독 서명 묶음(C6)은 회사 서명자 대신 직원들에게 바로 안내한다.
  stubs.request.mockResolvedValueOnce({ id: "단독묶음", count: 2, solo: true });
  const soloResponse = await call("request", {
    ...OPTIONS,
    template: { id: null, kind: "privacy-consent", revision: 1 },
    companySignerId: null,
    ...confirm,
  });
  expect(await soloResponse.json()).toEqual({
    result: { id: "단독묶음", count: 2, solo: true, mails: { sent: 2, failed: 0 }, mail: "mocked" },
  });
  expect(stubs.notifyEmployees).toHaveBeenCalledOnce();
  expect(stubs.notify).toHaveBeenCalledOnce();
});

test("다른 사이트·미로그인·2단계 인증 전·큰 파일·모르는 항목은 업무 전에 거부한다", async () => {
  for (const origin of [null, "https://evil.test"])
    expect((await call("request", OPTIONS, { origin })).status).toBe(403);
  expect((await call("other")).status).toBe(400);
  expect((await call("check", OPTIONS, { size: 2 * 1024 * 1024 + 1 })).status).toBe(413);
  for (const options of [{ ...OPTIONS, extra: 1 }, "[]", "{", "null"])
    expect((await call("check", options)).status).toBe(400);
  stubs.factor.mockRejectedValue(new AuthError("SECOND_FACTOR_REQUIRED", "합성 인증 필요"));
  for (const step of ["check", "request"]) expect((await call(step)).status).toBe(400);
  stubs.session.mockResolvedValue(null);
  expect((await call("request")).status).toBe(401);
  expect((await GET(new Request("http://localhost/x?template=employment"))).status).toBe(401);
  expect(stubs.check).not.toHaveBeenCalled();
  expect(stubs.request).not.toHaveBeenCalled();
  expect(stubs.notify).not.toHaveBeenCalled();
});

test("업무 거절은 사유를, 내부 오류는 숨긴 문구를 돌려준다", async () => {
  stubs.request.mockRejectedValueOnce(new ContractError("CONFLICT", "합성 충돌"));
  const refused = await call("request");
  expect([refused.status, await refused.json()]).toEqual([400, { error: "합성 충돌" }]);
  stubs.request.mockRejectedValueOnce(new Error("비밀 내부 오류"));
  const failed = await call("request");
  expect(failed.status).toBe(503);
  expect(JSON.stringify(await failed.json())).not.toContain("비밀");
});

test("양식 이름에 파일 이름으로 쓸 수 없는 글자를 넣지 않는다", async () => {
  const response = await GET(new Request("http://localhost/x?template=employment"));
  expect(response.status).toBe(200);
  expect(stubs.sheet).toHaveBeenCalledWith({}, "employment");
  expect(decodeURIComponent(response.headers.get("content-disposition") ?? "")).toContain(
    "일괄등록_합성 서식.xlsx",
  );
});
