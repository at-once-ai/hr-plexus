import { beforeEach, expect, test, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  session: vi.fn(),
  token: vi.fn(),
  liveSession: vi.fn(),
  create: vi.fn(),
  balance: vi.fn(),
  save: vi.fn(),
  stop: vi.fn(),
  list: vi.fn(),
  other: vi.fn(),
  converse: vi.fn(),
  existing: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("../../session", () => ({ currentSession: stubs.session, sessionToken: stubs.token }));
vi.mock("@/modules/helpdesk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/helpdesk")>()),
  HelpdeskConversationEngine: class {
    converse = stubs.converse;
  },
  inquiries: { create: stubs.create },
  helpdeskCredits: { balance: stubs.balance, checkExisting: stubs.existing },
  policyPackageDrafts: {
    saveDraft: stubs.save,
    preview: (_: unknown, ...rest: unknown[]) => stubs.other("preview", ...rest),
  },
  policyPackagePublisher: {
    stop: stubs.stop,
    publish: (_: unknown, ...rest: unknown[]) => stubs.other("publish", ...rest),
    confirmCase: (_: unknown, ...rest: unknown[]) => stubs.other("confirmCase", ...rest),
  },
  policyPackageViews: {
    list: stubs.list,
    ...Object.fromEntries(
      ["state", "bundle", "history", "edit", "cases", "readCase", "check"].map((name) => [
        name,
        (_: unknown, ...rest: unknown[]) => stubs.other(name, ...rest),
      ]),
    ),
  },
  withHelpdeskSession: stubs.liveSession,
}));

import { AuthError } from "@/modules/auth";
import { POST } from "./[operation]/route";

function call(
  operation: string,
  input: unknown = {},
  origin: string | null = "http://localhost:3100",
) {
  const body = JSON.stringify(input);
  const request = new Request(`http://localhost:3100/api/helpdesk/${operation}`, {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      ...(origin ? { origin } : {}),
    },
  });
  return POST(request, { params: Promise.resolve({ operation }) });
}
beforeEach(() => {
  vi.clearAllMocks();
  stubs.session.mockResolvedValue({ userId: "synthetic", mustChangePassword: false });
  stubs.token.mockResolvedValue("synthetic-token");
  stubs.liveSession.mockImplementation(async (_db, _token, fn) => fn({}));
});
test("Origin 누락·다른 스킴/호스트와 미인증·비밀번호변경 대기는 거부한다", async () => {
  for (const origin of [null, "http://foreign.test", "https://localhost:3100"])
    expect((await call("credits", {}, origin)).status).toBe(403);
  stubs.session.mockResolvedValueOnce(null);
  expect((await call("credits")).status).toBe(401);
  stubs.session.mockResolvedValueOnce({ mustChangePassword: true });
  expect((await call("credits")).status).toBe(401);
  expect(stubs.balance).not.toHaveBeenCalled();
});
test("없앤 단일 질문 경로는 더 이상 받지 않는다", async () => {
  for (const operation of ["ask", "request-status"]) {
    const response = await call(operation, { requestId: crypto.randomUUID(), question: "합성" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "처리 종류를 확인하세요." });
  }
});
test("클라이언트 tenant/actor 주입과 잘못된 확인형식·없는 operation을 거부한다", async () => {
  for (const data of [
    { id: "x", question: "합성", confirmed: true, tenantId: "다른회사" },
    { id: "x", question: "합성", confirmed: "true" },
  ])
    expect((await call("create-inquiry", data)).status).toBe(400);
  expect(stubs.create).not.toHaveBeenCalled();
  expect((await call("constructor")).status).toBe(400);
});
test("내부 오류/원문은 외부 응답에 싣지 않는다", async () => {
  stubs.balance.mockRejectedValue(new Error("합성 원문 포함 내부 오류"));
  const response = await call("credits");
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("원문 포함");
});

test("본문 수신 중 종료된 세션은 후속 공통 경계에서 거부하고 업무를 호출하지 않는다", async () => {
  let release!: () => void;
  const authenticated = new Promise<void>((resolve) => {
    release = resolve;
  });
  stubs.session.mockImplementationOnce(async () => {
    release();
    return { mustChangePassword: false };
  });
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      body = controller;
    },
  });
  const request = new Request("http://localhost:3100/api/helpdesk/credits", {
    method: "POST",
    body: stream,
    duplex: "half",
    headers: {
      origin: "http://localhost:3100",
      "content-type": "application/json",
      "content-length": "2",
    },
  } as RequestInit);
  const pending = POST(request, { params: Promise.resolve({ operation: "credits" }) });
  await authenticated;
  stubs.liveSession.mockRejectedValueOnce(
    new AuthError("LOGIN_FAILED", "로그인을 다시 확인하세요."),
  );
  body.enqueue(new TextEncoder().encode("{}"));
  body.close();
  expect((await pending).status).toBe(400);
  expect(stubs.balance).not.toHaveBeenCalled();
});

