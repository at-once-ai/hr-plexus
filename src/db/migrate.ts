import { existsSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import type { AppDbHandle } from "./client";

export const MIGRATIONS_FOLDER = "./src/db/migrations";

export async function runMigrations(client: PGlite) {
  if (!existsSync(`${MIGRATIONS_FOLDER}/meta/_journal.json`)) return;
  await migratePglite(drizzlePglite(client), { migrationsFolder: MIGRATIONS_FOLDER });
}

export async function runAppMigrations(handle: AppDbHandle) {
  const journal = `${MIGRATIONS_FOLDER}/meta/_journal.json`;
  if (!existsSync(journal)) {
    throw new Error(`마이그레이션 목록(${journal})을 찾을 수 없습니다.`);
  }
  if (handle.kind === "postgres") {
    await migratePg(drizzlePg(handle.pool), { migrationsFolder: MIGRATIONS_FOLDER });
    return;
  }
  await migratePglite(drizzlePglite(handle.pglite), { migrationsFolder: MIGRATIONS_FOLDER });
}
