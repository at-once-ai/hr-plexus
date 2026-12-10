import { and, eq } from "drizzle-orm";
import { helpdeskKeys, helpdeskModelConfig, type RecordKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import {
  AuthError,
  asSystem,
  getSession,
  recordAudit,
  type Session,
  withContext,
  withSession,
} from "@/modules/auth";
import { sessions } from "@/modules/auth/schema";
import { requireSubscribed } from "@/modules/subscription";
import {
  type HoldReason,
  inputUpperBound,
  questionPolicy,
  type Source,
  validateOutput,
} from "./answer-policy";
import { HelpdeskCredits } from "./credits";
import { HelpdeskError, idOf } from "./fields";
import { type HelpdeskModel, MockHelpdeskModel, modelRequest } from "./model";
import { retrieveEvidence } from "./retrieval";

type Options = {
  credits?: HelpdeskCredits;
  keys?: () => RecordKeys;
  config?: typeof helpdeskModelConfig;
  model?: HelpdeskModel;
  now?: () => Date;
  timeoutMs?: number;
};
type Status = {
  kind: "status";
  mock: true;
  state: string;
  credits: number | null;
  responseRecoverable: false;
};
type Withheld = {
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
export type HelpdeskAnswerResult = Status | Withheld | Answer;
const withheld = (reason: HoldReason): Withheld => ({
  kind: "withheld",
  mock: true,
  reason,
  message: "규정에서 확인할 수 없습니다. 내용을 확인한 뒤 HR에 문의할 수 있습니다.",
  credits: 0,
  canHandoff: true,
});
const status = (state: string, credits: number | null): Status => ({
  kind: "status",
  mock: true,
  state,
  credits,
  responseRecoverable: false,
});
// 예약 해제가 확인된 경우에만 0크레딧 보류를 확정한다.
const settlement = (settled: { state: string } | null, reason: HoldReason) => {
  if (settled?.state === "used") return status("used", 1);
  if (settled?.state === "released") return withheld(reason);
  return status(settled?.state ?? "unknown", null);
};
const unauthenticated = () => new AuthError("LOGIN_FAILED", "로그인을 다시 확인하세요.");

export class HelpdeskAnswerEngine {
  private readonly credits: HelpdeskCredits;
  private readonly keys: () => RecordKeys;
  private readonly config: typeof helpdeskModelConfig;
  private readonly model: HelpdeskModel;
  private readonly now: () => Date;
  private readonly timeoutMs: number;
  constructor(
    private readonly db: Db,
    options: Options = {},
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

  private async authorized<T>(token: string, fn: (tx: Tx, session: Session) => Promise<T>) {
    if (typeof token !== "string" || token.length < 1 || token.length > 256)
      throw unauthenticated();
    const session = await getSession(this.db, token, { now: this.now() });
    if (!session) throw unauthenticated();
    return withSession(
      this.db,
      session,
      async (tx) => {
        await lockTimeline(tx);
        const [current] = await asSystem(tx, () =>
          tx
            .select()
            .from(sessions)
            .where(
              and(
                eq(sessions.tenantId, session.tenantId),
                eq(sessions.id, session.sessionId),
                eq(sessions.userId, session.userId),
              ),
            )
            .for("update"),
        );
        const now = this.now().getTime();
        if (
          !current ||
          current.endedAt ||
          now - current.createdAt.getTime() > 12 * 3600_000 ||
          now - current.lastSeenAt.getTime() > 30 * 60_000
        )
          throw unauthenticated();
        await requireSubscribed(tx, "hr_ops");
        return fn(tx, session);
      },
      { now: this.now() },
    );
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
          result: status(request.state, request.state === "used" ? 1 : 0),
        };
      const found = await retrieveEvidence(tx, policy.question, this.keys);
      const bound = inputUpperBound(policy.question, found.sources);
      const reason = found.reason ?? (bound > config.maxInputTokens ? "input_limit" : null);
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

    try {
      const claim = await this.authorized(token, (tx) => this.credits.beginCall(tx, prepared.id));
      if (!claim.invoke) return status("already_started", null);
    } catch {
      const settled = await this.cleanup(prepared.identity, prepared.id, "not_called");
      return settlement(settled, "authorization_changed");
    }

    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let raw: unknown;
    try {
      raw = await Promise.race([
        this.model.generate(modelRequest(prepared.question, prepared.sources), abort.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            abort.abort();
            reject(new Error("timeout"));
          }, this.timeoutMs);
        }),
      ]);
    } catch {
      const unknown = abort.signal.aborted;
      const settled = await this.cleanup(
        prepared.identity,
        prepared.id,
        unknown ? "unknown" : "failed",
      );
      return settlement(settled, unknown ? "provider_unknown" : "provider_failed");
    } finally {
      if (timer) clearTimeout(timer);
    }

    let output: ReturnType<typeof validateOutput> = null;
    if (
      typeof raw === "string" &&
      Buffer.byteLength(raw, "utf8") <= prepared.config.maxOutputTokens
    ) {
      try {
        output = validateOutput(JSON.parse(raw), prepared.sources);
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
            outputTokenUpperBound: Buffer.byteLength(raw as string, "utf8"),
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
      const known = error instanceof AuthError || error instanceof HelpdeskError;
      const settled = await this.cleanup(
        prepared.identity,
        prepared.id,
        known ? "withheld" : "unknown",
      );
      return settlement(settled, known ? "authorization_changed" : "provider_unknown");
    }
  }
}
