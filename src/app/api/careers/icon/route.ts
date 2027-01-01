import { NextResponse } from "next/server";
import sharp from "sharp";
import { BENEFIT_ICONS } from "@/app/benefit-icons";

// 잡포털용 HTML에 쓰는 복지 아이콘(K4). 정해진 그림만 있고 회사 자료는 없다.
const made = new Map<string, Promise<Buffer>>();
const draw = (path: string) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="84" height="84" viewBox="0 0 24 24" fill="none" stroke="#1b1d22" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="${path}"/></svg>`,
    ),
  )
    .png()
    .toBuffer();

export async function GET(request: Request) {
  const name = new URL(request.url).searchParams.get("name") ?? "";
  if (!Object.hasOwn(BENEFIT_ICONS, name)) return new NextResponse(null, { status: 404 });
  const image = made.get(name) ?? draw(BENEFIT_ICONS[name as keyof typeof BENEFIT_ICONS]);
  made.set(name, image);
  const body = await image.catch(() => null);
  if (!body) {
    // 다음 요청에서 다시 그린다.
    made.delete(name);
    return new NextResponse(null, { status: 503 });
  }
  return new NextResponse(new Uint8Array(body), {
    headers: {
      "Cache-Control": "public, max-age=86400",
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
      // 잡포털 쪽에서 불러온다.
      "Cross-Origin-Resource-Policy": "cross-origin",
    },
  });
}
