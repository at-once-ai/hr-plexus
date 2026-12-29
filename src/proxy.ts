import { type NextRequest, NextResponse } from "next/server";
import { attendanceLocationEnabled, isProduction } from "@/config/env";

// 모든 요청의 공통 보안 처리(PRD 14.4-13).
// - 운영: HTTP로 들어온 요청은 HTTPS로 보내고 HSTS를 붙인다(개발 PC localhost는 HTTP 허용).
// - 상태를 바꾸는 요청(POST 등)은 출처(Origin)가 우리 사이트가 아니면 거부한다(CSRF).
// - 보안 헤더: CSP(요청마다 새 nonce, 우리 사이트 스크립트만), 형식 추측 금지, 끼워 넣기 금지, 주소 정보 제한.

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function requestHost(request: NextRequest) {
  return request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
}

// 브라우저는 다른 사이트에서 보낸 POST에 Origin을 붙인다. Origin이 없으면 브라우저 밖 요청이다.
export function sameOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === requestHost(request);
  } catch {
    return false;
  }
}

// secure: HTTPS 운영 주소(개발 PC localhost가 아님). 이때만 하위 요청도 HTTPS로 올려 받게 한다
export function contentSecurityPolicy(nonce: string, dev: boolean, secure = !dev) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // 개발 서버는 화면 갱신용 style 태그를 nonce 없이 넣는다
    `style-src 'self' ${dev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(secure ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const production = isProduction();
  const local = LOCAL_HOSTS.has(request.nextUrl.hostname);
  const proto =
    request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "");
  if (production && proto === "http" && !local) {
    const url = request.nextUrl.clone();
    url.protocol = "https:";
    url.host = requestHost(request) || url.host;
    url.port = "";
    return NextResponse.redirect(url, 308);
  }

  if (!SAFE_METHODS.has(request.method) && !sameOrigin(request)) {
    return NextResponse.json(
      { error: "다른 사이트에서 보낸 요청은 처리하지 않습니다." },
      { status: 403 },
    );
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = contentSecurityPolicy(nonce, !production, production && !local);
  // Next.js가 요청 헤더의 CSP에서 nonce를 읽어 자체 스크립트에 붙인다
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  // 위치는 출퇴근 체크를 위해 우리 사이트에만, 그것도 위치 확인을 켠 환경에서만 연다(2-1e L7).
  const geolocation = attendanceLocationEnabled() ? "(self)" : "()";
  response.headers.set(
    "Permissions-Policy",
    `camera=(), microphone=(), geolocation=${geolocation}`,
  );
  if (production && !local) {
    response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  return response;
}

export const config = {
  matcher: [{ source: "/((?!_next/static|_next/image|favicon.ico).*)" }],
};
