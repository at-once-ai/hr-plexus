import { AI_FEATURES, type AiFeature } from "./features";

// 실제 연결은 아직 없다. 공급자나 고객사 연결은 별도 승인 뒤 이 모듈 안에만 추가한다.
export interface AiConnection {
  readonly kind: "mock";
  generate(feature: AiFeature, input: unknown, signal: AbortSignal): Promise<unknown>;
}
export class AiGatewayError extends Error {}
export type AiResult =
  | { ok: true; text: string }
  // timeout은 상대가 처리했는지 알 수 없는 상태다. 자동으로 다시 부르지 않는다.
  | { ok: false; reason: "timeout" | "failed" | "invalid_output" };

const TIMEOUT = Symbol("timeout");

// 권한, 보낼 자료의 선택, 답변 근거 검사는 각 기능의 책임이다. 창구는 상한과 실패 구분만 맡는다.
export class AiGateway {
  constructor(private readonly connection: AiConnection) {
    if (connection.kind !== "mock") throw new AiGatewayError("승인하지 않은 AI 연결입니다.");
  }

  async call(
    name: string,
    input: unknown,
    options: { timeoutMs?: number } = {},
  ): Promise<AiResult> {
    if (!Object.hasOwn(AI_FEATURES, name)) throw new AiGatewayError("등록하지 않은 AI 기능입니다.");
    const feature = name as AiFeature;
    const limits = AI_FEATURES[feature];
    if (Buffer.byteLength(JSON.stringify(input), "utf8") > limits.maxInputBytes)
      throw new AiGatewayError("AI 입력 한도를 넘었습니다.");
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw = await Promise.race([
        this.connection.generate(feature, input, abort.signal),
        new Promise<typeof TIMEOUT>((resolve) => {
          timer = setTimeout(
            () => {
              resolve(TIMEOUT);
              abort.abort();
            },
            Math.min(options.timeoutMs ?? limits.timeoutMs, limits.maxTimeoutMs),
          );
        }),
      ]);
      if (raw === TIMEOUT) return { ok: false, reason: "timeout" };
      if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > limits.maxOutputBytes)
        return { ok: false, reason: "invalid_output" };
      return { ok: true, text: raw };
    } catch {
      // 연결의 오류에는 원문이나 주소가 들어 있을 수 있어 밖으로 내보내지 않는다.
      return { ok: false, reason: abort.signal.aborted ? "timeout" : "failed" };
    } finally {
      clearTimeout(timer);
    }
  }
}
