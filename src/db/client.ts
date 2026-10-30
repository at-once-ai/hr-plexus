import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { loadEnv } from "@/config/env";
import * as schema from "./schema";

// 로컬 개발 DB(PGlite). 위치는 환경변수로 받는다(PRD 14.4-13). 운영에서는 실제 PostgreSQL로 교체한다(PRD 14.1).

export function createDb(dataDir?: string) {
  // dataDir가 없으면 메모리 DB(테스트용).
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const client = new PGlite(dataDir);
  return { client, db: drizzle(client, { schema }) };
}

export type Db = ReturnType<typeof createDb>["db"];

// 개발 서버가 코드를 다시 불러와도 DB 연결을 하나만 유지한다.
const globalForDb = globalThis as unknown as { appDb?: ReturnType<typeof createDb> };

export function getDb() {
  globalForDb.appDb ??= createDb(loadEnv().pgliteDataDir);
  return globalForDb.appDb.db;
}

// 트랜잭션 안에서 쓰는 DB 핸들
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
