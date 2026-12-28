// 1-10 운영 환경 사전 점검(O3). 사용: npm run prod:preflight [-- --env-only]
// 비밀값은 출력하지 않으며 모든 항목이 통과해야 종료 코드 0을 반환한다.
import { loadEnv } from "@/config/env";
import { openDb } from "@/db/client";
import { checkProdDb, checkProdEnv } from "@/lib/prod-preflight";

const envOnly = process.argv.includes("--env-only");
const items = [...checkProdEnv()];

if (!envOnly) {
  let env: ReturnType<typeof loadEnv> | null = null;
  try {
    env = loadEnv();
  } catch {
    env = null;
  }
  if (env?.postgres) {
    const handle = openDb(env);
    try {
      items.push(...(await checkProdDb(handle)));
    } finally {
      await handle.close();
    }
  }
}

let failed = 0;
for (const item of items) {
  const tag = item.ok ? "[통과]" : "[실패]";
  console.log(`${tag} ${item.name}: ${item.detail}`);
  if (!item.ok) failed += 1;
}

if (failed > 0) {
  console.error(`\n운영 사전 점검 실패: ${failed}개 항목을 조치하세요.`);
  process.exit(1);
}
console.log(`\n운영 사전 점검 통과 (${items.length}/${items.length} 항목)`);
