import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { AuthError } from "@/modules/auth";
import {
  HelpdeskAnswerEngine,
  HelpdeskError,
  helpdeskCredits,
  inquiries,
  regulations,
  withHelpdeskSession,
} from "@/modules/helpdesk";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession, sessionToken } from "../../../session";
import { PRIVATE_HEADERS, readHelpdeskJson } from "../boundary";

export const dynamic = "force-dynamic";
const fields: Record<string, readonly string[]> = {
  ask: ["requestId", "question"],
  "request-status": ["requestId", "question"],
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
      operation === "draft" ? 2 * 1024 * 1024 : 16 * 1024,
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
    const db = getDb();
    const token = await sessionToken();
    if (!token) throw new AuthError("LOGIN_FAILED", "로그인을 다시 확인하세요.");
    let result: unknown;
    if (operation === "ask") {
      result = await new HelpdeskAnswerEngine(db).ask(token, {
        requestId: text("requestId"),
        question: text("question"),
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
