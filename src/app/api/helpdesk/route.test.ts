import { beforeEach, expect, test, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  session: vi.fn(),
  token: vi.fn(),
  ask: vi.fn(),
  liveSession: vi.fn(),
  create: vi.fn(),
  balance: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("../../session", () => ({ currentSession: stubs.session, sessionToken: stubs.token }));
vi.mock("@/modules/helpdesk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/helpdesk")>()),
  HelpdeskAnswerEngine: class {
    ask = stubs.ask;
  },
  inquiries: { create: stubs.create },
  helpdeskCredits: { balance: stubs.balance },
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
test("질문은 API 바깥 트랜잭션으로 감싸지 않고 엔진에 전달하며 응답을 캐시하지 않는다", async () => {
  stubs.ask.mockResolvedValue({ kind: "withheld", credits: 0 });
  const response = await call("ask", { requestId: "synthetic-id", question: "합성 질문" });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(stubs.ask).toHaveBeenCalledWith("synthetic-token", {
    requestId: "synthetic-id",
    question: "합성 질문",
  });
  expect(stubs.liveSession).not.toHaveBeenCalled();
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
