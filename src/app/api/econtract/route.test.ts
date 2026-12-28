import { beforeEach, expect, test, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  session: vi.fn(),
  live: vi.fn(),
  factor: vi.fn(),
  notify: vi.fn(),
  employees: vi.fn(),
  signer: vi.fn(),
  act: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("../../session", () => ({
  currentSession: stubs.session,
  sessionToken: async () => "synthetic-token",
}));
vi.mock("@/modules/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth")>()),
  withLiveSession: stubs.live,
  SecondFactor: class {
    require = stubs.factor;
  },
}));
vi.mock("@/modules/econtract", async (importOriginal) => {
  const record =
    (name: string) =>
    (_: unknown, ...rest: unknown[]) =>
      stubs.act(name, ...rest);
  return {
    ...(await importOriginal<typeof import("@/modules/econtract")>()),
    ContractDrafts: class {
      create = record("create");
      revise = record("revise");
      cancel = record("cancel");
      request = record("request");
      renew = record("renew");
    },
    ContractConsents: class {
      requestWithdrawal = record("requestWithdrawal");
      resolveWithdrawal = record("resolveWithdrawal");
    },
    contractExpiry: {
      end: record("expiryEnd"),
      snooze: record("expirySnooze"),
    },
    ContractSigning: class {
      sign = record("sign");
      decline = record("decline");
      checkEmployeePhone = record("checkEmployeePhone");
      employeePersonalEmail = record("employeePersonalEmail");
      recall = record("recall");
      signBatch = record("signBatch");
      recallBatch = record("recallBatch");
    },
    ContractTemplates: class {
      save = record("save");
      stop = record("stop");
    },
    ContractDocuments: class {
      verify = record("verify");
    },
    notifyContract: stubs.notify,
    notifyBatchEmployees: stubs.employees,
    notifyBatchSigner: stubs.signer,
    contractBatchViews: { get: record("batch") },
    contractViews: { employees: record("employees"), signers: record("signers") },
  };
});

import { AuthError } from "@/modules/auth";
import { ContractError } from "@/modules/econtract";
import { POST } from "./[operation]/route";

