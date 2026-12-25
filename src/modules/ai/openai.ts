import type { AiFeature } from "./features";
import { type AiConnection, AiGatewayError } from "./gateway";

// 평가 명령 전용 연결(PRD 14.13-16). 앱은 이 연결을 쓰지 않으며 창구가 합성 자료 기능만 허용한다.
const OFFICIAL = "https://api.openai.com";
const MAX_RESPONSE_BYTES = 64 * 1024;

// 공식 단가(2026-12-25). 100만 토큰당 달러이며 입력은 캐시 쓰기 단가까지 본 비싼 쪽을 쓴다.
export const EVALUATION_MODELS = {
  "gpt-6-luna": { id: "gpt-6-luna", input: 0.125, output: 0.5 },
  "gpt-5.4-mini": { id: "gpt-5.4-mini-2026-03-17", input: 0.75, output: 4.5 },
} as const;
export type EvaluationModel = keyof typeof EVALUATION_MODELS;
export const EVALUATION_MAX_OUTPUT_TOKENS = 1000;

export type ChatInput = { instructions: string; schema: object; data: unknown };
// 원문, 키, 오류 내용은 담지 않는다. 사용량을 모르면 null이다.
export type CallReport = {
  status: number | null;
  model: string | null;
  usage: { input: number; output: number } | null;
  // 실제로 처리한 요금 등급. 요청과 다를 수 있다.
  tier: string | null;
};

function bodyOf(model: EvaluationModel, input: ChatInput) {
  return JSON.stringify({
    model: EVALUATION_MODELS[model].id,
    messages: [
      { role: "developer", content: input.instructions },
      { role: "user", content: JSON.stringify(input.data) },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "grounded_answer", strict: true, schema: input.schema },
    },
    reasoning_effort: "none",
    max_completion_tokens: EVALUATION_MAX_OUTPUT_TOKENS,
    store: false,
    // 프로젝트 설정에 따라 더 비싼 처리로 바뀌지 않게 표준 단가를 고정한다.
    service_tier: "default",
  });
}

// 비용은 10억분의 1달러 단위 정수로 센다. 100만 토큰당 1달러가 토큰당 1,000이다.
export const costOf = (model: EvaluationModel, usage: { input: number; output: number }) =>
  Math.ceil(
    (usage.input * EVALUATION_MODELS[model].input +
      usage.output * EVALUATION_MODELS[model].output) *
      1000,
  );
// 토큰 수는 UTF-8 바이트 수를 넘지 않는다고 보고, 공급자가 덧붙이는 형식 몫으로 여유를 둔다.
export const maxCostOf = (model: EvaluationModel, input: ChatInput) =>
  costOf(model, {
    input: Buffer.byteLength(bodyOf(model, input), "utf8") + 500,
    output: EVALUATION_MAX_OUTPUT_TOKENS,
  });

const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

async function readLimited(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

export class OpenAiEvaluationConnection implements AiConnection {
  readonly kind = "evaluation" as const;
  readonly #key: string;
  readonly #origin: string;
  // origin은 이 PC의 가짜 서버로 시험할 때만 바꾼다.
  constructor(
    private readonly model: EvaluationModel,
    key: string,
    private readonly report: (call: CallReport) => void,
    origin = OFFICIAL,
  ) {
    if (origin !== OFFICIAL && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin))
      throw new AiGatewayError("승인하지 않은 AI 주소입니다.");
    if (!Object.hasOwn(EVALUATION_MODELS, model))
      throw new AiGatewayError("승인하지 않은 AI 모델입니다.");
    this.#key = key;
    this.#origin = origin;
  }

  async generate(_: AiFeature, input: unknown, signal: AbortSignal): Promise<unknown> {
    const call: CallReport = { status: null, model: null, usage: null, tier: null };
    try {
      const response = await fetch(`${this.#origin}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.#key}`, "content-type": "application/json" },
        body: bodyOf(this.model, input as ChatInput),
        // 다른 주소로 키와 내용이 따라가지 않게 한다.
        redirect: "error",
        signal,
      });
      call.status = response.status;
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("AI 요청이 거부되었습니다.");
      }
      const text = await readLimited(response);
      if (text === null) return null;
      let value: {
        model?: unknown;
        service_tier?: unknown;
        usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } | null;
        choices?: {
          finish_reason?: unknown;
          message?: { content?: unknown; refusal?: unknown } | null;
        }[];
      } | null;
      try {
        value = JSON.parse(text);
      } catch {
        return null;
      }
      const used = {
        input: count(value?.usage?.prompt_tokens),
        output: count(value?.usage?.completion_tokens),
      };
      // 입력이 0일 수는 없다. 이상한 값이면 모르는 것으로 두어 최대 비용으로 센다.
      if (used.input && used.output !== null)
        call.usage = { input: used.input, output: used.output };
      if (typeof value?.model === "string") call.model = value.model.slice(0, 80);
      if (typeof value?.service_tier === "string") call.tier = value.service_tier.slice(0, 20);
      const choices = Array.isArray(value?.choices) ? value.choices : [];
      const [choice] = choices;
      // 잘렸거나 거절한 답, 도구 호출은 쓰지 않는다.
      if (choices.length !== 1 || choice?.finish_reason !== "stop" || choice.message?.refusal)
        return null;
      return choice.message?.content ?? null;
    } finally {
      this.report(call);
    }
  }
}
