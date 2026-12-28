// DB(DATABASE_URL 또는 로컬 PGlite)에 마이그레이션을 적용한다. 사용: npm run db:migrate
import { openDb } from "@/db/client";
import { runAppMigrations } from "@/db/migrate";

const handle = openDb();
try {
  await runAppMigrations(handle);
  console.log(`마이그레이션 적용 완료 (${handle.kind})`);
} finally {
  await handle.close();
}
