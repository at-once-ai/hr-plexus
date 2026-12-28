import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS, readJsonRequest } from "@/lib/json-request";
import { AuthError, SecondFactor, withLiveSession, withSession } from "@/modules/auth";
import {
  ContractConsents,
  ContractDocuments,
  ContractDrafts,
  ContractError,
  ContractSigning,
  ContractTemplates,
  clientOf,
  contractBatchViews,
  contractExpiry,
  contractViews,
  notifyBatchEmployees,
  notifyBatchSigner,
  notifyContract,
  testLink,
} from "@/modules/econtract";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession, sessionToken } from "../../../session";

export const dynamic = "force-dynamic";
const fields: Record<string, readonly string[]> = {
  employees: ["query"],
  signers: ["query"],
  create: [
    "employeeId",
    "employeeUserId",
    "external",
    "companySignerId",
    "companySignerName",
    "template",
    "content",
    "body",
  ],
  revise: ["id", "expectedRevision", "content", "body", "external"],
  "test-link": ["id"],
  "revise-upload": [
    "id",
    "expectedRevision",
    "title",
    "signerTitle",
    "external",
    "expiresOn",
    "marks",
    "confirmed",
  ],
  "expiry-renew": ["id", "note"],
  "expiry-end": ["id", "note"],
  "expiry-snooze": ["id", "remindOn", "note"],
  "consent-withdraw-request": ["id", "note"],
  "consent-withdraw-resolve": ["id", "resolution", "legalReason", "hrNote"],
  cancel: ["id", "expectedRevision"],
  request: ["id", "expectedRevision", "days"],
  recall: ["id", "expectedRevision", "reason"],
  "save-template": ["id", "kind", "expectedRevision", "name", "content"],
  "stop-template": ["id", "expectedRevision"],
  sign: [
    "id",
    "expectedRevision",
    "consent",
    "consentChoice",
    "signature",
    "password",
    "phoneCheck",
    "code",
    "deliverTo",
    "kakaoPhone",
  ],
  "sign-batch": ["id", "digest", "consent", "signature", "password", "phoneCheck", "code"],
  "recall-batch": ["id", "reason"],
  "resend-batch": ["id", "party"],
  decline: ["id", "expectedRevision", "reason"],
  "check-phone": ["id", "phone"],
  "personal-email": ["id"],
  resend: ["id"],
  verify: ["hash"],
};
// 처리한 뒤 다음 사람에게 안내 메일을 보내는 업무
const NOTIFIES = new Set(["request", "sign", "resend"]);
// 2단계 인증을 묻지 않는 처리(T2·T3). 회사 서명은 번호를 넣은 지 10분 안인지 따로 확인한다.
const WITHOUT_SECOND_FACTOR = new Set([
  "employees",
  "signers",
  "sign",
  "sign-batch",
  "decline",
  "check-phone",
  "personal-email",
  "consent-withdraw-request",
  "verify",
]);
const inputError = (message: string) => new ContractError("INPUT", message);
const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: PRIVATE_HEADERS });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ operation: string }> },
) {
  try {
    const { operation } = await params;
    if (!Object.hasOwn(fields, operation)) throw inputError("처리 종류를 확인하세요.");
    // 공통 프록시의 검사와 별도로 API도 Origin 누락/다른 스킴/다른 호스트를 거부한다.
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return refuse("같은 사이트에서 다시 요청하세요.", 403);
    const session = await currentSession();
    if (!session || session.mustChangePassword) return refuse("로그인을 다시 확인하세요.", 401);
    const input = await readJsonRequest(request, fields[operation], 128 * 1024, inputError);
    const text = (name: string) => {
      if (typeof input[name] !== "string") throw inputError("입력 내용을 확인하세요.");
      return input[name] as string;
    };
    const number = (name: string) => {
      if (!Number.isSafeInteger(input[name])) throw inputError("입력 숫자를 확인하세요.");
      return input[name] as number;
    };
    const token = await sessionToken();
    if (!token) throw new AuthError("LOGIN_FAILED", "로그인을 다시 확인하세요.");
    const drafts = new ContractDrafts();
    const templates = new ContractTemplates();
    const signing = new ContractSigning();
    const consents = new ContractConsents();
    const result = await withLiveSession(getDb(), token, async (tx, live): Promise<unknown> => {
      if (!WITHOUT_SECOND_FACTOR.has(operation)) await new SecondFactor().require(tx, live);
      switch (operation) {
        case "employees":
          return contractViews.employees(tx, text("query"));
        case "signers":
          return contractViews.signers(tx, text("query"));
        case "create":
          return drafts.create(tx, {
            employeeId: input.external ? null : text("employeeId"),
            employeeUserId: input.external ? null : text("employeeUserId"),
            external: input.external,
            companySignerId:
              input.companySignerId === undefined || input.companySignerId === null
                ? null
                : text("companySignerId"),
            companySignerName: input.companySignerName,
            template: input.template,
            content: input.content,
            body: input.body,
          });
        case "revise":
          return drafts.revise(
            tx,
            text("id"),
            number("expectedRevision"),
            input.content,
            input.body,
            input.external,
          );
        case "revise-upload":
          return drafts.reviseUpload(tx, text("id"), number("expectedRevision"), {
            title: input.title,
            signerTitle: input.signerTitle,
            external: input.external,
            ...("expiresOn" in input ? { expiresOn: input.expiresOn } : {}),
            marks: input.marks,
            confirmed: input.confirmed,
          });
        case "expiry-renew":
          return drafts.renew(tx, text("id"), input.note);
        case "expiry-end":
          return contractExpiry.end(tx, text("id"), input.note);
        case "expiry-snooze":
          return contractExpiry.snooze(tx, text("id"), input.remindOn, input.note);
        case "consent-withdraw-request":
          return consents.requestWithdrawal(tx, text("id"), input.note);
        case "consent-withdraw-resolve":
          return consents.resolveWithdrawal(tx, text("id"), input.resolution, {
            legalReason: input.legalReason,
            hrNote: input.hrNote,
          });
        case "test-link":
          return testLink(tx, text("id"));
        case "cancel":
          await drafts.cancel(tx, text("id"), number("expectedRevision"));
          return { id: text("id") };
        case "request":
          return drafts.request(tx, text("id"), number("expectedRevision"), number("days"));
        case "recall":
          return signing.recall(tx, text("id"), number("expectedRevision"), text("reason"));
        case "sign":
          return signing.sign(
            tx,
            live,
            {
              id: text("id"),
              expectedRevision: number("expectedRevision"),
              deliverTo: input.deliverTo,
              kakaoPhone: input.kakaoPhone,
              consent: input.consent,
              consentChoice: input.consentChoice,
              signature: input.signature,
              password: text("password"),
              phoneCheck: input.phoneCheck,
              code: input.code,
            },
            clientOf(request.headers),
          );
        case "sign-batch":
          return signing.signBatch(
            tx,
            live,
            {
              id: text("id"),
              digest: input.digest,
              consent: input.consent,
              signature: input.signature,
              password: text("password"),
              phoneCheck: input.phoneCheck,
              code: input.code,
            },
            clientOf(request.headers),
          );
        case "recall-batch":
          return signing.recallBatch(tx, text("id"), text("reason"));
        case "resend-batch":
          if (!["company", "employee"].includes(text("party")))
            throw inputError("메일을 받을 사람을 확인하세요.");
          // 묶음을 볼 수 있는 HR인지 먼저 확인한다.
          return { id: (await contractBatchViews.get(tx, text("id"))).id };
        case "decline":
          return signing.decline(tx, text("id"), number("expectedRevision"), text("reason"));
        case "check-phone":
          return signing.checkEmployeePhone(tx, text("id"), input.phone);
        case "personal-email":
          return signing.employeePersonalEmail(tx, text("id"));
        case "resend":
          // 보낼 수 있는지는 시도를 남기는 트랜잭션에서 함께 확인한다.
          return { id: text("id") };
        case "verify":
          return new ContractDocuments().verify(tx, text("hash"));
        case "save-template":
          return templates.save(tx, {
            id: input.id === null ? null : text("id"),
            kind: input.kind,
            expectedRevision: number("expectedRevision"),
            name: input.name,
            content: input.content,
          });
        case "stop-template":
          return templates.stop(tx, text("id"), number("expectedRevision"));
        default:
          throw inputError("처리 종류를 확인하세요.");
      }
    });
    // 틀린 횟수를 커밋한 뒤 거절한다.
    if (result instanceof AuthError) throw result;
    const run: Parameters<typeof notifyContract>[0] = (fn) => withSession(getDb(), session, fn);
    // 직원에게 한 명씩 보낸 결과나 회사 서명자에게 보낸 결과를 함께 돌려준다.
    if (operation === "sign-batch" || (operation === "resend-batch" && input.party === "employee"))
      return NextResponse.json(
        { result: { ...(result as object), mails: await notifyBatchEmployees(run, text("id")) } },
        { headers: PRIVATE_HEADERS },
      );
    if (operation === "resend-batch")
      return NextResponse.json(
        { result: { mail: await notifyBatchSigner(run, text("id"), { resend: true }) } },
        { headers: PRIVATE_HEADERS },
      );
    if (NOTIFIES.has(operation)) {
      // 메일 결과는 업무 결과와 따로 알린다. 실패해도 이미 처리된 업무는 그대로다.
      const mail = await notifyContract(run, text("id"), {
        resend: operation === "resend",
      });
      return NextResponse.json(
        { result: { ...(result as object), mail } },
        { headers: PRIVATE_HEADERS },
      );
    }
    return NextResponse.json({ result }, { headers: PRIVATE_HEADERS });
  } catch (error) {
    const expected =
      error instanceof ContractError ||
      error instanceof AuthError ||
      error instanceof SubscriptionError;
    return expected
      ? refuse(error.message, 400)
      : refuse("처리하지 못했습니다. 입력·권한·보호 설정을 확인하세요.", 503);
  }
}
