// 개발 DB에 가상 회사를 만든다. 사용: npm run db:seed (인원 지정: npm run db:seed -- 1000)
// 데이터 이관 시연용 빈 회사: npm run db:seed -- empty
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { createEmptyCompany, createSampleCompany, SAMPLE_PASSWORD } from "@/modules/core-hr";

const arg = process.argv[2];
const { client, db } = createDb(process.env.PGLITE_DATA_DIR ?? "./.data/pglite");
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
