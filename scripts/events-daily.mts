// 매일 0시 효력 발생 처리와 이벤트 전달(PRD 14.4-11). 사용: npm run events:daily
// 운영 스케줄러는 클라우드 선정 때 붙인다(PRD 13장 미결 5).

import { sql } from "drizzle-orm";
import { loadEnv } from "@/config/env";
import { createDb } from "@/db/client";
import { runDailyEvents } from "@/modules/core-hr";
import { deliverEvents } from "@/modules/events";

const { client, db } = createDb(loadEnv().pgliteDataDir);
// 공개 확인 빈도 제한의 만료 기록만 정리한다. 인사/문서 보관 정책의 파기 작업이 아니다.
await db.execute(sql`delete from hr_certificate_rate_limits where expires_at<clock_timestamp()`);
const emitted = await runDailyEvents(db);
const delivered = await deliverEvents(db);
await client.close();
console.log(
  `효력 발생 처리: 고객사 ${emitted.tenants}곳, 이벤트 ${emitted.emitted}건 / 전달 ${delivered.delivered}건, 실패 ${delivered.failed}건`,
);
