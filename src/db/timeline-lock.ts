import { sql } from "drizzle-orm";
import type { Tx } from "./client";

// 조회 기반 시점 검증과 효력 이벤트 발생을 고객사별로 직렬화한다.
// 정정 대상·예정 이벤트를 읽기 전에 획득하고 트랜잭션 종료까지 유지한다.
export async function lockTimeline(tx: Tx) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(app_tenant_id()::text || ':core-hr', 0))`,
  );
}
