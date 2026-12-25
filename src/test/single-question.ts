import type { Db } from "@/db/client";
import { type EngineOptions, HelpdeskConversationEngine } from "@/modules/helpdesk";
import type { Source } from "@/modules/helpdesk/answer-policy";
import type { Status, Withheld } from "@/modules/helpdesk/conversation-result";
import type { ConversationRequest, ModelRequest } from "@/modules/helpdesk/model";

// 질문 하나만 보내는 시험용 창구. 실제 대화 엔진을 그대로 부르고 용건 하나의 결과만 꺼낸다.
export type TestModel = {
  kind: "mock";
  generate(request: ModelRequest, signal: AbortSignal): Promise<unknown>;
};
export type SingleResult =
  | Status
  | Omit<Withheld, "canHandoff">
  | { kind: "answer"; credits: number; answer: string; sources: (Source & { quote: string })[] }
  | { kind: "clarify" | "evidence" | "list"; credits: number; sources: Source[] }
  | { kind: "rephrase"; credits: number };

export const SINGLE = { previous: [] as string[], choice: null, reasked: 0 };

// 용건별 출력을 묶는다. JSON이 아닌 출력은 그대로 돌려줘 엔진이 거르는지 본다.
async function generateAll(model: TestModel, input: ConversationRequest, signal: AbortSignal) {
  const results: unknown[] = [];
  for (const issue of input.issues) {
    const raw = await model.generate(issue, signal);
    try {
      results.push(JSON.parse(raw as string));
    } catch {
      return raw;
    }
  }
  return JSON.stringify({ results });
}

export class SingleQuestionEngine {
  private readonly engine: HelpdeskConversationEngine;
  constructor(db: Db, { model, ...options }: EngineOptions & { model?: TestModel } = {}) {
    this.engine = new HelpdeskConversationEngine(db, {
      ...options,
      ...(model && {
        connection: {
          kind: "mock",
          generate: (_, input, signal) => generateAll(model, input as ConversationRequest, signal),
        },
      }),
    });
  }

  async ask(token: string, input: { requestId: string; question: string }): Promise<SingleResult> {
    const result = await this.engine.converse(token, { ...SINGLE, ...input });
    if (result.kind !== "conversation") return result;
    if (result.items.length !== 1) throw new Error(`용건이 하나가 아님: ${result.items.length}`);
    const [item] = result.items;
    const { credits } = result;
    if (item.kind === "answer")
      return { kind: "answer", credits, answer: item.answer, sources: item.sources };
    if (item.kind === "withheld") {
      if (credits !== 0) throw new Error("답 없는 질문에 크레딧이 쓰임");
      return { kind: "withheld", mock: true, reason: item.reason, message: item.message, credits };
    }
    if (item.kind === "rephrase") return { kind: "rephrase", credits };
    return { kind: item.kind, credits, sources: item.sources };
  }
}

// 첫 트랜잭션(예약과 판정)이 막 커밋된 때인지 본다. 이 사이에 상태를 바꿔 재검증을 시험한다.
export const isPrepared = (result: unknown) =>
  (result as { done?: unknown } | undefined)?.done === null;
// 모델을 부르지 않고 원문만 안내할 요청의 첫 트랜잭션이 커밋된 때인지 본다.
export const isPreparedWithoutCall = (result: unknown) =>
  isPrepared(result) && (result as { answers: unknown[] }).answers.length === 0;
