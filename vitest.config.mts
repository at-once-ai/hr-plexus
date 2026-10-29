import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    // PGlite는 시작할 때 DB를 초기화하느라 이 PC에서 약 40초 걸린다.
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
