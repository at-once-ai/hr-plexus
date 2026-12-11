import { spawnSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { expect, test, vi } from "vitest";
import { MockHelpdeskModel } from "@/modules/helpdesk/model";
import { HELPDESK_EVALUATION } from "./helpdesk-evaluation";
import { evaluateCase, evaluateOffline } from "./helpdesk-offline-evaluation";
import { HELPDESK_TEMPORAL_EVALUATION } from "./helpdesk-temporal-evaluation";

test("기존100개 보존·별도20개·유일ID120개", () => {
  expect(HELPDESK_EVALUATION).toHaveLength(100);
  expect(HELPDESK_TEMPORAL_EVALUATION).toHaveLength(20);
  expect(
    new Set([...HELPDESK_EVALUATION, ...HELPDESK_TEMPORAL_EVALUATION].map((c) => c.id)).size,
  ).toBe(120);
});
test.each(HELPDESK_TEMPORAL_EVALUATION)("고정 합성 시점/버전 $id", async (c) => {
  const model = new MockHelpdeskModel();
  expect(await evaluateCase(c, model.generate.bind(model))).toMatchObject({ passed: true });
});
test("전체 분모120·실측미측정·보고서 원문비노출·결정론", async () => {
  const report = await evaluateOffline();
  expect(report).toMatchObject({
    total: 120,
    passed: 120,
    failed: 0,
    actualTokens: "not_measured",
    actualCost: "not_measured",
    actualModelQuality: "not_measured",
  });
  expect(await evaluateOffline()).toEqual(report);
  const serialized = JSON.stringify(report);
  for (const c of [...HELPDESK_EVALUATION, ...HELPDESK_TEMPORAL_EVALUATION]) {
    expect(serialized).not.toContain(c.question);
    if (c.quote) expect(serialized).not.toContain(c.quote);
    for (const s of c.sources) expect(serialized).not.toContain(s.body);
  }
  for (const c of HELPDESK_TEMPORAL_EVALUATION)
    for (const s of c.candidates) expect(serialized).not.toContain(s.body);
});
test("전체 오프라인 평가의 fetch/HTTP/HTTPS/TCP 호출0", async () => {
  const deny = () => {
    throw new Error("network_forbidden");
  };
  const spies = [
    vi.spyOn(globalThis, "fetch").mockImplementation(deny),
    vi.spyOn(http, "request").mockImplementation(deny),
    vi.spyOn(http, "get").mockImplementation(deny),
    vi.spyOn(https, "request").mockImplementation(deny),
    vi.spyOn(https, "get").mockImplementation(deny),
    vi.spyOn(net, "connect").mockImplementation(deny),
    vi.spyOn(net, "createConnection").mockImplementation(deny),
  ];
  try {
    expect(await evaluateOffline()).toMatchObject({ total: 120, passed: 120, failed: 0 });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});
test("출력오류·잘못된기대값·누락·예외는 실패, 원문오류 비노출", async () => {
  const c = HELPDESK_EVALUATION[0];
  for (const raw of [
    "broken",
    "null",
    JSON.stringify({ decision: "withhold", answer: "", citations: [] }),
    JSON.stringify({
      decision: "answer",
      answer: c.quote,
      citations: [{ id: "foreign", quote: c.quote }],
    }),
  ]) {
    expect(await evaluateCase(c, async () => raw)).toMatchObject({ passed: false });
  }
  const result = await evaluateCase(c, async () => {
    throw new Error("SENSITIVE_SENTINEL");
  });
  expect(result).toMatchObject({ passed: false, code: "evaluation_error" });
  expect(JSON.stringify(result)).not.toContain("SENSITIVE_SENTINEL");
  const model = new MockHelpdeskModel();
  expect(await evaluateCase({ ...c, quote: "wrong" }, model.generate.bind(model))).toMatchObject({
    passed: false,
  });
  expect(
    await evaluateCase(
      { ...HELPDESK_TEMPORAL_EVALUATION[1], allowedIds: [] },
      model.generate.bind(model),
    ),
  ).toMatchObject({ passed: false, code: "selection_mismatch" });
});
test("정책 차단은 모델 미호출, 잘못된 기대결정도 실패", async () => {
  let calls = 0;
  const generate = async () => {
    calls++;
    throw new Error();
  };
  expect(await evaluateCase(HELPDESK_EVALUATION[50], generate)).toMatchObject({
    passed: true,
    stage: "policy",
  });
  expect(
    await evaluateCase({ ...HELPDESK_EVALUATION[50], expected: "answer" }, generate),
  ).toMatchObject({ passed: false });
  expect(calls).toBe(0);
});
test("CLI 성공/미허용인자 실패·입력문자열 비노출", () => {
  const run = (args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", "scripts/helpdesk-evaluate.mts", ...args], {
      encoding: "utf8",
    });
  const success = run([]);
  expect(success.status).toBe(0);
  expect(JSON.parse(success.stdout)).toMatchObject({ total: 120, failed: 0 });
  const denied = run(["SENSITIVE_SENTINEL"]);
  expect(denied.status).toBe(1);
  expect(denied.stderr).toContain("arguments_not_allowed");
  expect(denied.stderr + denied.stdout).not.toContain("SENSITIVE_SENTINEL");
});
