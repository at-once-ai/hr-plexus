import { NextResponse } from "next/server";
import { PRIVATE_HEADERS } from "@/lib/json-request";

// 계약서 쪽은 저장하지 않게 하고, 그림이 아닌 것으로 해석되지 않게 한다.
export const pageImage = (image: Buffer) =>
  new NextResponse(new Uint8Array(image), {
    headers: {
      ...PRIVATE_HEADERS,
      "Content-Type": "image/jpeg",
      "Content-Length": String(image.length),
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