function call(operation: string, input: unknown = {}, origin: string | null = "http://localhost") {
  const body = JSON.stringify(input);
  return POST(
    new Request(`http://localhost/api/econtract/${operation}`, {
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
  stubs.live.mockImplementation(async (_db, _token, fn) => fn({}, { userId: "synthetic" }));
  stubs.act.mockResolvedValue({ id: "합성" });
  stubs.notify.mockResolvedValue("mocked");
  stubs.employees.mockResolvedValue({ sent: 2, failed: 0 });
  stubs.signer.mockResolvedValue("mocked");
});

test("묶음 서명은 직원에게, 묶음 재전송은 고른 쪽에만 알리고 취소는 알리지 않는다", async () => {
  const { expectedRevision: _, deliverTo: __, kakaoPhone: ___, ...sign } = SIGN;
  const input = { ...sign, digest: "d" };
  expect((await call("sign-batch", input)).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("signBatch", { userId: "synthetic" }, input, {
    ip: null,
    browser: expect.any(String),
  });
  expect([stubs.employees.mock.calls.length, stubs.notify.mock.calls.length]).toEqual([1, 0]);
  expect((await call("resend-batch", { id: "x", party: "company" })).status).toBe(200);
  expect(stubs.signer).toHaveBeenCalledWith(expect.any(Function), "x", { resend: true });
  expect((await call("resend-batch", { id: "x", party: "employee" })).status).toBe(200);
  expect(stubs.employees).toHaveBeenCalledTimes(2);
  expect((await call("resend-batch", { id: "x", party: "other" })).status).toBe(400);
  expect((await call("recall-batch", { id: "x", reason: "합성" })).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("recallBatch", "x", "합성");
  // 인증이 틀리면 알리지 않는다. 취소와 재전송에는 2단계 인증이 필요하다.
  stubs.act.mockResolvedValueOnce(new AuthError("WRONG_PASSWORD", "합성 실패"));
  expect((await call("sign-batch", input)).status).toBe(400);
  stubs.factor.mockRejectedValueOnce(new AuthError("SECOND_FACTOR_REQUIRED", "합성"));
  expect((await call("recall-batch", { id: "x", reason: "합성" })).status).toBe(400);
  stubs.factor.mockRejectedValueOnce(new AuthError("SECOND_FACTOR_REQUIRED", "합성"));
  expect((await call("resend-batch", { id: "x", party: "employee" })).status).toBe(400);
  expect(stubs.employees).toHaveBeenCalledTimes(2);
  expect(stubs.signer).toHaveBeenCalledTimes(1);
  stubs.factor.mockReset();
});

test("정해진 항목만 업무로 넘기고 응답을 저장하지 않게 한다", async () => {
  const response = await call("request", { id: "x", expectedRevision: 2, days: 7 });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(stubs.act).toHaveBeenCalledWith("request", "x", 2, 7);
  await call("create", {
    employeeId: "a",
    employeeUserId: "b",
    companySignerId: "c",
    template: { id: null },
    content: { values: {} },
  });
  expect(stubs.act).toHaveBeenLastCalledWith("create", {
    employeeId: "a",
    employeeUserId: "b",
    companySignerId: "c",
    template: { id: null },
    content: { values: {} },
  });
  // 직원 단독 서명 서식은 companySignerId: null을 허용한다(C2).
  expect(
    (
      await call("create", {
        employeeId: "a",
        employeeUserId: "b",
        companySignerId: null,
        template: { id: null, kind: "privacy-consent", revision: 1 },
        content: { values: {} },
      })
    ).status,
  ).toBe(200);
});

test("서식 저장과 중지도 정해진 항목만 넘긴다", async () => {
  const input = { id: null, kind: "employment", expectedRevision: 1, name: "합성", content: {} };
  expect((await call("save-template", input)).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("save", input);
  expect((await call("stop-template", { id: "x", expectedRevision: 3 })).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("stop", "x", 3);
});

const SIGN = {
  id: "x",
  expectedRevision: 1,
  consent: true,
  signature: { type: "typed", name: "합성" },
  deliverTo: "private@synthetic.test",
  kakaoPhone: "010-1234-5678",
  password: "합성",
  phoneCheck: "mock",
  code: null,
};
test("서명·거절·요청 취소도 정해진 항목만 넘기고 접속 정보는 서버가 붙인다", async () => {
  expect((await call("sign", SIGN)).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("sign", { userId: "synthetic" }, SIGN, {
    ip: null,
    browser: expect.any(String),
  });
  // 동의서 서명 시 consentChoice도 그대로 업무로 넘긴다(C4).
  const consentSign = { ...SIGN, consentChoice: "declined" };
  expect((await call("sign", consentSign)).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("sign", { userId: "synthetic" }, consentSign, {
    ip: null,
    browser: expect.any(String),
  });
  await call("decline", { id: "x", expectedRevision: 1, reason: "합성" });
  expect(stubs.act).toHaveBeenLastCalledWith("decline", "x", 1, "합성");
  expect((await call("check-phone", { id: "x", phone: "010-1234-5678" })).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("checkEmployeePhone", "x", "010-1234-5678");
  expect((await call("personal-email", { id: "x" })).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("employeePersonalEmail", "x");
  await call("recall", { id: "x", expectedRevision: 1, reason: "합성" });
  expect(stubs.act).toHaveBeenLastCalledWith("recall", "x", 1, "합성");
  expect((await call("expiry-renew", { id: "x", note: "갱신" })).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("renew", "x", "갱신");
  expect((await call("expiry-end", { id: "x", note: "종료" })).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("expiryEnd", "x", "종료");
  expect(
    (await call("expiry-snooze", { id: "x", remindOn: "2027-01-10", note: "보류" })).status,
  ).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("expirySnooze", "x", "2027-01-10", "보류");
  expect((await call("consent-withdraw-request", { id: "x", note: "철회 메모" })).status).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("requestWithdrawal", "x", "철회 메모");
  expect(
    (
      await call("consent-withdraw-resolve", {
        id: "x",
        resolution: "retained_legal",
        legalReason: "법령 보관",
        hrNote: "내부 메모",
      })
    ).status,
  ).toBe(200);
  expect(stubs.act).toHaveBeenLastCalledWith("resolveWithdrawal", "x", "retained_legal", {
    legalReason: "법령 보관",
    hrNote: "내부 메모",
  });
});

test("쓰기는 2단계 인증 전에 거부하고, 검색·서명·거절만 예외다", async () => {
  stubs.factor.mockRejectedValue(new AuthError("SECOND_FACTOR_REQUIRED", "합성 인증 필요"));
  const id = { id: "x", expectedRevision: 1 };
  for (const [operation, input] of [
    ["create", {}],
    ["revise", id],
    ["request", { ...id, days: 7 }],
    ["cancel", id],
    ["recall", { ...id, reason: "합성" }],
    ["save-template", id],
    ["stop-template", id],
    ["resend", { id: "x" }],
    ["expiry-renew", { id: "x" }],
    ["expiry-end", { id: "x" }],
    ["expiry-snooze", { id: "x", remindOn: "2027-01-10" }],
    ["consent-withdraw-resolve", { id: "x", resolution: "stopped_deleted" }],
  ] as const) {
    const refused = await call(operation, input);
    expect([refused.status, await refused.json()], operation).toEqual([
      400,
      { error: "합성 인증 필요" },
    ]);
  }
  expect(stubs.act).not.toHaveBeenCalled();
  for (const [operation, input] of [
    ["employees", { query: "" }],
    ["signers", { query: "합성" }],
    ["sign", SIGN],
    ["decline", { ...id, reason: "합성" }],
    ["consent-withdraw-request", { id: "x", note: null }],
    ["verify", { hash: "0".repeat(64) }],
  ] as const)
    expect((await call(operation, input)).status, operation).toBe(200);
  stubs.factor.mockReset();
});

test("요청·서명·다시 보내기 뒤에만 메일을 보내고, 메일이 실패해도 업무 결과는 성공이다", async () => {
  stubs.notify.mockResolvedValue("failed");
  for (const [operation, input] of [
    ["request", { id: "x", expectedRevision: 1, days: 7 }],
    ["sign", SIGN],
    ["resend", { id: "x" }],
  ] as const) {
    const response = await call(operation, input);
    expect([response.status, (await response.json()).result.mail], operation).toEqual([
      200,
      "failed",
    ]);
    expect(stubs.notify).toHaveBeenLastCalledWith(expect.any(Function), "x", {
      resend: operation === "resend",
    });
  }
  expect(stubs.notify).toHaveBeenCalledTimes(3);
  await call("decline", { id: "x", expectedRevision: 1, reason: "합성" });
  await call("verify", { hash: "0".repeat(64) });
  stubs.act.mockRejectedValueOnce(new ContractError("CONFLICT", "합성 거절"));
  expect((await call("sign", SIGN)).status).toBe(400);
  expect(stubs.notify).toHaveBeenCalledTimes(3);
  stubs.notify.mockRejectedValueOnce(new ContractError("CONFLICT", "방금 시도함"));
  expect((await call("resend", { id: "x" })).status).toBe(400);
});

test("인증 실패를 돌려받으면 커밋이 끝난 뒤 거절한다", async () => {
  let committed = false;
  stubs.act.mockResolvedValueOnce(new AuthError("WRONG_PASSWORD", "비밀번호가 맞지 않습니다."));
  stubs.live.mockImplementationOnce(async (_db, _token, fn) => {
    const result = await fn({}, {});
    committed = true;
    return result;
  });
  const refused = await call("sign", SIGN);
  expect([refused.status, committed]).toEqual([400, true]);
  expect(await refused.json()).toEqual({ error: "비밀번호가 맞지 않습니다." });
});

test("다른 사이트·미인증·비밀번호 변경 대기·잘못된 입력은 업무 전에 거부한다", async () => {
  for (const origin of [null, "http://foreign.test", "https://localhost"])
    expect((await call("signers", { query: "합성" }, origin)).status).toBe(403);
  for (const session of [null, { mustChangePassword: true }]) {
    stubs.session.mockResolvedValueOnce(session);
    expect((await call("signers", { query: "합성" })).status).toBe(401);
  }
  for (const [operation, input] of [
    ["constructor", {}],
    ["get", { id: "x" }],
    ["request", { id: "x", expectedRevision: 1, days: 7, tenantId: "다른 회사" }],
    ["request", { id: "x", expectedRevision: 1, dueOn: "2030-01-01" }],
    ["request", { id: "x", expectedRevision: "1", days: 7 }],
    ["request", { id: "x", expectedRevision: 1, days: 7.5 }],
    ["cancel", { id: 1, expectedRevision: 1 }],
    ["revise", { id: "x", expectedRevision: 1, content: "x".repeat(140_000) }],
    [
      "save-template",
      { id: 1, kind: "employment", expectedRevision: 1, name: "합성", content: {} },
    ],
    ["save-template", { id: null, kind: "employment", name: "합성", content: {} }],
    ["stop-template", { id: null, expectedRevision: 1 }],
    ["consent-withdraw-request", { id: 123, note: "합성" }],
    ["consent-withdraw-resolve", { id: 123, resolution: "stopped_deleted" }],
    ["consent-withdraw-request", { id: "x", extra: 1 }],
  ] as const)
    expect((await call(operation, input)).status, operation).toBe(400);
  expect(stubs.act).not.toHaveBeenCalled();
});

test("예상한 거절만 이유를 알리고 내부 오류 내용은 싣지 않는다", async () => {
  stubs.act.mockRejectedValueOnce(new ContractError("CONFLICT", "합성 거절 이유"));
  const refused = await call("cancel", { id: "x", expectedRevision: 1 });
  expect([refused.status, await refused.json()]).toEqual([400, { error: "합성 거절 이유" }]);
  stubs.live.mockRejectedValueOnce(new AuthError("LOGIN_FAILED", "로그인을 다시 확인하세요."));
  expect((await call("cancel", { id: "x", expectedRevision: 1 })).status).toBe(400);
  stubs.act.mockRejectedValueOnce(new Error("합성 임금 3000000 내부 오류"));
  const failed = await call("cancel", { id: "x", expectedRevision: 1 });
  expect(failed.status).toBe(503);
  expect(await failed.text()).not.toContain("3000000");
});
