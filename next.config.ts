import type { NextConfig } from "next";

// 보안 헤더(PRD 14.4-13). 페이지·API는 src/proxy.ts가 CSP까지 붙이고,
// 여기서는 proxy를 거치지 않는 정적 파일에도 기본 헤더를 붙인다.
const BASE_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  // 작업 규칙은 CLAUDE.md에서 관리하므로 next dev의 AGENTS.md 자동 생성을 끈다.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // PGlite는 WASM 파일을 직접 읽으므로 번들링하지 않고 Node에서 그대로 불러온다. exceljs도 Node 그대로 쓴다.
  serverExternalPackages: [
    "@electric-sql/pglite",
    "exceljs",
    "sharp",
    "pdf-lib",
    "@pdf-lib/fontkit",
  ],
  outputFileTracingIncludes: { "/*": ["./assets/fonts/NanumGothic-Regular.ttf"] },
  // 서버 종류를 응답 헤더로 알리지 않는다
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: BASE_HEADERS }];
  },
};

export default nextConfig;
