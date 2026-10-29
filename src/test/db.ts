import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { TEMPLATE_PATH } from "./global-setup";

// 마이그레이션이 끝난 저장본을 불러와 테스트 전용 메모리 DB를 만든다.
export async function createTestDb() {
  const client = new PGlite({ loadDataDir: new Blob([readFileSync(TEMPLATE_PATH)]) });
  await client.waitReady;
  return { client, db: drizzle(client, { schema }) };
}
