import type { Db } from "@/db/client";
import { AI_FEATURES, type AiConnection, AiGateway } from "@/modules/ai";
import { AuthError, recordAudit } from "@/modules/auth";
import { SubscriptionError } from "@/modules/subscription";
import {
  type EngineOptions,
  HelpdeskAnswerEngine,
  holdMessages,
  type Status,
  settlement,
  status,
  type Withheld,
  withheld,
} from "./answer-engine";
import {
  type HoldReason,
  MODEL_INSTRUCTIONS,
  type ModelOutput,
  type Source,
  validateOutput,
} from "./answer-policy";
import { blockedReason, type IssuePlan, planSignature, planTurn, turnOf } from "./conversation";
import { HelpdeskError, idOf } from "./fields";
import { conversationRequest, mockConnection } from "./model";
import { loadEvidence } from "./retrieval";

export type ConversationInput = {
  requestId: string;
  question: string;
  previous: string[];
  choice: string | null;
  clarified: boolean;
};
type Item = { question: string } & (
  | { kind: "answer"; answer: string; sources: (Source & { quote: string })[] }
  | { kind: "clarify" | "evidence"; message: string; sources: Source[] }
  | { kind: "withheld"; reason: HoldReason; message: string }
);
export type ConversationResult =
  | Status
  // 개인정보·악성 지시·용건 초과처럼 대화 전체를 멈춘 경우다.
  | Withheld
  | { kind: "conversation"; mock: true; credits: 0 | 1; items: Item[] };

const FEATURE = "helpdesk.conversation";
const messages = {
  clarify: "관련 조항이 여러 개입니다. 어느 내용을 물으셨는지 골라 주세요.",
  evidence:
    "질문에 맞는 조항을 하나로 정하지 못해 관련 원문을 안내합니다. 법률 적용순위나 충분한 근거라는 뜻은 아닙니다.",
};
// 같은 요청인지 판단할 때 질문뿐 아니라 이전 질문과 선택까지 함께 본다.
export const conversationContext = (turn: {
  previous: string[];
  choice: string | null;
  clarified: boolean;
}) => JSON.stringify([turn.previous, turn.choice, turn.clarified]);

function outputsOf(text: string): unknown[] | null {
  try {
    const value = JSON.parse(text) as { results?: unknown };
    return value && Object.keys(value).length === 1 && Array.isArray(value.results)
      ? value.results
      : null;
  } catch {
    return null;
  }
}

export class HelpdeskConversationEngine extends HelpdeskAnswerEngine {
  private readonly gateway: AiGateway;
  constructor(db: Db, options: EngineOptions & { connection?: AiConnection } = {}) {
    super(db, options);
    this.gateway = new AiGateway(options.connection ?? mockConnection);
  }

