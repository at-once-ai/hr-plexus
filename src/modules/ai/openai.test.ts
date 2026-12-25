import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { AiGateway, type CallReport, costOf, maxCostOf, OpenAiEvaluationConnection } from ".";

// 이 PC의 가짜 서버로만 시험한다. 실제 공급자에 연결하지 않는다.
const KEY = ["sk", "synthetic-not-real-key-0000"].join("-");
const input = { instructions: "합성 지시", schema: { type: "object" }, data: { issues: ["합성"] } };
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
async function fake(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void) {
  const seen: { url?: string; auth?: string; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      handler(req, res, body);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { seen, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const reply = (content: unknown, over: object = {}, choice: object = {}) =>
  JSON.stringify({
    model: "gpt-6-luna",
    service_tier: "default",
    usage: { prompt_tokens: 100, completion_tokens: 20 },
    choices: [{ finish_reason: "stop", message: { content }, ...choice }],
    ...over,
  });
async function call(origin: string, timeoutMs = 5000) {
  const reports: CallReport[] = [];
  const connection = new OpenAiEvaluationConnection(
    "gpt-6-luna",
    KEY,
    (r) => reports.push(r),
    origin,
  );
  const result = await new AiGateway(connection, { evaluation: true }).call(
    "helpdesk.evaluation",
    input,
    { timeoutMs },
  );
  return { result, reports };
}

test("정해진 모델·형식·상한으로 한 번만 보내고 답과 사용량을 돌려준다", async () => {
  const server = await fake((_, res) => res.end(reply("답")));
  const { result, reports } = await call(server.origin);
  expect(result).toEqual({ ok: true, text: "답" });
  expect(reports).toEqual([
    { status: 200, model: "gpt-6-luna", usage: { input: 100, output: 20 }, tier: "default" },
  ]);
  expect(server.seen).toHaveLength(1);
  expect(server.seen[0]).toMatchObject({ url: "/v1/chat/completions", auth: `Bearer ${KEY}` });
  const body = JSON.parse(server.seen[0].body);
  expect(body).toMatchObject({
    model: "gpt-6-luna",
    store: false,
    service_tier: "default",
    reasoning_effort: "none",
    max_completion_tokens: 1000,
    response_format: { type: "json_schema", json_schema: { strict: true } },
  });
  // 도구, 검색, 사용자 식별자는 보내지 않는다. 키는 머리글에만 있다.
  expect(Object.keys(body).sort()).toEqual(
    [
      "max_completion_tokens",
      "messages",
      "model",
      "reasoning_effort",
      "response_format",
      "service_tier",
      "store",
    ].sort(),
  );
  expect(server.seen[0].body).not.toContain(KEY);
});

test.each([
  ["JSON 아님", "<html>"],
  ["null", "null"],
  ["선택지 없음", JSON.stringify({ choices: [] })],
  ["선택지 형식 오류", JSON.stringify({ choices: "x" })],
  ["잘린 답", reply("답", {}, { finish_reason: "length" })],
  ["거절", reply(null, {}, { message: { content: null, refusal: "거절" } })],
  ["차단", reply("답", {}, { finish_reason: "content_filter" })],
  ["도구 호출", reply(null, {}, { finish_reason: "tool_calls" })],
  ["너무 큰 응답", reply("가".repeat(40_000))],
  ["글자가 아닌 답", reply({ text: "답" })],
])("%s은 잘못된 출력으로 처리한다", async (_, body) => {
  const server = await fake((__, res) => res.end(body));
  const { result, reports } = await call(server.origin);
  expect(result).toEqual({ ok: false, reason: "invalid_output" });
  expect(reports).toHaveLength(1);
  expect(server.seen).toHaveLength(1);
});

test.each([400, 401, 403, 404, 429, 500, 503])(
  "HTTP %i는 다시 보내지 않고 오류 내용을 내보내지 않는다",
  async (status) => {
    const errors = vi.spyOn(console, "error");
    const server = await fake((_, res) => {
      res.statusCode = status;
      res.end(JSON.stringify({ error: { message: `비밀 ${KEY}` } }));
    });
    const { result, reports } = await call(server.origin);
    expect(result).toEqual({ ok: false, reason: "failed" });
    expect(reports).toEqual([{ status, model: null, usage: null, tier: null }]);
    expect(server.seen).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  },
);

test("다른 주소로 넘기면 따라가지 않아 키가 새지 않는다", async () => {
  const other = await fake((_, res) => res.end(reply("탈취")));
  for (const status of [301, 302, 307, 308]) {
    const server = await fake((_, res) => {
      res.writeHead(status, { location: `${other.origin}/v1/chat/completions` });
      res.end();
    });
    expect((await call(server.origin)).result).toEqual({ ok: false, reason: "failed" });
  }
  expect(other.seen).toEqual([]);
});

test("시간 초과는 연결을 끊고, 끊긴 연결은 실패로 구분하며 사용량을 지어내지 않는다", async () => {
  let closed: () => void = () => {};
  const disconnected = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const slow = await fake((_, res) => res.on("close", closed));
  expect((await call(slow.origin, 200)).result).toEqual({ ok: false, reason: "timeout" });
  await disconnected;
  const broken = await fake((_, res) => {
    res.writeHead(200);
    res.write("{");
    setTimeout(() => res.destroy(), 20);
  });
  const { result, reports } = await call(broken.origin);
  expect(result).toEqual({ ok: false, reason: "failed" });
  expect(reports).toEqual([{ status: 200, model: null, usage: null, tier: null }]);
  for (const usage of [
    {},
    { prompt_tokens: 0, completion_tokens: 0 },
    { prompt_tokens: -1, completion_tokens: 1 },
    { prompt_tokens: "1" },
  ]) {
    const odd = await fake((_, res) => res.end(reply("답", { usage })));
    expect((await call(odd.origin)).reports[0].usage).toBeNull();
  }
});

test("공식 주소와 이 PC의 시험 서버가 아니면 만들 수 없고 키는 출력되지 않는다", () => {
  const make = (origin?: string, model = "gpt-6-luna") =>
    new OpenAiEvaluationConnection(model as "gpt-6-luna", KEY, () => {}, origin);
  for (const origin of [
    "https://example.test",
    "http://localhost:80",
    "http://127.0.0.1:80/x",
    "http://127.0.0.1:80@example.test",
    "http://127.0.0.1.example.test:80",
    "https://127.0.0.1:80",
    "",
  ])
    expect(() => make(origin), origin).toThrow("승인하지 않은 AI 주소");
  expect(() => make(undefined, "gpt-6.3-astra")).toThrow("승인하지 않은 AI 모델");
  const connection = make();
  expect(JSON.stringify(connection)).not.toContain(KEY);
  expect(Object.values(connection)).not.toContain(KEY);
});

test("비용은 단가대로 올림해 세고 최대 비용은 실제 사용량보다 작지 않다", () => {
  // 100만 토큰씩 쓰면 0.125 + 0.5달러다.
  expect(costOf("gpt-6-luna", { input: 1e6, output: 1e6 })).toBe(625_000_000);
  expect(costOf("gpt-5.4-mini", { input: 1e6, output: 1e6 })).toBe(5_250_000_000);
  expect(costOf("gpt-6-luna", { input: 1, output: 0 })).toBe(125);
  const longer = { ...input, data: "가".repeat(1000) };
  expect(maxCostOf("gpt-6-luna", longer) - maxCostOf("gpt-6-luna", { ...input, data: "" })).toBe(
    3000 * 125,
  );
  expect(maxCostOf("gpt-6-luna", input)).toBeGreaterThan(
    costOf("gpt-6-luna", { input: 500, output: 1000 }),
  );
});
