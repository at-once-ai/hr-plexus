import { existsSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

export const MIGRATIONS_FOLDER = "./src/db/migrations";

export async function runMigrations(client: PGlite) {
  if (!existsSync(`${MIGRATIONS_FOLDER}/meta/_journal.json`)) return;
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
}
