import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { verificationIp, verifyCertificate } from "@/modules/hris/certificates";
import { boundedBody, PRIVATE_HEADERS } from "../shared";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    const ip = verificationIp(request.headers);
    const bytes = await boundedBody(request, 1024);
    let raw: unknown;
    try {
      raw = JSON.parse(bytes.toString("utf8"));
    } catch {
      raw = {};
    }
    const data =
      raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const allowed = Object.keys(data).every((k) => ["token", "digest"].includes(k));
    const result = await verifyCertificate(
      getDb(),
      allowed ? data.token : null,
      allowed ? (data.digest ?? null) : null,
      ip,
    );
    if (result && "limited" in result)
      return NextResponse.json(
        { error: "확인 요청이 많습니다. 잠시 뒤 다시 시도하세요." },
        { status: 429, headers: PRIVATE_HEADERS },
      );
    return NextResponse.json({ result }, { headers: PRIVATE_HEADERS });
  } catch {
    return NextResponse.json(
      { error: "진위 확인을 사용할 수 없습니다. 잠시 뒤 다시 시도하세요." },
      { status: 503, headers: PRIVATE_HEADERS },
    );
  }
}
