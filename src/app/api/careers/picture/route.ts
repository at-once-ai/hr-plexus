import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS } from "@/lib/json-request";
import { AtsError, CareerIntake } from "@/modules/ats";
import { isKind, picture } from "../../ats/picture/reply";

export const dynamic = "force-dynamic";
const empty = (status: number) => new NextResponse(null, { status, headers: PRIVATE_HEADERS });

// 지원자가 보는 로고, 대표 이미지, 사진. 닫힌 페이지, 끝난 공고, 그림이 없는 경우를 구분해 알려 주지 않는다.
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const kind = query.get("kind");
  if (!isKind(kind)) return empty(404);
  try {
    const intake = new CareerIntake(getDb());
    return picture(
      kind,
      await intake.picture(query.get("slug") ?? "", kind, query.get("id") ?? ""),
      true,
    );
  } catch (error) {
    return empty(error instanceof AtsError ? 404 : 503);
  }
}
