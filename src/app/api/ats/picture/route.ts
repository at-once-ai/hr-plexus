import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS } from "@/lib/json-request";
import {
  AtsError,
  addPhoto,
  normalizePicture,
  requireBrandEditor,
  requireCoverEditor,
  setCover,
  setLogo,
  viewPicture,
} from "@/modules/ats";
import { PICTURE } from "@/modules/ats/client";
import { AuthError, withSession } from "@/modules/auth";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession } from "../../../session";
import { readForm } from "../../migration/upload";
import { isKind, picture } from "./reply";

export const dynamic = "force-dynamic";
const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: PRIVATE_HEADERS });
const expected = (error: unknown): error is Error =>
  error instanceof AtsError || error instanceof AuthError || error instanceof SubscriptionError;

// HR 화면의 미리 보기에 쓰는 로고, 대표 이미지, 사진
export async function GET(request: Request) {
  const empty = (status: number) => new NextResponse(null, { status, headers: PRIVATE_HEADERS });
  const session = await currentSession();
  if (!session || session.mustChangePassword) return empty(401);
  const query = new URL(request.url).searchParams;
  const kind = query.get("kind");
  if (!isKind(kind)) return empty(404);
  try {
    const image = await withSession(getDb(), session, (tx) =>
      viewPicture(tx, kind, query.get("id") ?? ""),
    );
    return image ? picture(kind, image) : empty(404);
  } catch (error) {
    return empty(expected(error) ? 404 : 503);
  }
}

// 로고, 대표 이미지, 사진을 올린다. 권한을 본문보다 먼저 확인하고, 사진을 바꾸는 동안에는 DB를 잡아 두지 않는다.
export async function POST(request: Request) {
  try {
    if (request.headers.get("origin") !== new URL(request.url).origin) {
      return refuse("같은 사이트에서 다시 요청하세요.", 403);
    }
    const session = await currentSession();
    if (!session || session.mustChangePassword) return refuse("로그인을 다시 확인하세요.", 401);
    const kind = request.headers.get("x-ats-kind");
    const id = request.headers.get("x-ats-id") ?? "";
    const seen = request.headers.get("x-ats-version") ?? "";
    if (!isKind(kind) || !/^\d{1,9}$/.test(seen)) {
      return refuse("화면을 새로 고친 뒤 다시 올려 주세요.", 400);
    }
    await withSession(getDb(), session, (tx) =>
      kind === "logo"
        ? requireBrandEditor(tx)
        : requireCoverEditor(tx, id, kind === "photo" ? "ats.posting.photos" : undefined),
    );
    const read = await readForm(request, PICTURE.mb * 1024 * 1024);
    if ("error" in read) return refuse(read.error, read.status);
    const image = await normalizePicture(kind, new Uint8Array(await read.file.arrayBuffer()));
    await withSession(getDb(), session, (tx) =>
      kind === "logo"
        ? setLogo(tx, Number(seen), image)
        : kind === "photo"
          ? addPhoto(tx, id, Number(seen), {
              section: request.headers.get("x-ats-section") ?? "",
              image,
            })
          : setCover(tx, id, Number(seen), { image }),
    );
    revalidatePath("/ats", "layout");
    return NextResponse.json({ result: null }, { headers: PRIVATE_HEADERS });
  } catch (error) {
    if (expected(error)) {
      const status =
        error instanceof AtsError
          ? { INVALID_INPUT: 400, NOT_FOUND: 404, CONFLICT: 409 }[error.code as string]
          : 403;
      return refuse(error.message, status ?? 400);
    }
    console.error("[ats.picture]", error instanceof Error ? error.name : "UNKNOWN");
    return refuse("사진을 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.", 500);
  }
}
