import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";

// 구독/권한 잠금 → 고객사 크레딧 잠금 → 원사용 정정 잠금 순서를 고정한다.
export async function lockCredits(tx: Tx) {
  await lockTimeline(tx);
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(app_tenant_id()::text || ':credits', 0))`,
  );
}
