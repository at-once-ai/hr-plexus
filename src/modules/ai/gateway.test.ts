import { expect, test, vi } from "vitest";
import { AI_FEATURES, type AiConnection, AiGateway } from ".";

const connect = (generate: AiConnection["generate"]) => new AiGateway({ kind: "mock", generate });

test("등록하지 않은 기능과 승인하지 않은 연결은 부르기 전에 거부한다", async () => {
  const generate = vi.fn(async () => "ok");
  for (const name of ["payroll.summary", "constructor", "__proto__", ""])
    await expect(connect(generate).call(name, {})).rejects.toThrow("등록하지 않은");
  expect(generate).not.toHaveBeenCalled();
  expect(() => new AiGateway({ kind: "openai", generate } as never)).toThrow("승인하지 않은");
});

test("입력 상한은 UTF-8 바이트로 재고 넘으면 부르지 않는다", async () => {
  const generate = vi.fn(async () => "ok");
  const max = AI_FEATURES["helpdesk.conversation"].maxInputBytes;
  const fit = "가".repeat(Math.floor((max - 2) / 3));
  expect(await connect(generate).call("helpdesk.conversation", fit)).toEqual({
    ok: true,
    text: "ok",
  });
  await expect(connect(generate).call("helpdesk.conversation", `${fit}가`)).rejects.toThrow("한도");
  expect(generate).toHaveBeenCalledTimes(1);
});

test("시간 초과, 실패, 잘못된 출력을 구분하고 다시 부르거나 오류 원문을 내보내지 않는다", async () => {
  const signals: AbortSignal[] = [];
  const hang = vi.fn((_: string, __: unknown, signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<never>(() => {});
  });
  expect(await connect(hang).call("helpdesk.conversation", {}, { timeoutMs: 5 })).toEqual({
    ok: false,
    reason: "timeout",
  });
  expect(signals[0].aborted).toBe(true);
  const fail = vi.fn(async () => {
    throw new Error("비밀 주소와 원문");
  });
  const failed = await connect(fail).call("helpdesk.conversation", {});
  expect(failed).toEqual({ ok: false, reason: "failed" });
  for (const raw of [{ text: "객체" }, null, "x".repeat(3001)])
    expect(await connect(async () => raw).call("helpdesk.conversation", {})).toEqual({
      ok: false,
      reason: "invalid_output",
    });
  expect([hang.mock.calls.length, fail.mock.calls.length]).toEqual([1, 1]);
});

test("헬프데스크 자료는 자사 모델로 보낼 수 있는 등급이 아니다", () => {
  const { "helpdesk.evaluation": evaluation, ...features } = AI_FEATURES;
  for (const feature of Object.values(features))
    expect(feature.dataClass).toBe("customer_connection");
  // 합성 문항 평가만 예외이며 앱의 기능이 아니다.
  expect(evaluation.dataClass).toBe("synthetic_only");
});

test("호출하는 쪽은 등록한 최대 시간보다 길게 기다리게 할 수 없다", async () => {
  vi.useFakeTimers();
  try {
    const max = AI_FEATURES["helpdesk.conversation"].maxTimeoutMs;
    const pending = connect(() => new Promise<never>(() => {})).call(
      "helpdesk.conversation",
      {},
      { timeoutMs: max * 10 },
    );
    await vi.advanceTimersByTimeAsync(max);
    expect(await pending).toEqual({ ok: false, reason: "timeout" });
  } finally {
    vi.useRealTimers();
  }
});
