import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 작업 규칙은 CLAUDE.md에서 관리하므로 next dev의 AGENTS.md 자동 생성을 끈다.
  agentRules: false,
  // PGlite는 WASM 파일을 직접 읽으므로 번들링하지 않고 Node에서 그대로 불러온다. exceljs도 Node 그대로 쓴다.
  serverExternalPackages: ["@electric-sql/pglite", "exceljs"],
};

export default nextConfig;
