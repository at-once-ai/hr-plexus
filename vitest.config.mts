import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    globalSetup: ["./src/test/global-setup.ts"],
    // 테스트만 bcrypt 비용을 낮춘다(계정을 많이 만듦). 운영은 항상 12(src/config/env.ts)
    env: { BCRYPT_COST: "4" },
    // 저장본 DB를 처음 만들 때 PGlite 초기화가 이 PC에서 최대 수십 초 걸린다.
    hookTimeout: 180_000,
    testTimeout: 60_000,
  },
});
