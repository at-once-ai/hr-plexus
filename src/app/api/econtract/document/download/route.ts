import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS, readJsonRequest } from "@/lib/json-request";
import { AuthError, withLiveSession } from "@/modules/auth";
import { ContractDocuments, ContractError, companyTime } from "@/modules/econtract";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession, sessionToken } from "../../../../session";

export const dynamic = "force-dynamic";
const inputError = (message: string) => new ContractError("INPUT", message);
const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: PRIVATE_HEADERS });

// 완료 PDF 사본을 내준다. 사본을 만드는 동안 DB를 잡아 두지 않도록 읽기와 기록을 나누고,
// 내주기 직전에 로그인과 권한을 다시 확인한다.
export async function POST(request: Request) {
  try {
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return refuse("같은 사이트에서 다시 요청하세요.", 403);
    const session = await currentSession();
    const token = await sessionToken();
    if (!session || session.mustChangePassword || !token)
      return refuse("로그인을 다시 확인하세요.", 401);
    const { id, reason } = await readJsonRequest(request, ["id", "reason"], 8192, inputError);
    if (typeof id !== "string") throw inputError("입력 내용을 확인하세요.");
    const documents = new ContractDocuments();
    const { number, pdf, at } = await withLiveSession(getDb(), token, async (tx) => ({
      ...(await documents.original(tx, id)),
      at: await companyTime(tx),
    }));
    const copy = await documents.copy(pdf, { email: session.email, at });
    await withLiveSession(getDb(), token, (tx) => documents.record(tx, id, copy, reason));
    return new NextResponse(new Uint8Array(copy), {
      headers: {
        ...PRIVATE_HEADERS,
        "Content-Type": "application/pdf",
        "Content-Length": String(copy.length),
        "Content-Disposition": `attachment; filename="${number}.pdf"`,
      },
    });
  } catch (error) {
    return error instanceof ContractError ||
      error instanceof AuthError ||
      error instanceof SubscriptionError
      ? refuse(error.message, 400)
      : refuse("문서를 준비하지 못했습니다. 잠시 뒤 다시 시도하세요.", 503);
  }
}
