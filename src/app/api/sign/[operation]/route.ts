import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS, readJsonRequest } from "@/lib/json-request";
import { ContractError, ContractExternal, clientOf } from "@/modules/econtract";
import { SubscriptionError } from "@/modules/subscription";
import { SIGN_COOKIE, signCookieOptions } from "../../../sign/cookie";

export const dynamic = "force-dynamic";
const fields: Record<string, readonly string[]> = {
  open: ["token"],
  verify: ["token", "notice", "name", "phone"],
  sign: ["id", "expectedRevision", "consent", "signature", "name", "phone"],
  decline: ["id", "expectedRevision", "reason"],
  leave: [],
  download: ["id"],
};
const inputError = (message: string) => new ContractError("INPUT", message);
const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: PRIVATE_HEADERS });

// 회사 계정이 없는 계약 상대방의 처리. 직원 로그인 쿠키는 읽지 않는다.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ operation: string }> },
) {
  try {
    const { operation } = await params;
    if (!Object.hasOwn(fields, operation)) throw inputError("처리 종류를 확인하세요.");
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return refuse("같은 사이트에서 다시 요청하세요.", 403);
    const input = await readJsonRequest(request, fields[operation], 128 * 1024, inputError);
    const external = new ContractExternal(getDb());
    const session = (await cookies()).get(SIGN_COOKIE)?.value;
    const revision = () => {
      if (!Number.isSafeInteger(input.expectedRevision))
        throw inputError("입력 내용을 확인하세요.");
      return input.expectedRevision as number;
    };
    const done = (result: unknown = null) =>
      NextResponse.json({ result }, { headers: PRIVATE_HEADERS });
    switch (operation) {
      case "open":
        return done(await external.open(input.token));
      case "verify": {
        const { token, notice, name, phone } = input;
        const value = await external.verify(token, { notice, name, phone });
        const response = done();
        response.cookies.set(SIGN_COOKIE, value, signCookieOptions());
        return response;
      }
      case "sign":
        return done(
          await external.sign(
            session,
            {
              id: input.id,
              expectedRevision: revision(),
              consent: input.consent,
              signature: input.signature,
              name: input.name,
              phone: input.phone,
            },
            clientOf(request.headers),
          ),
        );
      case "decline": {
        await external.decline(session, input.id, revision(), input.reason);
        const response = done();
        response.cookies.delete(SIGN_COOKIE);
        return response;
      }
      case "leave": {
        const response = done();
        response.cookies.delete(SIGN_COOKIE);
        // 이미 끝난 인증이어도 쿠키는 지운다.
        await external.leave(session).catch((error) => {
          if (!(error instanceof ContractError)) throw error;
        });
        return response;
      }
      default: {
        const { number, copy } = await external.download(session, input.id);
        return new NextResponse(new Uint8Array(copy), {
          headers: {
            ...PRIVATE_HEADERS,
            "Content-Type": "application/pdf",
            "Content-Length": String(copy.length),
            "Content-Disposition": `attachment; filename="${number}.pdf"`,
          },
        });
      }
    }
  } catch (error) {
    if (error instanceof ContractError) return refuse(error.message, 400);
    if (error instanceof SubscriptionError)
      return refuse("지금은 이 계약을 열 수 없습니다. 계약을 보낸 회사에 문의하세요.", 400);
    return refuse("처리하지 못했습니다. 잠시 뒤 다시 시도하세요.", 503);
  }
}
