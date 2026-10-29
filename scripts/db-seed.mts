// 개발 DB에 가상 회사를 만든다. 사용: npm run db:seed (인원 지정: npm run db:seed -- 1000)
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { createSampleCompany, SAMPLE_PASSWORD } from "@/modules/core-hr";

const employees = Number(process.argv[2] ?? 50);
const { client, db } = createDb(process.env.PGLITE_DATA_DIR ?? "./.data/pglite");
await runMigrations(client);
const company = await createSampleCompany(db, { employees });
await client.close();
console.log(`가상 회사 생성 완료: 고객사 ID ${company.tenantId}, 사원 ${employees}명`);
console.log(`시험 계정 (비밀번호 ${SAMPLE_PASSWORD}):`);
for (const a of company.accounts) console.log(`  ${a.email}  ${a.role}`);
