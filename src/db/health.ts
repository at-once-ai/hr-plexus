import { sql } from "drizzle-orm";
import type { Db } from "./client";

export async function checkDb(db: Db) {
  const result = await db.execute<{ version: string }>(sql`select version() as version`);
  return { ok: true as const, version: result.rows[0].version };
}
