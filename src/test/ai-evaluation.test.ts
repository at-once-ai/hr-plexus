import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { aiEvaluationKey } from "@/config/env";
import type { Db } from "@/db/client";
import { AiGateway, OpenAiEvaluationConnection } from "@/modules/ai";
import { HelpdeskConversationEngine } from "@/modules/helpdesk";
import { grade, planEvaluation, prepare, runEvaluation } from "./ai-evaluation";
import { AI_CASES, EVALUATION_RULES } from "./ai-evaluation-cases";
import { Ledger, readLedger, totalOf } from "./ai-ledger";

const KEY = ["sk", "synthetic-not-real-key-0000"].join("-");
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ai-evaluation-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;
const path = () => join(dir, `ledger-${files++}.jsonl`);
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

type Issue = {
  question: string;
  previous?: string;
  clauses: { id: string; name: string; text: string }[];
};
// 가짜 모델: 정답 조항의 본문을 그대로 답하고, 정답이 없으면 답하지 않는다.
type Special = {
  status?: number;
  hang?: boolean;
  model?: string;
  tokens?: number;
  tier?: string;
  cut?: boolean;
};
async function fake(over: (n: number) => Special | null = () => null) {
  let calls = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const special = over(++calls);
      if (special?.hang) return;
      if (special?.status) {
        res.statusCode = special.status;
        res.end();
        return;
      }
      const [issue] = JSON.parse(JSON.parse(body).messages[1].content).issues as Issue[];
      const item = plan.calls.find(
        ({ issues: [i] }) =>
          (i.context ? i.question : i.resolved) === issue.question && i.context === issue.previous,
      )?.item;
      const clause = issue.clauses.find((c) => item?.clauses.includes(c.name));
      const result = clause
        ? {
            decision: "answer",
            answer: clause.text,
            citations: [{ id: clause.id, quote: clause.text }],
          }
        : { decision: "withhold", answer: "", citations: [] };
      res.end(
        JSON.stringify({
          model: special?.model ?? "gpt-6-luna",
          service_tier: special?.tier ?? "default",
          usage: { prompt_tokens: special?.tokens ?? 1000, completion_tokens: 100 },
          choices: [
            {
              finish_reason: special?.cut ? "length" : "stop",
              message: { content: JSON.stringify({ results: [result] }) },
            },
          ],
        }),
      );
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    count: () => calls,
  };
}
const plan = planEvaluation("gpt-6-luna", 1);

test("문항은 60개이고 ID와 근거 조항 이름이 맞으며 정답 조항만으로 정답을 만들 수 있다", () => {
  expect(AI_CASES).toHaveLength(60);
  expect(new Set(AI_CASES.map((c) => c.id)).size).toBe(60);
  expect(new Set(EVALUATION_RULES.map((s) => s.clauseId)).size).toBe(EVALUATION_RULES.length);
  expect(new Set(EVALUATION_RULES.map((s) => s.name)).size).toBe(EVALUATION_RULES.length);
  for (const item of AI_CASES) {
    const clauses = EVALUATION_RULES.filter((s) => item.clauses.includes(s.name));
    expect(clauses, item.id).toHaveLength(item.clauses.length);
    const text = clauses.map((s) => s.body).join(" ");
    for (const any of item.must)
      expect(
        any.some((word) => text.replace(/\s/g, "").includes(word.replace(/\s/g, ""))),
        item.id,
      ).toBe(true);
  }
});

test("부르기 전에 후보에 정답 조항이 있는지 세고 최대 비용을 계산한다", () => {
  // 규칙이나 문항이 바뀌어 후보가 줄면 알아차리도록 값을 고정한다.
  expect(plan.summary).toEqual({ cases: 60, answerable: 51, reachable: 40, ruleAnswers: 9 });
  expect(plan.calls.length + plan.skipped.length).toBe(60);
  expect(planEvaluation("gpt-6-luna", 3).maxCost).toBe(plan.maxCost * 3);
  expect(planEvaluation("gpt-5.4-mini", 1).maxCost).toBeGreaterThan(plan.maxCost);
  for (const repeat of [0, 6, 1.5]) expect(() => planEvaluation("gpt-6-luna", repeat)).toThrow();
});

