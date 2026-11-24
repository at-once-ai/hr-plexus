// 서버를 종료한 뒤 별도 운영 터미널에서 실행. 키·복호화 값은 출력하지 않는다.
import { sql } from "drizzle-orm";
import { loadEnv, recordKeys } from "@/config/env";
import { createDb } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { withContext } from "@/modules/auth";
import { type Address, recordCards, type Sealed, UUID, unseal } from "@/modules/hris";
import { certificateService } from "@/modules/hris/certificates";

const [command, tenant, ...extra] = process.argv.slice(2);
if (!["rotate", "verify"].includes(command) || !tenant || !UUID.test(tenant) || extra.length) {
  console.error("사용: npm run record:keys -- <rotate|verify> <고객사 ID>");
  process.exit(1);
}
const { client, db } = createDb(loadEnv().pgliteDataDir);
try {
  const keys = recordKeys();
  if (command === "rotate") {
    let total = 0;
    while (true) {
      const result = await withContext(db, tenant, { kind: "system" }, (tx) =>
        recordCards.rotate(tx, 100),
      );
      const certs = await withContext(db, tenant, { kind: "system" }, (tx) =>
        certificateService.rotate(tx, 100),
      );
      total += result.versions + result.requests + certs.issuers + certs.documents;
      console.log(`고객사 ${tenant}: 처리 누계 ${total}건`);
      if (!result.versions && !result.requests && !certs.issuers && !certs.documents) break;
    }
  }
  await withContext(db, tenant, { kind: "system" }, async (tx) => {
    await lockTimeline(tx);
    let count = 0;
    const versions = await tx.execute(
      sql`select employee_id, section, version, sealed from hr_card_versions order by employee_id, section, version`,
    );
    for (const raw of versions.rows) {
      const row = raw as { employee_id: string; section: string; version: number; sealed: Sealed };
      const at: Address = {
        tenant,
        employee: row.employee_id,
        section: row.section,
        version: String(row.version),
        purpose: "version",
      };
      unseal(row.sealed, at, keys);
      if (row.sealed.keyVersion !== keys.active) throw new Error();
      count++;
    }
    const requests = await tx.execute(
      sql`select id, employee_id, section, sealed, decision from hr_card_requests order by id`,
    );
    for (const raw of requests.rows) {
      const row = raw as {
        id: string;
        employee_id: string;
        section: string;
        sealed: Sealed;
        decision: Sealed | null;
      };
      const at: Address = {
        tenant,
        employee: row.employee_id,
        section: row.section,
        version: row.id,
        purpose: "request",
      };
      unseal(row.sealed, at, keys);
      if (row.sealed.keyVersion !== keys.active) throw new Error();
      count++;
      if (row.decision) {
        unseal(row.decision, { ...at, purpose: "decision" }, keys);
        if (row.decision.keyVersion !== keys.active) throw new Error();
        count++;
      }
    }
    count += await certificateService.verifyKeys(tx);
    console.log(
      `고객사 ${tenant}: 카드·증명서·직인 전체 암호문 ${count}건 활성 키 복호화 검증 통과`,
    );
  });
} catch {
  console.error(
    "키 교체·검증 실패. 옛 키를 보존하고 설정·백업을 확인하세요. 이미 완료된 배치는 재실행 시 건너뜁니다.",
  );
  process.exitCode = 1;
} finally {
  await client.close();
}
