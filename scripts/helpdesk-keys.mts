// 확인용/운영 앱을 종료한 뒤 명시적으로 지정한 DB에서만 실행. 원문·키 출력 금지.
import { type Env, helpdeskKeyDbEnv } from "@/config/env";
import { openDb } from "@/db/client";
import { withContext } from "@/modules/auth";
import { inquiries, regulations } from "@/modules/helpdesk";
import { policyPackageDrafts } from "@/modules/helpdesk/package-drafts";
import { policyPackageLinks } from "@/modules/helpdesk/package-links";

const [command, tenant, ...extra] = process.argv.slice(2);
if (
  !["rotate", "verify"].includes(command) ||
  !tenant ||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenant) ||
  extra.length
) {
  console.error("사용: npm run helpdesk:keys -- <rotate|verify> <고객사 ID>");
  process.exit(1);
}
let env: Env;
try {
  env = helpdeskKeyDbEnv();
} catch {
  console.error(
    "키 도구 대상 DATABASE_URL 또는 PGLITE_DATA_DIR을 명시하세요. DB에 연결하지 않았습니다.",
  );
  process.exit(1);
}
const handle = openDb(env);
const { db } = handle;
try {
  if (command === "rotate") {
    let count = 0;
    for (;;) {
      const batch = await withContext(db, tenant, { kind: "system" }, (tx) =>
        regulations.rotate(tx),
      );
      count += batch.count;
      if (!batch.count) break;
    }
    console.log(`규정 키 교체 ${count}건 완료. 활성 키 검증을 실행합니다.`);
    for (;;) {
      const batch = await withContext(db, tenant, { kind: "system" }, (tx) => inquiries.rotate(tx));
      if (!batch.count) break;
    }
    for (;;) {
      const batch = await withContext(db, tenant, { kind: "system" }, (tx) =>
        policyPackageDrafts.rotate(tx),
      );
      if (!batch.count) break;
    }
    for (;;) {
      const batch = await withContext(db, tenant, { kind: "system" }, (tx) =>
        policyPackageLinks.rotate(tx),
      );
      if (!batch.count) break;
    }
  }
  const result = await withContext(db, tenant, { kind: "system" }, (tx) =>
    regulations.verifyKeys(tx),
  );
  console.log(`규정 ${result.count}건의 활성 키 복호화 검증 통과(원문 출력 없음).`);
  const inquiryResult = await withContext(db, tenant, { kind: "system" }, (tx) =>
    inquiries.verifyKeys(tx),
  );
  console.log(`미만료 문의 ${inquiryResult.count}건의 활성 키 검증 통과(원문 출력 없음).`);
  const packageResult = await withContext(db, tenant, { kind: "system" }, (tx) =>
    policyPackageDrafts.verifyKeys(tx),
  );
  console.log(
    `연결 전 규정묶음/평가 ${packageResult.count}쌍의 활성 키 검증 통과(원문 출력 없음).`,
  );
  const linksResult = await withContext(db, tenant, { kind: "system" }, (tx) =>
    policyPackageLinks.verifyKeys(tx),
  );
  console.log(`규정 UUID 연결 ${linksResult.count}판의 활성 키 검증 통과(원문 출력 없음).`);
} catch {
  console.error(
    "규정 키 처리 실패. 이전 키를 보존하고 설정·백업을 확인하세요. 교체는 재시작할 수 있습니다.",
  );
  process.exitCode = 1;
} finally {
  await handle.close();
}
