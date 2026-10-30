import { sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { withContext } from "@/modules/auth";
import { emitDueEvents } from "./change-events";

// 매일 0시(고객사 시간대) 효력 발생 처리(PRD 14.4-11). 고객사마다 그 시간대의 오늘을 기준으로
// 효력일이 된 예정 이벤트를 효력일 순서대로 낸다. 멈췄다가 다시 돌아도 밀린 이벤트를 한 번씩만 낸다.
export async function runDailyEvents(db: Db, opts: { now?: Date; tenantId?: string } = {}) {
  const now = opts.now ?? new Date();
  const tenantIds = opts.tenantId
    ? [opts.tenantId]
    : ((await db.execute(sql`select id from tenants`)).rows as { id: string }[]).map((r) => r.id);
  let emitted = 0;
  for (const tenantId of tenantIds) {
    const result = await withContext(db, tenantId, { kind: "system" }, emitDueEvents, { now });
    emitted += result.emitted;
  }
  return { tenants: tenantIds.length, emitted };
}
