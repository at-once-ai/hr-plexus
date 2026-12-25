import { helpdeskKeys, helpdeskModelConfig, type RecordKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { AI_FEATURES, type AiConnection, AiGateway } from "@/modules/ai";
import { AuthError, recordAudit, type Session, withContext } from "@/modules/auth";
import { SubscriptionError } from "@/modules/subscription";
import {
  type HoldReason,
  inputUpperBound,
  type ModelOutput,
  type Source,
  validateOutput,
} from "./answer-policy";
import { blockedReason, type IssuePlan, planSignature, planTurn, turnOf } from "./conversation";
import {
  holdMessages,
  type Status,
  settlement,
  status,
  type Withheld,
  withheld,
} from "./conversation-result";
import { HelpdeskCredits } from "./credits";
import { HelpdeskError, idOf } from "./fields";
import { conversationRequest, mockConnection } from "./model";
import { loadEvidence } from "./retrieval";
import { withHelpdeskSession } from "./session";

export type EngineOptions = {
  credits?: HelpdeskCredits;
  keys?: () => RecordKeys;
  config?: typeof helpdeskModelConfig;
  connection?: AiConnection;
  now?: () => Date;
  timeoutMs?: number;
};
export type ConversationInput = {
  requestId: string;
  question: string;
  previous: string[];
  choice: string | null;
  reasked: number;
};
type Item = { question: string } & (
  | { kind: "answer"; answer: string; sources: (Source & { quote: string })[] }
  | { kind: "clarify" | "evidence" | "list"; message: string; sources: Source[] }
  | { kind: "rephrase"; message: string }
  | { kind: "withheld"; reason: HoldReason; message: string }
);
export type ConversationResult =
  | Status
  // 개인정보·악성 지시·용건 초과처럼 대화 전체를 멈춘 경우다.
  | Withheld
  | { kind: "conversation"; mock: true; credits: 0 | 1; items: Item[] };

const FEATURE = "helpdesk.conversation";
const messages = {
  list: "맞는 조항을 찾지 못했습니다. 질문과 글자가 비슷한 조항부터 일부만(최대 20개) 보여 드립니다. 관련이 없을 수도 있고, 여기에 없다고 규정이 없다는 뜻도 아닙니다. 원문을 확인하고 고르거나 HR에 문의하세요.",
  clarify: "관련 조항이 여러 개입니다. 어느 내용을 물으셨는지 골라 주세요.",
  evidence:
    "질문에 맞는 조항을 하나로 정하지 못해 관련 원문을 안내합니다. 법률 적용순위나 충분한 근거라는 뜻은 아닙니다.",
};
const rephrase = [
  "질문에 맞는 조항을 찾지 못했습니다. 어떤 제도에 대한 질문인지 다른 말로 적어 주세요. 예: 교육비, 휴가, 출장비",
  "아직 맞는 조항을 찾지 못했습니다. 제도 이름을 한 번 더 적어 주세요. 이번에도 못 찾으면 조항 이름 목록을 보여 드립니다.",
];
// 같은 요청인지 판단할 때 질문뿐 아니라 이전 질문과 선택까지 함께 본다.
export const conversationContext = (turn: {
  previous: string[];
  choice: string | null;
  reasked: number;
}) => JSON.stringify([turn.previous, turn.choice, turn.reasked]);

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

export class HelpdeskConversationEngine {
  private readonly credits: HelpdeskCredits;
  private readonly keys: () => RecordKeys;
  private readonly config: typeof helpdeskModelConfig;
  private readonly gateway: AiGateway;
  private readonly now: () => Date;
  private readonly timeoutMs: number;
  constructor(
    private readonly db: Db,
    options: EngineOptions = {},
  ) {
    this.credits = options.credits ?? new HelpdeskCredits();
    this.keys = options.keys ?? helpdeskKeys;
    this.config = options.config ?? helpdeskModelConfig;
    this.gateway = new AiGateway(options.connection ?? mockConnection);
    this.now = options.now ?? (() => new Date());
    this.timeoutMs = options.timeoutMs ?? 10000;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 30000)
      throw new HelpdeskError("INPUT", "응답 대기 설정을 확인하세요.");
  }

  private async authorized<T>(token: string, fn: (tx: Tx, session: Session) => Promise<T>) {
    return withHelpdeskSession(this.db, token, fn, this.now);
  }

  private async cleanup(
    identity: Session,
    requestId: string,
    outcome: "not_called" | "withheld" | "failed" | "unknown",
  ) {
    try {
      return await withContext(
        this.db,
        identity.tenantId,
        { kind: "system" },
        (tx) => this.credits.finishBySystem(tx, requestId, identity.userId, outcome),
        { now: this.now() },
      );
    } catch {
      return null;
    } // DB 불명 상태는 자동 재호출/해제하지 않는다. 미완료 점검 대상으로 남긴다.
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
      // 전체를 멈춘 사유는 질문 내용 없이 감사 기록에 남긴다.
      const stopped = async (reason: HoldReason) => {
        await recordAudit(tx, {
          action: "helpdesk.answer.withheld",
          targetType: "helpdesk_request",
          targetId: id,
          detail: { result: reason, modelConfigVersion: AI_FEATURES[FEATURE].version },
        });
        return { done: withheld(reason) };
      };
      if (precondition) return stopped(precondition);
      // 답하지 못할 질문에도 요청 제한과 중복 방지를 적용하려고 검색 전에 예약한다.
      const reserved = await this.credits.reserve(tx, request);
      if (!reserved.fresh)
        return {
          done: status(
            reserved.state,
            reserved.state === "used" ? 1 : reserved.state === "released" ? 0 : null,
          ),
        };
      const evidence = await loadEvidence(tx, this.keys);
      const plan = evidence.exceeded ? "search_capacity" : planTurn(turn, evidence.sources);
      const answers = Array.isArray(plan) ? plan.filter((p) => p.status === "answer") : [];
      const model = conversationRequest(answers);
      const stop = !Array.isArray(plan)
        ? plan
        : answers.length && inputUpperBound(model) > config.maxInputTokens
          ? ("input_limit" as const)
          : null;
      if (stop || !Array.isArray(plan)) {
        await this.credits.finishWithoutAnswer(tx, id, "not_called");
        return stopped(stop ?? "search_capacity");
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
        const items = plan.map((p) =>
          this.item(p, outputs[answers.indexOf(p)] ?? null, turn.reasked),
        );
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
            rephrased: count("rephrase"),
            listed: count("list"),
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

  private item(plan: IssuePlan, output: ModelOutput | null, reasked: number): Item {
    const { question, sources } = plan;
    if (plan.status === "rephrase")
      return { question, kind: "rephrase", message: rephrase[reasked] ?? rephrase[1] };
    if (plan.status === "clarify" || plan.status === "evidence" || plan.status === "list")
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
