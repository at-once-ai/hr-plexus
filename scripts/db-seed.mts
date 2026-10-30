// 개발 DB에 가상 회사를 만든다. 사용: npm run db:seed (인원 지정: npm run db:seed -- 1000)
// 데이터 이관 시연용 빈 회사: npm run db:seed -- empty
import { isProduction, loadEnv } from "@/config/env";
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { createEmptyCompany, createSampleCompany, SAMPLE_PASSWORD } from "@/modules/core-hr";

// 샘플 데이터는 운영에서 만들지 않는다(PRD 14.4-13)
if (isProduction()) {
  console.error("운영 모드에서는 샘플 회사를 만들 수 없습니다.");
  process.exit(1);
}
const arg = process.argv[2];
const { client, db } = createDb(loadEnv().pgliteDataDir);
await runMigrations(client);
let company: { tenantId: string; accounts: { email: string; role: string }[] };
if (arg === "empty") {
  company = await createEmptyCompany(db);
  console.log(`데이터 이관용 빈 회사 생성 완료: 고객사 ID ${company.tenantId}`);
} else {
  const employees = Number(arg ?? 50);
  company = await createSampleCompany(db, { employees });
  console.log(`가상 회사 생성 완료: 고객사 ID ${company.tenantId}, 사원 ${employees}명`);
}
await client.close();
console.log(`시험 계정 (비밀번호 ${SAMPLE_PASSWORD}):`);
for (const a of company.accounts) console.log(`  ${a.email}  ${a.role}`);
