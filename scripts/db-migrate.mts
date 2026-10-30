// 개발 DB(.data/pglite)에 마이그레이션을 적용한다. 사용: npm run db:migrate
import { loadEnv } from "@/config/env";
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";

const { client } = createDb(loadEnv().pgliteDataDir);
await runMigrations(client);
await client.close();
console.log("마이그레이션 적용 완료");
