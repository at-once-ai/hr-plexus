// 개발 DB에 가상 회사를 만든다. 사용: npm run db:seed (인원 지정: npm run db:seed -- 1000)
// 데이터 이관 시연용 빈 회사: npm run db:seed -- empty
import { isProduction } from "@/config/env";
import { openDb } from "@/db/client";
import { runAppMigrations } from "@/db/migrate";
import { todayOf, withContext } from "@/modules/auth";
import { createEmptyCompany, createSampleCompany, SAMPLE_PASSWORD } from "@/modules/core-hr";
import { MODULES, startSubscription } from "@/modules/subscription";

// 샘플 데이터는 운영에서 만들지 않는다(PRD 14.4-13)
if (isProduction()) {
  console.error("운영 모드에서는 샘플 회사를 만들 수 없습니다.");
  process.exit(1);
}
const arg = process.argv[2];
const handle = openDb();
const { db } = handle;
let company: { tenantId: string; accounts: { email: string; role: string }[] };
try {
  await runAppMigrations(handle);
  if (arg === "empty") {
    company = await createEmptyCompany(db);
    console.log(`데이터 이관용 빈 회사 생성 완료: 고객사 ID ${company.tenantId}`);
  } else {
    const employees = Number(arg ?? 50);
    company = await createSampleCompany(db, { employees });
    // 개발용 샘플 회사는 9개 모듈을 모두 켠다(PRD 14.4-14). 이관용 빈 회사는 켜지 않는다.
    await withContext(db, company.tenantId, { kind: "system" }, async (tx) => {
      const today = await todayOf(tx);
      for (const m of MODULES) {
        await startSubscription(tx, {
          module: m.code,
          startDate: today,
          basis: "개발용 샘플 회사",
        });
      }
    });
    console.log(
      `가상 회사 생성 완료: 고객사 ID ${company.tenantId}, 사원 ${employees}명, 모듈 9개 구독`,
    );
  }
} finally {
  await handle.close();
}
console.log(`시험 계정 (비밀번호 ${SAMPLE_PASSWORD}):`);
for (const a of company.accounts) console.log(`  ${a.email}  ${a.role}`);
