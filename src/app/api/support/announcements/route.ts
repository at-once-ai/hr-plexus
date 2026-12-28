import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { AuthError, withSession } from "@/modules/auth";
import { listPublishedAnnouncements } from "@/modules/support";
import { currentSession } from "../../../session";

export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

// 1-9 고객센터 연결(S1·S3): 로그인한 활성 고객사 계정에게만 게시 중인 운영사 공지를 반환한다.
export async function GET() {
  try {
    const session = await currentSession();
    if (!session) {
      return NextResponse.json(
        { error: "로그인이 필요합니다." },
        { status: 401, headers: PRIVATE_HEADERS },
      );
    }
    if (session.mustChangePassword) {
      return NextResponse.json(
        { error: "비밀번호를 바꾼 뒤 사용할 수 있습니다." },
        { status: 403, headers: PRIVATE_HEADERS },
      );
    }
    const items = await withSession(getDb(), session, (tx) => listPublishedAnnouncements(tx));
    return NextResponse.json(
      {
        announcements: items.map((item) => ({
          id: item.id,
          kind: item.kind,
          title: item.title,
          body: item.body,
          maintenanceStart: item.maintenanceStart?.toISOString() ?? null,
          maintenanceEnd: item.maintenanceEnd?.toISOString() ?? null,
          publishedAt: item.publishedAt.toISOString(),
        })),
      },
      { status: 200, headers: PRIVATE_HEADERS },
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: 403, headers: PRIVATE_HEADERS });
    }
    return NextResponse.json(
      { error: "공지를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요." },
      { status: 503, headers: PRIVATE_HEADERS },
    );
  }
}
