import { defineConfig } from "drizzle-kit";
import { loadEnv } from "./src/config/env";

export default defineConfig({
  dialect: "postgresql",
  driver: "pglite",
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
  dbCredentials: { url: loadEnv().pgliteDataDir },
});
