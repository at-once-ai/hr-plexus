import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS } from "@/lib/json-request";
import { parseStrictJson } from "@/lib/strict-json";
import { AuthError, SecondFactor, withLiveSession } from "@/modules/auth";
import { ContractDrafts, ContractError, convertPdf, requireBusiness } from "@/modules/econtract";
import { UPLOAD_MB } from "@/modules/econtract/client";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession, sessionToken } from "../../../session";
import { readForm } from "../../migration/upload";

export const dynamic = "force-dynamic";
const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: PRIVATE_HEADERS });
const KEYS = [
  "id",
  "expectedRevision",
  "title",
  "signerTitle",
  "external",
  "expiresOn",
  "renewalOf",
  "companySignerId",
  "companySignerName",
];
function optionsOf(value: FormDataEntryValue | null) {
  let parsed: unknown = null;
  try {
    if (typeof value === "string" && value.length <= 10_000) parsed = parseStrictJson(value);
  } catch {
    // 아래에서 같은 말로 거절한다.
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.keys(parsed).some((key) => !KEYS.includes(key))
  )
    throw new ContractError("INPUT", "입력 내용을 확인하세요. 화면을 새로고침한 뒤 다시 하세요.");
  return parsed as Record<string, unknown>;
}

// 업무 계약에 쓸 PDF를 올린다(X10). 권한을 먼저 확인하고, 바꾸는 동안에는 DB를 잡아 두지 않는다.
export async function POST(request: Request) {
  try {
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return refuse("같은 사이트에서 다시 요청하세요.", 403);
    const session = await currentSession();
    const token = await sessionToken();
    if (!session || session.mustChangePassword || !token)
      return refuse("로그인을 다시 확인하세요.", 401);
    const allowed = <T>(fn: Parameters<typeof withLiveSession<T>>[2]) =>
      withLiveSession(getDb(), token, async (tx, live) => {
        await new SecondFactor().require(tx, live);
        await requireBusiness(tx);
        return fn(tx, live);
      });
    await allowed(async () => null);
    const owner = { tenant: session.tenantId, user: session.userId };
    const read = await readForm(request, UPLOAD_MB * 1024 * 1024);
    if ("error" in read) return refuse(read.error, read.status);
    const { id, expectedRevision, companySignerId, companySignerName, ...input } = optionsOf(
      read.form.get("options"),
    );
    const { title, signerTitle, external, expiresOn, renewalOf } = input;
    const file = await convertPdf(
      new Uint8Array(await read.file.arrayBuffer()),
      owner,
      request.signal,
    );
    const drafts = new ContractDrafts();
    const result = await allowed((tx) =>
      id
        ? drafts.reviseUpload(
            tx,
            String(id),
            Number(expectedRevision),
            {
              title,
              signerTitle,
              external,
              ...("expiresOn" in input ? { expiresOn } : {}),
            },
            file,
          )
        : drafts.createUpload(
            tx,
            {
              title,
              signerTitle,
              external,
              expiresOn,
              renewalOf,
              companySignerId: String(companySignerId),
              companySignerName,
            },
            file,
          ),
    );
    return NextResponse.json({ result }, { headers: PRIVATE_HEADERS });
  } catch (error) {
    return error instanceof ContractError ||
      error instanceof AuthError ||
      error instanceof SubscriptionError
      ? refuse(error.message, 400)
      : refuse("처리하지 못했습니다. 계약 목록에 만들어졌는지 확인한 뒤 다시 시도하세요.", 503);
  }
}
