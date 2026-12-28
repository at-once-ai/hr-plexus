import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { checkDb } from "@/db/health";

export const dynamic = "force-dynamic";

const HEALTH_HEADERS = {
  "Cache-Control": "no-store",
};

// 상태 확인. 실패 사유(내부 오류 내용)는 응답에 담지 않고 서버 로그에만 남긴다(PRD 14.4-13, 1-10 O3).
export async function GET() {
  try {
    await checkDb(getDb());
    // DB 종류·버전 같은 내부 정보는 응답에 담지 않는다
    return NextResponse.json({ app: "ok", db: { ok: true } }, { headers: HEALTH_HEADERS });
  } catch (error) {
    console.error("[health]", error);
    return NextResponse.json(
      { app: "ok", db: { ok: false } },
      { status: 503, headers: HEALTH_HEADERS },
    );
  }
}
