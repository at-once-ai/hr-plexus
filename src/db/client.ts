import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import pg from "pg";
import { type Env, loadEnv, type PostgresConfig } from "@/config/env";
import * as schema from "./schema";

// 로컬 개발·테스트는 PGlite, 운영 및 DATABASE_URL 지정 시 실제 PostgreSQL 18(pg Pool)로 연결한다(PRD 14.1, 1-10 O2).

export function createDb(dataDir?: string) {
  // dataDir가 없으면 메모리 DB(테스트용).
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const client = new PGlite(dataDir);
  return { client, db: drizzlePglite(client, { schema }) };
}

export type Db = ReturnType<typeof createDb>["db"];

export type AppDbHandle =
  | {
      kind: "pglite";
      db: Db;
      pglite: PGlite;
      close: () => Promise<void>;
    }
  | {
      kind: "postgres";
      db: Db;
      pool: pg.Pool;
      close: () => Promise<void>;
    };

export function createPostgresDb(
  config: PostgresConfig,
): Extract<AppDbHandle, { kind: "postgres" }> {
  const ssl =
    config.sslMode === "disable"
      ? false
      : config.sslMode === "require"
        ? { rejectUnauthorized: false }
        : { rejectUnauthorized: true, ...(config.caCert ? { ca: config.caCert } : {}) };
  // connectionString 대신 분해 필드를 직접 전달해 URL 쿼리 파라미터의 옵션 덮어쓰기를 원천 차단한다.
  const pool = new pg.Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl,
    max: config.poolMax,
    statement_timeout: config.statementTimeoutMs,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    application_name: "hr-plexus",
  });
  // 유휴 커넥션 오류(RDS 페일오버·점검 재시작 등)로 서버 프로세스가 즉시 종료되지 않도록 처리한다.
  pool.on("error", (err) => {
    console.error("[db:pool]", err instanceof Error ? err.message : "unexpected pool error");
  });
  return {
    kind: "postgres",
    pool,
    db: drizzlePg(pool, { schema }) as unknown as Db,
    close: () => pool.end(),
  };
}

export function openDb(env: Env = loadEnv()): AppDbHandle {
  if (env.postgres) return createPostgresDb(env.postgres);
  const { client, db } = createDb(env.pgliteDataDir);
  return {
    kind: "pglite",
    db,
    pglite: client,
    close: () => client.close(),
  };
}

// 개발 서버가 코드를 다시 불러와도 DB 연결을 하나만 유지한다.
const globalForDb = globalThis as unknown as { appDb?: AppDbHandle };

export function getDb(): Db {
  globalForDb.appDb ??= openDb();
  return globalForDb.appDb.db;
}

// 트랜잭션 안에서 쓰는 DB 핸들
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