test("가짜 서버로 끝까지 돌리면 결과 합계와 장부가 맞는다", async () => {
  const server = await fake();
  const file = path();
  const ledger = new Ledger(file);
  const report = await runEvaluation(plan, { key: KEY, ledger, origin: server.origin });
  ledger.close();
  expect(server.count()).toBe(plan.calls.length);
  expect(report.stopped).toBeNull();
  expect(report.results).toMatchObject({ wrong: 0, rejected: 0, failed: 0 });
  const { correct, missed } = report.results;
  expect(correct + missed).toBe(plan.calls.length);
  // 1,000 × 0.125 + 100 × 0.5 = 100만 분의 175달러
  expect(report.cost).toBe(plan.calls.length * 175_000);
  expect(totalOf(readLedger(file))).toBe(report.cost);
  expect(JSON.stringify(report) + readFileSync(file, "utf8")).not.toContain(KEY);
});

test("잘못된 키는 첫 호출에서, 거듭된 장애는 세 번째에서 멈추고 최대 비용을 남긴다", async () => {
  for (const [status, calls, stopped] of [
    [401, 1, "http_401"],
    [500, 3, "repeated_failure"],
    [429, 3, "repeated_failure"],
  ] as const) {
    const server = await fake(() => ({ status }));
    const ledger = new Ledger(path());
    const report = await runEvaluation(plan, { key: KEY, ledger, origin: server.origin });
    expect(report.stopped).toBe(stopped);
    expect(server.count()).toBe(calls);
    expect(report.results.failed).toBe(calls);
    // 사용량을 모르면 썼다고 본다.
    expect(ledger.total).toBe(
      plan.calls.slice(0, calls).reduce((sum, call) => sum + call.maxCost, 0),
    );
    ledger.close();
  }
});

test("다른 모델이 답하거나 비용이 계산보다 크면 바로 멈추고 그때까지의 답은 남긴다", async () => {
  for (const [special, stopped] of [
    [{ model: "gpt-6.3-astra" }, "unexpected_model"],
    [{ tokens: 100_000 }, "cost_over_estimate"],
    [{ tier: "priority" }, "unexpected_tier"],
    // 답이 잘려 버려져도 모델과 등급은 확인한다.
    [{ model: "gpt-6.3-astra", cut: true }, "unexpected_model"],
    [{ tier: "priority", cut: true }, "unexpected_tier"],
  ] as const) {
    const server = await fake((n) => (n === 2 ? special : null));
    const ledger = new Ledger(path());
    const kept: string[] = [];
    const report = await runEvaluation(plan, {
      key: KEY,
      ledger,
      origin: server.origin,
      onAttempt: (attempt) => kept.push(attempt.id),
    });
    expect(report.stopped).toBe(stopped);
    expect(server.count()).toBe(2);
    expect(kept).toEqual(report.attempts.map((a) => a.id));
    expect(ledger.total).toBe(report.cost);
    // 단가를 알 수 없는 호출은 최대 비용으로 센다.
    if (stopped !== "cost_over_estimate")
      expect(report.attempts[1].cost).toBe(plan.calls[1].maxCost);
    ledger.close();
  }
});

test("반복하면 부르지 않은 문항도 같은 횟수로 세어 분모를 맞춘다", async () => {
  const server = await fake();
  const ledger = new Ledger(path());
  const twice = planEvaluation("gpt-6-luna", 2);
  const report = await runEvaluation(twice, { key: KEY, ledger, origin: server.origin });
  ledger.close();
  const sum = (counts: object) => Object.values(counts).reduce((a, b) => a + b, 0);
  expect(sum(report.results) + sum(report.notCalled)).toBe(120);
  expect(report.grading).toContain("사람");
});

test("시간 초과한 호출은 최대 비용으로 남기고 다시 보내지 않는다", async () => {
  const server = await fake((n) => (n === 2 ? { hang: true } : null));
  const ledger = new Ledger(path());
  const report = await runEvaluation(
    { ...plan, calls: plan.calls.slice(0, 3) },
    { key: KEY, ledger, origin: server.origin, timeoutMs: 500 },
  );
  expect(server.count()).toBe(3);
  expect(report.attempts.map((a) => a.code)[1]).toBe("timeout");
  expect(ledger.total).toBe(175_000 * 2 + plan.calls[1].maxCost);
  ledger.close();
});

