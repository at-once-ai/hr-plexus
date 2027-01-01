import { NextResponse } from "next/server";
import { PRIVATE_HEADERS } from "@/lib/json-request";
import type { PictureKind } from "@/modules/ats";

export const isKind = (value: unknown): value is PictureKind =>
  value === "cover" || value === "logo" || value === "photo";

// 서버가 새로 저장한 JPG(대표 이미지, 사진)와 PNG(로고)만 나간다. 주소에 버전이 붙어 바꾸면 새로 받는다.
// open: 지원자에게 공개한 그림이라 잡포털 같은 다른 사이트의 쪽에서도 보인다(K4).
export const picture = (kind: PictureKind, image: Buffer, open = false) =>
  new NextResponse(new Uint8Array(image), {
    headers: {
      ...PRIVATE_HEADERS,
      "Cache-Control": "private, max-age=300",
      "Content-Type": kind === "logo" ? "image/png" : "image/jpeg",
      "Content-Length": String(image.length),
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": open ? "cross-origin" : "same-origin",
    },
  });
