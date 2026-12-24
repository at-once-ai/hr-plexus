import { helpdeskKeys, helpdeskModelConfig, type RecordKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { AiGateway } from "@/modules/ai";
import { AuthError, recordAudit, type Session, withContext } from "@/modules/auth";
import { SubscriptionError } from "@/modules/subscription";
import {
  type HoldReason,
  inputUpperBound,
  questionPolicy,
  type Source,
  validateOutput,
} from "./answer-policy";
import { HelpdeskCredits } from "./credits";
import { HelpdeskError, idOf } from "./fields";
import { type HelpdeskModel, MockHelpdeskModel, type ModelRequest, modelRequest } from "./model";
import { retrieveEvidence } from "./retrieval";
import { withHelpdeskSession } from "./session";

export type EngineOptions = {
  credits?: HelpdeskCredits;
  keys?: () => RecordKeys;
  config?: typeof helpdeskModelConfig;
  model?: HelpdeskModel;
  now?: () => Date;
  timeoutMs?: number;
};
export type Status = {
  kind: "status";
  mock: true;
  state: string;
  credits: number | null;
  responseRecoverable: false;
};
export type Withheld = {
  kind: "withheld";
  mock: true;
  reason: HoldReason;
  message: string;
  credits: 0;
  canHandoff: true;
};
type Answer = {
  kind: "answer";
  mock: true;
  answer: string;
  credits: 1;
  sources: (Source & { quote: string })[];
};
type Evidence = {
  kind: "evidence";
  mock: true;
  reason: "conflicting_evidence" | "search_capacity";
  message: string;
  credits: 0;
  canHandoff: true;
  sources: Source[];
};
export type HelpdeskAnswerResult = Status | Withheld | Answer | Evidence;
export const holdMessages: Record<HoldReason, string> = {
  personal_data: "개인정보가 포함된 질문에는 답하지 않습니다. 개인정보를 제외하고 다시 질문하세요.",
  individual_record: "개인별 급여·휴가·인사정보는 이 헬프데스크에서 조회하지 않습니다.",
  legal_judgment: "개별 사건의 법률 판단은 제공하지 않습니다. 내용을 확인한 뒤 HR에 문의하세요.",
  unsafe_instruction: "질문이나 근거의 지시를 안전하게 처리할 수 없어 안내를 중단했습니다.",
  no_evidence:
    "질문 표현에 맞는 게시 조항을 찾지 못했습니다. 핵심 단어나 조항 번호로 다시 질문하세요.",
  conflicting_evidence:
    "관련 조항이 여러 개여서 적용 관계를 판단할 수 없습니다. 법률상 모순이 확인됐다는 뜻은 아닙니다.",
  search_capacity: "검색 범위를 안전하게 처리할 수 없습니다. 질문을 구체화하거나 HR에 문의하세요.",
  input_limit: "질문과 근거가 처리 한도를 넘었습니다. 질문을 더 짧고 구체적으로 작성하세요.",
  invalid_output: "근거에 맞는 답변인지 확인할 수 없어 답변을 제공하지 않았습니다.",
  disabled: "현재 질문 처리가 비활성화되어 있습니다.",
  provider_failed: "답변 처리를 완료하지 못했습니다. 자동으로 다시 요청하지 않습니다.",
  provider_unknown: "답변 처리 결과가 불명확합니다. 같은 요청의 처리 상태를 확인하세요.",
  authorization_changed: "권한·구독 또는 근거 상태가 바뀌어 안내를 중단했습니다.",
  too_many_issues: "한 번에 3가지까지 물을 수 있습니다. 질문을 나눠 다시 보내 주세요.",
  needs_topic: "무엇에 대한 질문인지 알 수 없습니다. 주제를 함께 적어 주세요.",
  choice_changed: "선택한 조항을 더 이상 쓸 수 없습니다. 다시 질문해 주세요.",
};
export const withheld = (reason: HoldReason): Withheld => ({
  kind: "withheld",
  mock: true,
  reason,
  message: holdMessages[reason],
  credits: 0,
  canHandoff: true,
});
export const status = (state: string, credits: number | null): Status => ({
  kind: "status",
  mock: true,
  state,
  credits,
  responseRecoverable: false,
});
// 예약 해제가 확인된 경우에만 0크레딧 보류를 확정한다.
export const settlement = (settled: { state: string } | null, reason: HoldReason) => {
  if (settled?.state === "used") return status("used", 1);
  if (settled?.state === "released") return withheld(reason);
  return status(settled?.state ?? "unknown", null);
};

export class HelpdeskAnswerEngine {
  protected readonly credits: HelpdeskCredits;
  protected readonly keys: () => RecordKeys;
  protected readonly config: typeof helpdeskModelConfig;
  private readonly model: HelpdeskModel;
  private readonly now: () => Date;
  protected readonly timeoutMs: number;
  constructor(
    private readonly db: Db,
    options: EngineOptions = {},
  ) {
    this.credits = options.credits ?? new HelpdeskCredits();
    this.keys = options.keys ?? helpdeskKeys;
    this.config = options.config ?? helpdeskModelConfig;
    this.model = options.model ?? new MockHelpdeskModel();
    this.now = options.now ?? (() => new Date());
    this.timeoutMs = options.timeoutMs ?? 10000;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 30000)
      throw new HelpdeskError("INPUT", "응답 대기 설정을 확인하세요.");
  }

  protected async authorized<T>(token: string, fn: (tx: Tx, session: Session) => Promise<T>) {
    return withHelpdeskSession(this.db, token, fn, this.now);
  }

  protected async cleanup(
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

  async ask(
    token: string,
    input: { requestId: string; question: string },
  ): Promise<HelpdeskAnswerResult> {
    const prepared = await this.authorized(token, async (tx, identity) => {
      const id = idOf(input?.requestId);
      const policy = questionPolicy(input?.question);
      const config = this.config();
      const existing = await this.credits.checkExisting(tx, {
        requestId: id,
        question: input.question,
      });
      if (existing)
        return { kind: "done" as const, result: status(existing.state, existing.credits) };
      const precondition = config.mode === "disabled" ? "disabled" : policy.reason;
      if (precondition) {
        await recordAudit(tx, {
          action: "helpdesk.answer.withheld",
          targetType: "helpdesk_request",
          targetId: id,
          detail: { result: precondition, modelConfigVersion: config.version },
        });
        return { kind: "done" as const, result: withheld(precondition) };
      }
      if (this.model.kind !== "mock")
        throw new HelpdeskError("STATE", "실제 공급자 호출은 차단되어 있습니다.");
      const request = await this.credits.reserve(tx, { requestId: id, question: input.question });
      if (!request.fresh)
        return {
          kind: "done" as const,
          result: status(
            request.state,
            request.state === "used" ? 1 : request.state === "released" ? 0 : null,
          ),
        };
      const found = await retrieveEvidence(tx, policy.question, this.keys);
      const bound = inputUpperBound(policy.question, found.sources);
      const reason = found.reason ?? (bound > config.maxInputTokens ? "input_limit" : null);
      if (
        (reason === "conflicting_evidence" || reason === "search_capacity") &&
        found.relatedSources.length > 0
      ) {
        return { kind: "evidence" as const, identity, id, sources: found.relatedSources, reason };
      }
      if (reason) {
        await this.credits.finishWithoutAnswer(tx, id, "not_called");
        return { kind: "done" as const, result: withheld(reason) };
      }
      return {
        kind: "ready" as const,
        identity,
        id,
        question: policy.question,
        sources: found.sources,
        bound,
        config,
      };
    });
    if (prepared.kind === "done") return prepared.result;

    if (prepared.kind === "evidence") {
      try {
        return await this.authorized(token, async (tx) => {
          if (this.config().mode !== "mock")
            throw new HelpdeskError("STATE", "안내가 중단되었습니다.");
          const current = await retrieveEvidence(tx, input.question, this.keys);
          if (
            current.reason !== prepared.reason ||
            current.relatedSources.length !== prepared.sources.length ||
            current.relatedSources.some(
              (source, i) => source.clauseId !== prepared.sources[i].clauseId,
            )
          )
            throw new HelpdeskError("STATE", "근거가 변경되어 안내를 중단합니다.");
          await this.credits.finishWithoutAnswer(tx, prepared.id, "not_called");
          await recordAudit(tx, {
            action: "helpdesk.answer.evidence",
            targetType: "helpdesk_request",
            targetId: prepared.id,
            detail: { result: prepared.reason, selected: current.relatedSources.length },
          });
          return {
            kind: "evidence",
            mock: true,
            reason: prepared.reason,
            message:
              "답변을 단정하지 않고 관련도순 원문을 안내합니다. 법률 적용순위나 충분한 근거라는 뜻은 아닙니다.",
            credits: 0,
            canHandoff: true,
            sources: current.relatedSources,
          } satisfies Evidence;
        });
      } catch (error) {
        const known =
          error instanceof AuthError ||
          error instanceof HelpdeskError ||
          error instanceof SubscriptionError;
        // 원문 안내는 모델을 부르지 않으므로 오류 종류와 관계없이 예약을 푼다.
        const settled = await this.cleanup(prepared.identity, prepared.id, "not_called");
        return settlement(settled, known ? "authorization_changed" : "provider_unknown");
      }
    }

    try {
      const claim = await this.authorized(token, (tx) => this.credits.beginCall(tx, prepared.id));
      if (!claim.invoke) return status("already_started", null);
    } catch {
      const settled = await this.cleanup(prepared.identity, prepared.id, "not_called");
      return settlement(settled, "authorization_changed");
    }

    const model = this.model;
    const gateway = new AiGateway({
      kind: model.kind,
      generate: (_, input, signal) => model.generate(input as ModelRequest, signal),
    });
    const called = await gateway.call(
      "helpdesk.answer",
      modelRequest(prepared.question, prepared.sources),
      { timeoutMs: this.timeoutMs },
    );
    if (!called.ok && called.reason !== "invalid_output") {
      const unknown = called.reason === "timeout";
      const settled = await this.cleanup(
        prepared.identity,
        prepared.id,
        unknown ? "unknown" : "failed",
      );
      return settlement(settled, unknown ? "provider_unknown" : "provider_failed");
    }

    let output: ReturnType<typeof validateOutput> = null;
    if (called.ok) {
      try {
        output = validateOutput(JSON.parse(called.text), prepared.sources);
      } catch {
        /* 원문/내부 오류를 로그에 남기지 않는다. */
      }
    }
    if (output?.decision !== "answer") {
      const settled = await this.cleanup(prepared.identity, prepared.id, "withheld");
      return settlement(settled, output ? "no_evidence" : "invalid_output");
    }
    const verified = output;
    try {
      return await this.authorized(token, async (tx) => {
        if (this.config().mode !== "mock")
          throw new HelpdeskError("STATE", "답변 처리가 중단되었습니다.");
        const current = await retrieveEvidence(tx, prepared.question, this.keys);
        if (
          current.reason ||
          current.sources.length !== prepared.sources.length ||
          current.sources.some((source, i) => source.clauseId !== prepared.sources[i].clauseId)
        )
          throw new HelpdeskError("STATE", "규정 근거가 변경되어 답변을 보류합니다.");
        const result = await this.credits.commitAnswer(
          tx,
          prepared.id,
          prepared.sources.map((s) => s.versionId),
        );
        if (!result.fresh) return status("used", 1);
        await recordAudit(tx, {
          action: "helpdesk.answer.mock",
          targetType: "helpdesk_request",
          targetId: prepared.id,
          detail: {
            modelConfigVersion: prepared.config.version,
            inputTokenUpperBound: prepared.bound,
            outputTokenUpperBound: called.ok ? Buffer.byteLength(called.text, "utf8") : 0,
            result: "answered",
          },
        });
        return {
          kind: "answer",
          mock: true,
          credits: 1,
          answer: verified.answer,
          sources: verified.citations.map((c) => ({
            ...(prepared.sources.find((s) => s.clauseId === c.id) as Source),
            quote: c.quote,
          })),
        } satisfies Answer;
      });
    } catch (error) {
      const known =
        error instanceof AuthError ||
        error instanceof HelpdeskError ||
        error instanceof SubscriptionError;
      const settled = await this.cleanup(
        prepared.identity,
        prepared.id,
        known ? "withheld" : "unknown",
      );
      return settlement(settled, known ? "authorization_changed" : "provider_unknown");
    }
  }
}