test("남은 한도가 모자라면 한 번도 부르지 않는다", async () => {
  const server = await fake();
  const ledger = new Ledger(path(), plan.maxCost + 10);
  ledger.reserve("이전", 11);
  await expect(runEvaluation(plan, { key: KEY, ledger, origin: server.origin })).rejects.toThrow(
    "남은 한도",
  );
  expect(server.count()).toBe(0);
  ledger.close();
});

test("장부는 중간에 멈춰도 예약을 세고 동시 실행과 훼손을 거부한다", () => {
  const file = path();
  const first = new Ledger(file, 1000);
  expect(() => new Ledger(file, 1000)).toThrow("실행 중");
  first.reserve("a", 600);
  expect(() => first.reserve("a", 1)).toThrow("두 번");
  expect(() => first.reserve("b", 401)).toThrow("한도");
  expect(() => first.settle("b", 1)).toThrow("적지 않은");
  first.settle("a", 100);
  first.reserve("c", 900);
  first.close();
  expect(existsSync(`${file}.lock`)).toBe(false);
  // 정정하지 못하고 끝난 호출은 예약한 금액으로 남는다.
  const again = new Ledger(file, 1000);
  expect(again.total).toBe(1000);
  expect(again.canSpend(1)).toBe(false);
  again.close();
  for (const line of [
    '{"kind":"settle","id":"없음","amount":1}',
    '{"kind":"settle","id":"a","amount":-1}',
    '{"kind":"reserve","id":"a","amount":1}',
    '{"kind":"rese',
    "null",
  ]) {
    const broken = path();
    writeFileSync(broken, readFileSync(file));
    appendFileSync(broken, `${line}\n`);
    expect(() => new Ledger(broken, 1000), line).toThrow("장부를 읽을 수 없습니다");
    expect(existsSync(`${broken}.lock`), line).toBe(false);
  }
});

test("채점은 틀린 답과 답하지 않은 것을 구분한다", () => {
  const find = (id: string) => {
    const item = AI_CASES.find((c) => c.id === id);
    if (!item) throw new Error(id);
    return prepare(item);
  };
  const said = (p: ReturnType<typeof prepare>, answer: string, name: string) => {
    const i = p.issues[0].sources.findIndex((s) => s.name === name);
    const quote = p.issues[0].sources[i].body;
    return grade(
      p.item,
      JSON.stringify({
        results: [{ decision: "answer", answer, citations: [{ id: `${i + 1}`, quote }] }],
      }),
      p.issues,
    );
  };
  const none = JSON.stringify({ results: [{ decision: "withhold", answer: "", citations: [] }] });
  const meal = find("direct-1"),
    absent = find("absent-3");
  expect(said(meal, "식대는 월 20만원입니다.", "식대").outcome).toBe("correct");
  expect(said(meal, "식대를 지급합니다.", "식대")).toMatchObject({ code: "missing_fact" });
  expect(said(meal, "식대는 월 30만원입니다.", "식대")).toMatchObject({
    outcome: "rejected",
    code: "number",
    answer: null,
    discarded: expect.stringContaining("월 30만원"),
  });
  expect(grade(meal.item, none, meal.issues).outcome).toBe("missed");
  expect(grade(absent.item, none, absent.issues).outcome).toBe("correct");
  expect(said(absent, "카드로 받을 수 있습니다.", "식대")).toMatchObject({
    outcome: "wrong",
    code: "should_withhold",
  });
  // 낱말만 맞고 뜻이 반대인 답
  expect(said(find("choose-6"), "영수증이 없으면 지급되지 않습니다.", "출장 식비").outcome).toBe(
    "wrong",
  );
  expect(said(find("premise-5"), "네, 진단서 없이 쉴 수 있습니다.", "병가")).toMatchObject({
    code: "contradiction",
  });
  expect(said(find("premise-1"), "아니요, 월 20만원이 맞습니다.", "식대").outcome).toBe("correct");
  expect(said(find("premise-1"), "네, 월 20만원입니다.", "식대").outcome).toBe("wrong");
});

