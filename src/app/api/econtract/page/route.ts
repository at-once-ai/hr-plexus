import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS } from "@/lib/json-request";
import { AuthError, withSession } from "@/modules/auth";
import { ContractDrafts, ContractError, ContractSigning } from "@/modules/econtract";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession } from "../../../session";
import { pageImage } from "./image";

export const dynamic = "force-dynamic";
const refuse = (status: number) => new NextResponse(null, { status, headers: PRIVATE_HEADERS });

// 올린 계약서의 한 쪽. 관리하는 사람은 그대로, 회사 서명자는 받은 계약으로 연다.
export async function GET(request: Request) {
  const session = await currentSession();
  if (!session || session.mustChangePassword) return refuse(401);
  const query = new URL(request.url).searchParams;
  const id = query.get("id") ?? "";
  const page = Number(query.get("page"));
  try {
    const image = await withSession(getDb(), session, async (tx) =>
      query.get("view") === "received"
        ? (await new ContractSigning().page(tx, id, page)).image
        : new ContractDrafts().page(tx, id, page),
    );
    return pageImage(image);
  } catch (error) {
    const expected =
      error instanceof ContractError ||
      error instanceof AuthError ||
      error instanceof SubscriptionError;
    return refuse(expected ? 404 : 503);
  }
}
