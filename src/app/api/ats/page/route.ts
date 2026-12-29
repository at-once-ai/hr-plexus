import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS } from "@/lib/json-request";
import { AtsError, applicantPage } from "@/modules/ats";
import { AuthError, withSession } from "@/modules/auth";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession } from "../../../session";
import { pageImage } from "../../econtract/page/image";

export const dynamic = "force-dynamic";
const refuse = (status: number) => new NextResponse(null, { status, headers: PRIVATE_HEADERS });

// 같은 사람이 같은 파일을 넘겨 보는 동안에는 열람 기록을 되풀이하지 않는다.
// 여러 쪽을 동시에 열거나 서버가 다시 켜지면 몇 건 더 남을 수 있지만, 빠지지는 않는다.
const QUIET_MS = 10 * 60_000;
const opened = new Map<string, number>();

// 지원서 첨부의 한 쪽(그림)
export async function GET(request: Request) {
  const session = await currentSession();
  if (!session || session.mustChangePassword) return refuse(401);
  const query = new URL(request.url).searchParams;
  const [id, file, page] = ["id", "file", "page"].map((key) => query.get(key) ?? "");
  const key = `${session.userId}:${id.toLowerCase()}:${Number(file)}`;
  const now = Date.now();
  const record = now - (opened.get(key) ?? 0) > QUIET_MS;
  try {
    const image = await withSession(getDb(), session, (tx) =>
      applicantPage(tx, id, Number(file), Number(page), record),
    );
    if (record) {
      for (const [old, time] of opened) if (now - time > QUIET_MS) opened.delete(old);
      opened.set(key, now);
    }
    return pageImage(image);
  } catch (error) {
    const expected =
      error instanceof AtsError || error instanceof AuthError || error instanceof SubscriptionError;
    return refuse(expected ? 404 : 503);
  }
}
