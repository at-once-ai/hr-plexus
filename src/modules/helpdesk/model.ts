import type { AiConnection } from "@/modules/ai";
import type { ModelOutput, Source } from "./answer-policy";
import type { IssuePlan } from "./conversation";

export type ModelRequest = { question: string; sources: { id: string; text: string }[] };
export interface HelpdeskModel {
  readonly kind: "mock";
  generate(request: ModelRequest, signal: AbortSignal): Promise<unknown>;
}

// 인터넷/SDK/파일/도구 호출 없는 추출식 시험 어댑터. 실제 AI 품질 검증을 대신하지 않는다.
export class MockHelpdeskModel implements HelpdeskModel {
  readonly kind = "mock" as const;
  async generate(request: ModelRequest, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const source = request.sources[0];
    if (!source)
      return JSON.stringify({
        decision: "withhold",
        answer: "",
        citations: [],
      } satisfies ModelOutput);
    const firstLine = source.text.split(/\n/)[0];
    const quote = Array.from(firstLine).slice(0, 100).join("").trim();
    if (!quote)
      return JSON.stringify({
        decision: "withhold",
        answer: "",
        citations: [],
      } satisfies ModelOutput);
    return JSON.stringify({
      decision: "answer",
      answer: quote,
      citations: [{ id: source.id, quote }],
    } satisfies ModelOutput);
  }
}
export function modelRequest(question: string, sources: Source[]): ModelRequest {
  return { question, sources: sources.map((s) => ({ id: s.clauseId, text: s.body })) };
}
// 답할 용건을 한 요청에 묶는다. 순서로 짝을 맞추며 회사·사용자·조항 제목·출처는 넣지 않는다.
export type ConversationRequest = { issues: ModelRequest[] };
export const conversationRequest = (issues: IssuePlan[]): ConversationRequest => ({
  issues: issues.map((p) => modelRequest(p.resolved, p.sources)),
});
export const mockConnection: AiConnection = {
  kind: "mock",
  async generate(feature, input, signal) {
    const model = new MockHelpdeskModel();
    if (feature === "helpdesk.answer") return model.generate(input as ModelRequest, signal);
    const results = [];
    for (const issue of (input as ConversationRequest).issues)
      results.push(JSON.parse(await model.generate(issue, signal)));
    return JSON.stringify({ results });
  },
};