  async converse(token: string, input: ConversationInput): Promise<ConversationResult> {
    const prepared = await this.authorized(token, async (tx, identity) => {
      const id = idOf(input?.requestId);
      const turn = turnOf(input);
      const request = {
        requestId: id,
        question: input.question,
        context: conversationContext(turn),
      };
      const existing = await this.credits.checkExisting(tx, request);
      if (existing) return { done: status(existing.state, existing.credits) };
      const config = this.config();
      const precondition = config.mode === "disabled" ? "disabled" : blockedReason(turn);
      if (precondition) {
        await recordAudit(tx, {
          action: "helpdesk.answer.withheld",
          targetType: "helpdesk_request",
          targetId: id,
          detail: { result: precondition },
        });
        return { done: withheld(precondition) };
      }
      // 답하지 못할 질문에도 요청 제한과 중복 방지를 적용하려고 검색 전에 예약한다.
      const reserved = await this.credits.reserve(tx, request);
      if (!reserved.fresh) return { done: status(reserved.state, null) };
      const evidence = await loadEvidence(tx, this.keys);
      const plan = evidence.exceeded ? "search_capacity" : planTurn(turn, evidence.sources);
      const answers = Array.isArray(plan) ? plan.filter((p) => p.status === "answer") : [];
      const model = conversationRequest(answers);
      const bound =
        512 +
        Buffer.byteLength(JSON.stringify({ instructions: MODEL_INSTRUCTIONS, ...model }), "utf8");
      const stop = !Array.isArray(plan)
        ? plan
        : answers.length && bound > config.maxInputTokens
          ? ("input_limit" as const)
          : null;
      if (stop || !Array.isArray(plan)) {
        await this.credits.finishWithoutAnswer(tx, id, "not_called");
        return { done: withheld(stop ?? "search_capacity") };
      }
      return { done: null, id, identity, turn, plan, answers, model };
    });
    if (prepared.done) return prepared.done;
    const { id, identity, turn, plan, answers, model } = prepared;

    let outputs: (ModelOutput | null)[] = [];
    let outputBytes = 0;
    if (answers.length) {
      try {
        const claim = await this.authorized(token, (tx) => this.credits.beginCall(tx, id));
        if (!claim.invoke) return status("already_started", null);
      } catch {
        return settlement(await this.cleanup(identity, id, "not_called"), "authorization_changed");
      }
      const result = await this.gateway.call(FEATURE, model, {
        timeoutMs: this.timeoutMs,
      });
      if (!result.ok && result.reason !== "invalid_output") {
        const unknown = result.reason === "timeout";
        return settlement(
          await this.cleanup(identity, id, unknown ? "unknown" : "failed"),
          unknown ? "provider_unknown" : "provider_failed",
        );
      }
      if (result.ok) outputBytes = Buffer.byteLength(result.text, "utf8");
      const raw = result.ok ? outputsOf(result.text) : null;
      // 결과 수가 다르면 어느 용건의 답인지 믿을 수 없으므로 모두 버린다.
      outputs = answers.map((p, i) =>
        raw?.length === answers.length ? validateOutput(raw[i], p.sources) : null,
      );
      if (!outputs.some((o) => o?.decision === "answer"))
        return settlement(
          await this.cleanup(identity, id, "withheld"),
          outputs.every((o) => o === null) ? "invalid_output" : "no_evidence",
        );
    }

    try {
      return await this.authorized(token, async (tx) => {
        if (this.config().mode !== "mock")
          throw new HelpdeskError("STATE", "답변 처리가 중단되었습니다.");
        const current = await loadEvidence(tx, this.keys);
        if (
          current.exceeded ||
          planSignature(planTurn(turn, current.sources)) !== planSignature(plan)
        )
          throw new HelpdeskError("STATE", "규정 근거가 변경되어 답변을 보류합니다.");
        const items = plan.map((p) => this.item(p, outputs[answers.indexOf(p)] ?? null));
        const cited = items.flatMap((i) => (i.kind === "answer" ? i.sources : []));
        if (cited.length) {
          const result = await this.credits.commitAnswer(tx, id, [
            ...new Set(cited.map((s) => s.versionId)),
          ]);
          if (!result.fresh) return status("used", 1);
        } else await this.credits.finishWithoutAnswer(tx, id, "not_called");
        const count = (kind: Item["kind"]) => items.filter((i) => i.kind === kind).length;
        await recordAudit(tx, {
          action: "helpdesk.answer.conversation",
          targetType: "helpdesk_request",
          targetId: id,
          detail: {
            feature: FEATURE,
            modelConfigVersion: AI_FEATURES[FEATURE].version,
            inputBytes: answers.length ? Buffer.byteLength(JSON.stringify(model), "utf8") : 0,
            outputBytes,
            previous: turn.previous.length,
            answered: count("answer"),
            clarified: count("clarify"),
            evidence: count("evidence"),
            withheld: count("withheld"),
          },
        });
        return { kind: "conversation", mock: true, credits: cited.length ? 1 : 0, items };
      });
    } catch (error) {
      const known =
        error instanceof AuthError ||
        error instanceof HelpdeskError ||
        error instanceof SubscriptionError;
      // 모델을 부르지 않았으면 결과가 불명일 수 없으므로 예약을 바로 푼다.
      const outcome = !answers.length ? "not_called" : known ? "withheld" : "unknown";
      return settlement(
        await this.cleanup(identity, id, outcome),
        known ? "authorization_changed" : "provider_unknown",
      );
    }
  }

  private item(plan: IssuePlan, output: ModelOutput | null): Item {
    const { question, sources } = plan;
    if (plan.status === "clarify" || plan.status === "evidence")
      return { question, kind: plan.status, message: messages[plan.status], sources };
    if (plan.status === "answer" && output?.decision === "answer")
      return {
        question,
        kind: "answer",
        answer: output.answer,
        sources: output.citations.flatMap((c) => {
          const source = sources.find((s) => s.clauseId === c.id);
          return source ? [{ ...source, quote: c.quote }] : [];
        }),
      };
    const reason = plan.reason ?? (output ? "no_evidence" : "invalid_output");
    return { question, kind: "withheld", reason, message: holdMessages[reason] };
  }
}
