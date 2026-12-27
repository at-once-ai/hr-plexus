import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS } from "@/lib/json-request";
import { ContractError, ContractExternal } from "@/modules/econtract";
import { SubscriptionError } from "@/modules/subscription";
import { SIGN_COOKIE } from "../../../sign/cookie";
import { pageImage } from "../../econtract/page/image";

export const dynamic = "force-dynamic";
const refuse = (status: number) => new NextResponse(null, { status, headers: PRIVATE_HEADERS });

// 본인 확인을 마친 외부인이 보는 올린 계약서의 한 쪽
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  try {
    const session = (await cookies()).get(SIGN_COOKIE)?.value;
    const image = await new ContractExternal(getDb()).page(
      session,
      query.get("id"),
      Number(query.get("page")),
    );
    return pageImage(image);
  } catch (error) {
    return refuse(error instanceof ContractError || error instanceof SubscriptionError ? 404 : 503);
  }
}
