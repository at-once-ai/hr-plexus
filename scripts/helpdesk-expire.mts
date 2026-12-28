// 합성 문의의30일 원문 만료 확인용. 실제 고객 보관/파기 운영 승인이 아니다.
import { type Env, helpdeskKeyDbEnv } from "@/config/env";
import { openDb } from "@/db/client";
import { withContext } from "@/modules/auth";
import { inquiries } from "@/modules/helpdesk";

const [tenant, ...extra] = process.argv.slice(2);
if (
  !tenant ||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenant) ||
  extra.length
) {
  console.error("사용: npm run helpdesk:expire -- <합성 고객사 ID>");
  process.exit(1);
}
let env: Env;
try {
  env = helpdeskKeyDbEnv();
} catch {
  console.error(
    "합성 시험 대상 DATABASE_URL 또는 PGLITE_DATA_DIR을 명시하세요. 연결하지 않았습니다.",
  );
  process.exit(1);
}
const handle = openDb(env);
const { db } = handle;
try {
  let count = 0;
  for (;;) {
    const batch = await withContext(db, tenant, { kind: "system" }, (tx) => inquiries.expire(tx));
    count += batch.count;
    if (!batch.count) break;
  }
  console.log(`만료 합성 문의 ${count}건의 원문 제거 완료(원문 출력 없음).`);
} catch {
  console.error("만료 문의를 처리하지 못했습니다. 시험 모드·대상·권한을 확인하세요.");
  process.exitCode = 1;
} finally {
  await handle.close();
}
