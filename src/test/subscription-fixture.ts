import type { Db } from "@/db/client";
import { withContext } from "@/modules/auth";
import { deliverEvents } from "@/modules/events";
import { startSubscription } from "@/modules/subscription";

// 이벤트 테스트용: 시험 회사가 시험 받는 모듈의 업무 모듈을 오래전부터 구독한 상태로 만든다.
// 시험 받는 모듈: "온보딩 시험" → hris, "급여 시험" → payroll
export const TEST_SINCE = "2000-01-01";

export async function subscribeForTest(db: Db, tenantId: string, modules = ["hris", "payroll"]) {
  await withContext(
    db,
    tenantId,
    { kind: "system" },
    async (tx) => {
      for (const module of modules) {
        await startSubscription(tx, { module, startDate: TEST_SINCE, basis: "테스트" });
      }
    },
    { today: TEST_SINCE },
  );
  // 구독 시작 이벤트를 미리 보내 둔다(테스트가 받은 이벤트를 셀 때 섞이지 않게)
  await deliverEvents(db, { tenantId });
}
