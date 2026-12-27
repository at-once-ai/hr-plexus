import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS } from "@/lib/json-request";
import { AuthError, withSession } from "@/modules/auth";
import { ContractBulk, ContractError } from "@/modules/econtract";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession } from "../../../../session";

export const dynamic = "force-dynamic";
const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: PRIVATE_HEADERS });

// 서식별 빈 엑셀 양식(B1). 직원 정보는 넣지 않는다.
export async function GET(request: Request) {
  const session = await currentSession();
  if (!session || session.mustChangePassword) return refuse("로그인을 다시 확인하세요.", 401);
  const ref = new URL(request.url).searchParams.get("template") ?? "";
  try {
    const { name, file } = await withSession(getDb(), session, (tx) =>
      new ContractBulk().sheet(tx, ref),
    );
    const title = `일괄등록_${name.replace(/[\\/:*?"<>|]/g, " ")}.xlsx`;
    return new Response(new Uint8Array(file), {
      headers: {
        ...PRIVATE_HEADERS,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(title)}`,
      },
    });
  } catch (error) {
    return error instanceof ContractError ||
      error instanceof AuthError ||
      error instanceof SubscriptionError
      ? refuse(error.message, 400)
      : refuse("양식을 만들지 못했습니다. 잠시 뒤 다시 시도하세요.", 503);
  }
}
