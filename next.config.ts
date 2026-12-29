import type { NextConfig } from "next";

// 보안 헤더(PRD 14.4-13). 페이지·API는 src/proxy.ts가 CSP까지 붙이고,
// 여기서는 proxy를 거치지 않는 정적 파일에도 기본 헤더를 붙인다.
const BASE_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const PDF_WORKER = [
  "./workers/**",
  "./node_modules/pdfjs-dist/package.json",
  "./node_modules/pdfjs-dist/{legacy/build/pdf.mjs,legacy/build/pdf.worker.mjs}",
  "./node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm,iccs}/**",
  "./node_modules/@napi-rs/**",
];

const nextConfig: NextConfig = {
  // 컨테이너·서버리스 배포용 최소 실행 번들(1-10 O3).
  output: "standalone",
  // 작업 규칙은 CLAUDE.md에서 관리하므로 next dev의 AGENTS.md 자동 생성을 끈다.
  agentRules: false,
  // 10MB PDF에 양식 값이 더해져도 proxy가 본문을 자르지 않게 한다. 크기는 각 API가 읽기 전에 확인한다.
  experimental: { agentUpgrade: false, proxyClientMaxBodySize: "11mb" },
  // PGlite는 WASM 파일을 직접 읽으므로 번들링하지 않고 Node에서 그대로 불러온다. pg/exceljs도 Node 그대로 쓴다.
  serverExternalPackages: [
    "@electric-sql/pglite",
    "pg",
    "exceljs",
    "sharp",
    "pdf-lib",
    "@pdf-lib/fontkit",
  ],
  // 올린 PDF를 바꾸는 별도 프로세스는 빌드에 묶이지 않으므로 필요한 파일을 함께 내보낸다.
  outputFileTracingIncludes: {
    "/*": ["./assets/fonts/NanumGothic-Regular.ttf", "./docs/migration-guide.md"],
    "/api/econtract/upload": PDF_WORKER,
    "/api/careers/file": PDF_WORKER,
  },
  // 서버 종류를 응답 헤더로 알리지 않는다
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: BASE_HEADERS }];
  },
};

export default nextConfig;
