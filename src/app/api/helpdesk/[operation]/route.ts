import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { AuthError } from "@/modules/auth";
import {
  conversationContext,
  HelpdeskAnswerEngine,
  HelpdeskConversationEngine,
  HelpdeskError,
  helpdeskCredits,
  inquiries,
  policyPackageDrafts,
  policyPackagePublisher,
  policyPackageViews,
  regulations,
  turnOf,
  withHelpdeskSession,
} from "@/modules/helpdesk";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession, sessionToken } from "../../../session";
import { PRIVATE_HEADERS, readHelpdeskJson } from "../boundary";

export const dynamic = "force-dynamic";
const fields: Record<string, readonly string[]> = {
  ask: ["requestId", "question"],
  "request-status": ["requestId", "question"],
  converse: ["requestId", "question", "previous", "choice", "clarified"],
  "converse-status": ["requestId", "question", "previous", "choice", "clarified"],
  regulations: ["page", "management"],
  "read-regulation": ["id"],
  draft: ["documentId", "expectedRevision", "title", "effectiveFrom", "effectiveTo", "clauses"],
  publish: ["id", "expectedRevision"],
  stop: ["id", "expectedRevision"],
  inquiries: ["page", "inbox"],
  "read-inquiry": ["id"],
  "create-inquiry": ["id", "question", "confirmed"],
  "resolve-inquiry": ["id", "expectedRevision", "answer"],
  credits: [],
  limit: ["limit", "expectedRevision"],
  packages: ["page", "filter"],
  "package-state": ["draftId"],
  "read-package": ["draftId", "revision"],
  "package-history": ["draftId", "page"],
  "edit-package": ["draftId"],
  "package-cases": ["draftId"],
  "read-package-case": ["draftId", "revision", "caseId"],
  "preview-package": ["displayName", "packageJson", "draftId", "expectedRevision"],
  "save-package": ["displayName", "packageJson", "draftId", "expectedRevision", "requestId"],
  "check-package": ["draftId", "expectedRevision", "expectedSeq", "requestId"],
  "confirm-package-case": ["draftId", "expectedRevision", "expectedSeq", "caseId"],
  "publish-package": ["draftId", "expectedRevision", "expectedSeq", "requestId"],
  "stop-package": ["draftId", "documentId", "expectedSeq", "requestId"],
};
// 패키지 문자열은 JSON 안에서 이스케이프돼 커지므로 요청 상한을 따로 둔다. 풀어 낸 뒤 1MiB를 다시 검사한다.
// 대화는 질문 2,000자와 이전 질문 4,000자를 함께 보내므로 기본 16KiB보다 크다.
const limits: Record<string, number> = {
  converse: 32 * 1024,
  "converse-status": 32 * 1024,
  draft: 2 * 1024 * 1024,
  "preview-package": 8 * 1024 * 1024,
  "save-package": 8 * 1024 * 1024,
};
export async function POST(
  request: Request,
  { params }: { params: Promise<{ operation: string }> },
) {
  try {
    const { operation } = await params;
    if (!Object.hasOwn(fields, operation))
      throw new HelpdeskError("INPUT", "처리 종류를 확인하세요.");
    // 공통 프록시의 검사와 별도로 API도 Origin 누락/다른 스킴/다른 호스트를 거부한다.
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return NextResponse.json(
        { error: "같은 사이트에서 다시 요청하세요." },
        { status: 403, headers: PRIVATE_HEADERS },
      );
    const session = await currentSession();
    if (!session || session.mustChangePassword)
      return NextResponse.json(
        { error: "로그인을 다시 확인하세요." },
        { status: 401, headers: PRIVATE_HEADERS },
      );
    const input = await readHelpdeskJson(
      request,
      fields[operation],
      limits[operation] ?? 16 * 1024,
    );
    const text = (name: string) => {
      if (typeof input[name] !== "string")
        throw new HelpdeskError("INPUT", "입력 내용을 확인하세요.");
      return input[name] as string;
    };
    const number = (name: string) => {
      if (!Number.isSafeInteger(input[name]))
        throw new HelpdeskError("INPUT", "입력 숫자를 확인하세요.");
      return input[name] as number;
    };
    const boolean = (name: string) => {
      if (input[name] !== undefined && typeof input[name] !== "boolean")
        throw new HelpdeskError("INPUT", "선택값을 확인하세요.");
      return input[name] === true;
    };
    const nullableText = (name: string) => (input[name] === null ? null : text(name));
    const target = () => ({
      draftId: text("draftId"),
      expectedRevision: number("expectedRevision"),
      expectedSeq: number("expectedSeq"),
    });
    const draftInput = () => ({
      displayName: text("displayName"),
      packageJson: text("packageJson"),
      draftId: nullableText("draftId"),
      expectedRevision: number("expectedRevision"),
    });
    const db = getDb();
    const token = await sessionToken();
    if (!token) throw new AuthError("LOGIN_FAILED", "로그인을 다시 확인하세요.");
    let result: unknown;
    if (operation === "ask") {
      result = await new HelpdeskAnswerEngine(db).ask(token, {
        requestId: text("requestId"),
        question: text("question"),
      });
    } else if (operation === "converse") {
      const { previous, choice, clarified } = turnOf({
        question: input.question,
        previous: input.previous,
        choice: input.choice,
        clarified: input.clarified,
      });
      result = await new HelpdeskConversationEngine(db).converse(token, {
        requestId: text("requestId"),
        question: text("question"),
        previous,
        choice,
        clarified,
      });
    } else
      result = await withHelpdeskSession(db, token, async (tx) => {
        switch (operation) {
          case "request-status":
            return (
              (await helpdeskCredits.checkExisting(tx, {
                requestId: text("requestId"),
                question: text("question"),
              })) ?? { state: "not_received", credits: 0 }
            );
          case "converse-status": {
            const turn = turnOf({
              question: input.question,
              previous: input.previous,
              choice: input.choice,
              clarified: input.clarified,
            });
            return (
              (await helpdeskCredits.checkExisting(tx, {
                requestId: text("requestId"),
                question: text("question"),
                context: conversationContext(turn),
              })) ?? { state: "not_received", credits: 0 }
            );
          }
          case "regulations":
            return regulations.list(tx, {
              page: input.page === undefined ? 1 : number("page"),
              management: boolean("management"),
            });
          case "read-regulation":
            return regulations.read(tx, text("id"));
          case "draft":
            return regulations.createDraft(tx, {
              documentId: input.documentId === undefined ? undefined : text("documentId"),
              expectedRevision: number("expectedRevision"),
              title: text("title"),
              effectiveFrom: text("effectiveFrom"),
              effectiveTo:
                input.effectiveTo === null || input.effectiveTo === undefined
                  ? null
                  : text("effectiveTo"),
              clauses: input.clauses as { name: string; body: string }[],
            });
          case "publish":
            return regulations.publish(tx, text("id"), number("expectedRevision"));
          case "stop":
            return regulations.stop(tx, text("id"), number("expectedRevision"));
          case "inquiries":
            return inquiries.list(
              tx,
              input.page === undefined ? 1 : number("page"),
              boolean("inbox"),
            );
          case "read-inquiry":
            return inquiries.read(tx, text("id"));
          case "create-inquiry":
            return inquiries.create(tx, {
              id: text("id"),
              question: text("question"),
              confirmed: boolean("confirmed"),
            });
          case "resolve-inquiry":
            return inquiries.resolve(tx, {
              id: text("id"),
              expectedRevision: number("expectedRevision"),
              answer: text("answer"),
            });
          case "credits":
            return helpdeskCredits.balance(tx);
          case "limit":
            return helpdeskCredits.setLimit(tx, {
              limit: number("limit"),
              expectedRevision: number("expectedRevision"),
            });
          case "packages":
            return policyPackageViews.list(tx, { page: number("page"), filter: text("filter") });
          case "package-state":
            return policyPackageViews.state(tx, text("draftId"));
          case "read-package":
            return policyPackageViews.bundle(tx, text("draftId"), number("revision"));
          case "package-history":
            return policyPackageViews.history(tx, text("draftId"), number("page"));
          case "edit-package":
            return policyPackageViews.edit(tx, text("draftId"));
          case "package-cases":
            return policyPackageViews.cases(tx, text("draftId"));
          case "read-package-case":
            return policyPackageViews.readCase(
              tx,
              text("draftId"),
              number("revision"),
              text("caseId"),
            );
          case "preview-package":
            return policyPackageDrafts.preview(tx, draftInput());
          case "save-package":
            return policyPackageDrafts.saveDraft(tx, {
              ...draftInput(),
              requestId: text("requestId"),
            });
          case "check-package":
            return policyPackageViews.check(tx, { ...target(), requestId: text("requestId") });
          case "confirm-package-case":
            return policyPackagePublisher.confirmCase(tx, { ...target(), caseId: text("caseId") });
          case "publish-package":
            return policyPackagePublisher.publish(tx, {
              ...target(),
              requestId: text("requestId"),
            });
          case "stop-package":
            return policyPackagePublisher.stop(tx, {
              draftId: text("draftId"),
              documentId: nullableText("documentId"),
              expectedSeq: number("expectedSeq"),
              requestId: text("requestId"),
            });
          default:
            throw new HelpdeskError("INPUT", "처리 종류를 확인하세요.");
        }
      });
    return NextResponse.json({ result }, { headers: PRIVATE_HEADERS });
  } catch (error) {
    const expected =
      error instanceof HelpdeskError ||
      error instanceof AuthError ||
      error instanceof SubscriptionError;
    return NextResponse.json(
      {
        error: expected ? error.message : "처리하지 못했습니다. 입력·권한·보호 설정을 확인하세요.",
      },
      { status: expected ? 400 : 503, headers: PRIVATE_HEADERS },
    );
  }
}