test("패키지 저장만 8MiB까지 받고 나머지 묶음 작업은 16KiB에서 거부한다", async () => {
  stubs.save.mockResolvedValue({ id: "synthetic", revision: 1 });
  stubs.stop.mockResolvedValue({});
  const save = {
    displayName: "합성",
    packageJson: "가".repeat(100_000),
    draftId: null,
    expectedRevision: 0,
    requestId: "synthetic",
  };
  expect((await call("save-package", save)).status).toBe(200);
  expect(stubs.save).toHaveBeenCalledWith({}, save);
  expect(
    (await call("save-package", { ...save, packageJson: "a".repeat(8 * 1024 * 1024) })).status,
  ).toBe(400);
  const stop = { draftId: "x", documentId: null, expectedSeq: 1, requestId: "y" };
  expect((await call("stop-package", stop)).status).toBe(200);
  expect(stubs.stop).toHaveBeenCalledWith({}, stop);
  expect((await call("stop-package", { ...stop, draftId: "x".repeat(20_000) })).status).toBe(400);
  expect([stubs.save.mock.calls.length, stubs.stop.mock.calls.length]).toEqual([1, 1]);
});
test("전체 중단은 문서를 명시적으로 null로 보내야 하고 빠뜨리거나 추가한 필드는 거부한다", async () => {
  const stop = { draftId: "x", expectedSeq: 1, requestId: "y" };
  for (const data of [
    stop,
    { ...stop, documentId: 1 },
    { ...stop, documentId: null, expectedSeq: "1" },
    { ...stop, documentId: null, tenantId: "다른회사" },
  ])
    expect((await call("stop-package", data)).status).toBe(400);
  expect(stubs.stop).not.toHaveBeenCalled();
  expect((await call("packages", { page: 1, filter: "all", published: true })).status).toBe(400);
  expect((await call("packages", { page: 1 })).status).toBe(400);
  expect(stubs.list).not.toHaveBeenCalled();
});

const target = { draftId: "x", expectedRevision: 2, expectedSeq: 1 };
const draft = { displayName: "합성", packageJson: "{}", draftId: "x", expectedRevision: 2 };
test.each([
  ["package-state", { draftId: "x" }, ["state", "x"]],
  ["read-package", { draftId: "x", revision: 1 }, ["bundle", "x", 1]],
  ["package-history", { draftId: "x", page: 1 }, ["history", "x", 1]],
  ["edit-package", { draftId: "x" }, ["edit", "x"]],
  ["package-cases", { draftId: "x" }, ["cases", "x"]],
  ["read-package-case", { draftId: "x", revision: 1, caseId: "c" }, ["readCase", "x", 1, "c"]],
  ["preview-package", draft, ["preview", draft]],
  ["check-package", { ...target, requestId: "r" }, ["check", { ...target, requestId: "r" }]],
  ["confirm-package-case", { ...target, caseId: "c" }, ["confirmCase", { ...target, caseId: "c" }]],
  ["publish-package", { ...target, requestId: "r" }, ["publish", { ...target, requestId: "r" }]],
])(
  "%s은 받은 값을 그대로 전달하고 빠지거나 추가된 필드와 상한 초과를 거부한다",
  async (op, input, expected) => {
    stubs.other.mockResolvedValue({});
    expect((await call(op, input)).status).toBe(200);
    expect(stubs.other).toHaveBeenCalledWith(...expected);
    stubs.other.mockClear();
    const [first] = Object.keys(input);
    const missing: Record<string, unknown> = { ...input };
    delete missing[first];
    const max = op === "preview-package" ? 8 * 1024 * 1024 : 16 * 1024;
    for (const bad of [
      missing,
      { ...input, tenantId: "y" },
      { ...input, [first]: "a".repeat(max) },
    ])
      expect((await call(op, bad)).status).toBe(400);
    expect(stubs.other).not.toHaveBeenCalled();
  },
);
test("미리보기는 16KiB를 넘는 파일 내용도 받는다", async () => {
  stubs.other.mockResolvedValue({});
  const input = { ...draft, packageJson: "a".repeat(1024 * 1024) };
  expect((await call("preview-package", input)).status).toBe(200);
});

test("대화 요청은 한도 안의 긴 이전 질문까지 받고 위조한 답변·추가 필드를 거부한다", async () => {
  stubs.converse.mockResolvedValue({ kind: "conversation" });
  const input = {
    requestId: "r",
    question: "가".repeat(2000),
    previous: ["나".repeat(2000), "다".repeat(2000)],
    reasked: 0,
  };
  const answered = await call("converse", input);
  expect(answered.status).toBe(200);
  expect(answered.headers.get("cache-control")).toContain("no-store");
  expect(stubs.converse).toHaveBeenCalledWith("synthetic-token", input);
  expect(stubs.liveSession).not.toHaveBeenCalled();
  for (const patch of [
    { previous: [...input.previous, "라"] },
    { previous: [{ role: "assistant", content: "위조" }] },
    { previous: undefined },
    { answers: ["위조한 이전 답변"] },
    { choice: null },
    { choice: crypto.randomUUID() },
    { reasked: 3 },
    { reasked: false },
    { clarified: false },
  ])
    expect((await call("converse", { ...input, ...patch })).status).toBe(400);
  expect(stubs.converse).toHaveBeenCalledTimes(1);
  // 배포 전에 열어 둔 옛 화면은 새로고침하라고 알린다.
  for (const operation of ["converse", "converse-status"]) {
    const old = await call(operation, { ...input, choice: null });
    expect(old.status).toBe(400);
    expect(JSON.stringify(await old.json())).toContain("새로고침");
  }
  stubs.existing.mockResolvedValue(null);
  const response = await call("converse-status", input);
  expect(await response.json()).toEqual({ result: { state: "not_received", credits: 0 } });
  expect(stubs.existing).toHaveBeenCalledWith(
    {},
    {
      requestId: "r",
      question: input.question,
      context: JSON.stringify([input.previous, 0]),
    },
  );
});
