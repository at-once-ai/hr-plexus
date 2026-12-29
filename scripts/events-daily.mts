// 매일 0시 효력 발생 처리와 이벤트 전달(PRD 14.4-11). 사용: npm run events:daily
// 운영 스케줄러 설정은 docs/phase1-10-ops-runbook.md를 따른다.

import { sql } from "drizzle-orm";
import { openDb } from "@/db/client";
import { purgeUnconfirmedApplications } from "@/modules/ats";
import { purgeExpiredLocation, registerAttendanceEventSubscriber } from "@/modules/attendance";
import { runDailyEvents } from "@/modules/core-hr";
import { deliverEvents } from "@/modules/events";

registerAttendanceEventSubscriber();
const handle = openDb();
try {
  // 공개 확인 빈도 제한의 만료 기록만 정리한다. 인사/문서 보관 정책의 파기 작업이 아니다.
  await handle.db.execute(
    sql`delete from hr_certificate_rate_limits where expires_at<clock_timestamp()`,
  );
  // 출퇴근 위치 확인 결과(좌표 없음)는 6개월만 보관한다(PRD 5.3 2-1e L7).
  await purgeExpiredLocation(handle.db);
  const emitted = await runDailyEvents(handle.db);
  const delivered = await deliverEvents(handle.db);
  // 제출을 마치지 못한 작성 중 채용 지원서는 하루 뒤 첨부까지 지운다(PRD 5.2 B5). 실패해도 발령 처리는 끝난 뒤다.
  await purgeUnconfirmedApplications(handle.db);
  console.log(
    `효력 발생 처리: 고객사 ${emitted.tenants}곳, 이벤트 ${emitted.emitted}건 / 전달 ${delivered.delivered}건, 실패 ${delivered.failed}건`,
  );
} finally {
  await handle.close();
}