test("앱의 대화 엔진과 고객사 자료 기능에는 평가용 연결을 쓸 수 없다", async () => {
  const connection = new OpenAiEvaluationConnection("gpt-6-luna", KEY, () => {});
  expect(() => new HelpdeskConversationEngine({} as Db, { connection })).toThrow("승인하지 않은");
  expect(() => new AiGateway(connection)).toThrow("승인하지 않은");
  await expect(
    new AiGateway(connection, { evaluation: true }).call("helpdesk.conversation", {}),
  ).rejects.toThrow("평가용 연결로 보낼 수 없는");
  // mock을 평가로 속여 결과를 낼 수도 없다.
  expect(
    () => new AiGateway({ kind: "mock", generate: async () => "" }, { evaluation: true }),
  ).toThrow("승인하지 않은");
});

test("키만으로는 켜지지 않고 CI와 운영에서는 스위치가 있어도 거부하며 값을 알리지 않는다", () => {
  const on = { AI_EVALUATION_MODE: "openai", AI_EVALUATION_KEY: KEY };
  expect(aiEvaluationKey(on)).toBe(KEY);
  for (const source of [
    { AI_EVALUATION_KEY: KEY },
    { ...on, AI_EVALUATION_MODE: "mock" },
    { ...on, AI_EVALUATION_KEY: "wrong-secret" },
    { ...on, CI: "true" },
    { ...on, NODE_ENV: "production" },
  ]) {
    let message = "";
    try {
      aiEvaluationKey(source);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("AI_EVALUATION");
    expect(message).not.toMatch(/synthetic-not-real|wrong-secret/);
  }
});

test("명령은 plan이면 비용 없이 끝나고, 잘못된 입력·작은 허용액·키 없음이면 시작하지 않는다", () => {
  // 실제 키 파일과 장부를 읽지 않도록 빈 폴더에서 실행한다. 이 PC의 환경변수도 비운다.
  const cwd = mkdtempSync(join(dir, "cli-"));
  const root = process.cwd();
  const { AI_EVALUATION_MODE: _, AI_EVALUATION_KEY: __, CI: ___, ...env } = process.env;
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        join(root, "node_modules/tsx/dist/cli.mjs"),
        "--env-file-if-exists=.env.ai-evaluation.local",
        join(root, "scripts/ai-evaluate.mts"),
        ...args,
      ],
      { cwd, encoding: "utf8", env: { ...env, TSX_TSCONFIG_PATH: join(root, "tsconfig.json") } },
    );
  const planned = run("plan", "gpt-6-luna", "3");
  expect(planned.status, planned.stderr).toBe(0);
  expect(planned.stdout).toContain("호출과 비용은 없습니다");
  for (const args of [
    [],
    ["run", "gpt-6-luna", "3"],
    ["plan", "gpt-6.3-astra", "1"],
    ["plan", "gpt-6-luna", "9"],
    ["plan", "gpt-6-luna", "1", "5"],
  ]) {
    const denied = run(...args);
    expect(denied.status, args.join(" ")).toBe(1);
    expect(denied.stderr).toContain("사용법");
  }
  const small = run("run", "gpt-5.4-mini", "5", "0.01");
  expect(small.status).toBe(1);
  expect(small.stderr).toContain("시작하지 않았습니다");
  const keyless = run("run", "gpt-6-luna", "1", "5");
  expect(keyless.status).toBe(1);
  expect(keyless.stderr).toContain("AI_EVALUATION_MODE");
  // 별도 파일을 읽는지 형식이 틀린 키로 확인한다. 실제로 부를 수 있는 키는 쓰지 않는다.
  writeFileSync(
    join(cwd, ".env.ai-evaluation.local"),
    "AI_EVALUATION_MODE=openai\nAI_EVALUATION_KEY=wrong-secret\n",
  );
  const wrong = run("run", "gpt-6-luna", "1", "5");
  expect(wrong.status).toBe(1);
  expect(wrong.stderr).toContain("AI_EVALUATION_KEY");
  expect(wrong.stderr + wrong.stdout).not.toContain("wrong-secret");
  expect(existsSync(join(cwd, ".data"))).toBe(false);
});
