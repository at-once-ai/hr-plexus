import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

export const TEMPLATE_PATH = "./.data/test-template.tar";
const MIGRATIONS = "./src/db/migrations";

// 테스트 실행마다 한 번만 DB를 만들고 마이그레이션을 적용해 파일로 저장한다.
// 각 테스트 파일은 이 파일을 불러와 쓴다(새로 만들기 수십 초 → 불러오기 약 1초).
export default async function setup() {
  const client = new PGlite();
  await client.waitReady;
  if (existsSync(`${MIGRATIONS}/meta/_journal.json`)) {
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS });
  }
  const dump = await client.dumpDataDir("none");
  await client.close();
  mkdirSync("./.data", { recursive: true });
  writeFileSync(TEMPLATE_PATH, Buffer.from(await dump.arrayBuffer()));
}
