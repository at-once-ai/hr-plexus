import { NextResponse } from "next/server";
import { LIMITS } from "@/lib/input";
import { revertHistoryMigration } from "@/modules/migration";
import { asUser } from "../../shared";

export const dynamic = "force-dynamic";

// 사유(JSON)만 받는다. 요청 크기를 읽기 전에 확인한다(PRD 14.4-13).
const MAX_BODY = LIMITS.text * 4 + 1024;

export async function POST(request: Request) {
  const length = Number(request.headers.get("content-length"));
  if (!request.headers.get("content-length") || !Number.isFinite(length) || length > MAX_BODY) {
    return NextResponse.json(
      { error: "요청이 너무 크거나 크기를 알 수 없습니다." },
      { status: 413 },
    );
  }
  let reason: unknown;
  try {
    reason = ((await request.json()) as { reason?: unknown }).reason;
  } catch {
    return NextResponse.json({ error: "요청을 읽을 수 없습니다." }, { status: 400 });
  }
  if (typeof reason !== "string") {
    return NextResponse.json({ error: "되돌리는 사유를 입력하세요." }, { status: 400 });
  }
  return asUser(async (tx) => {
    await revertHistoryMigration(tx, { reason });
    return NextResponse.json({ ok: true });
  });
}
