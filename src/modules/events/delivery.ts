import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { recordAudit, requirePermission, withContext } from "@/modules/auth";
import { deliveries, events } from "./schema";
import { subscribedToday } from "./store";
import { type EventMessage, subscriber, subscriberNames } from "./subscribers";

// 전달(PRD 14.4-11): 받는 모듈마다 정확히 한 번, 같은 대상의 이벤트는 발생 순서대로.
// 실패하면 1분·5분·30분·2시간·12시간 뒤 다시 시도하고, 총 6번 실패하면 전달 실패로 둔다.
export const RETRY_MINUTES = [1, 5, 30, 120, 720];
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;

const SYSTEM = { kind: "system" } as const;

type Pending = { delivery_id: string; subscriber: string };

// 지금 전달할 수 있는 건. 같은 모듈에서 같은 대상의 앞선 이벤트가 끝나지 않았으면 보류한다.
async function deliverable(tx: Tx, now: Date, names: string[]) {
  const nameList = sql.join(
    names.map((n) => sql`${n}`),
    sql`, `,
  );
  const result = await tx.execute(sql`
    select d.id as delivery_id, d.subscriber
    from deliveries d join events e on e.id = d.event_id
    where d.status = 'pending'
      and d.subscriber in (${nameList})
      and (d.attempts = 0 or d.next_attempt_at <= ${now.toISOString()}::timestamptz)
      and not exists (
        select 1 from deliveries d2 join events e2 on e2.id = d2.event_id
        where d2.subscriber = d.subscriber and e2.subject_id = e.subject_id
          and e2.emit_seq < e.emit_seq and d2.status not in ('done', 'stopped')
      )
    order by e.emit_seq
    limit 500
  `);
  return result.rows as Pending[];
}

// 전달하려는 시점에 구독이 끝난 업무 모듈 앞의 미전달 건은 "구독 종료로 중단"으로 둔다(PRD 14.4-14).
// 다시 켜도 보내지 않는다.
export const STOPPED_REASON = "구독 종료로 중단";

async function stopUnsubscribed(tx: Tx, names: string[]) {
  const on = new Set((await subscribedToday(tx)).map((s) => s.name));
  const off = names.filter((n) => !on.has(n));
  if (off.length === 0) return;
  await tx
    .update(deliveries)
    .set({ status: "stopped", lastError: STOPPED_REASON })
    .where(
      and(inArray(deliveries.subscriber, off), inArray(deliveries.status, ["pending", "failed"])),
    );
}

async function deliverOne(db: Db, tenantId: string, item: Pending, now: Date) {
  const handle = subscriber(item.subscriber);
  if (!handle) return "skipped" as const;
  try {
    const done = await withContext(
      db,
      tenantId,
      SYSTEM,
      async (tx) => {
        // 먼저 완료로 표시하고 같은 트랜잭션에서 처리한다. 처리가 실패하면 표시도 되돌아간다.
        const claimed = await tx
          .update(deliveries)
          .set({ status: "done", doneAt: now, attempts: sql`${deliveries.attempts} + 1` })
          .where(and(eq(deliveries.id, item.delivery_id), eq(deliveries.status, "pending")))
          .returning({ eventId: deliveries.eventId });
        if (claimed.length === 0) return false;
        const [event] = await tx.select().from(events).where(eq(events.id, claimed[0].eventId));
        const message: EventMessage = {
          id: event.id,
          kind: event.kind,
          phase: event.phase,
          subjectType: event.subjectType,
          subjectId: event.subjectId,
          changeId: event.changeId,
          effectiveDate: event.effectiveDate,
          payload: event.payload as Record<string, unknown>,
        };
        await handle(tx, message);
        return true;
      },
      { now },
    );
    return done ? ("done" as const) : ("skipped" as const);
  } catch (error) {
    await withContext(db, tenantId, SYSTEM, async (tx) => {
      const [row] = await tx
        .select({ attempts: deliveries.attempts })
        .from(deliveries)
        .where(eq(deliveries.id, item.delivery_id));
      const attempts = row.attempts + 1;
      const failed = attempts >= MAX_ATTEMPTS;
      await tx
        .update(deliveries)
        .set({
          attempts,
          status: failed ? "failed" : "pending",
          lastError: String((error as Error)?.message ?? error).slice(0, 1000),
          nextAttemptAt: failed
            ? now
            : new Date(now.getTime() + RETRY_MINUTES[attempts - 1] * 60_000),
        })
        .where(eq(deliveries.id, item.delivery_id));
    });
    return "failed" as const;
  }
}

// 발생한 이벤트를 받는 모듈에 전달한다. 매일 처리와 확정 직후에 실행한다.
export async function deliverEvents(db: Db, opts: { now?: Date; tenantId?: string } = {}) {
  const now = opts.now ?? new Date();
  const names = subscriberNames();
  const summary = { delivered: 0, failed: 0 };
  if (names.length === 0) return summary;
  const tenantIds = opts.tenantId
    ? [opts.tenantId]
    : ((await db.execute(sql`select id from tenants`)).rows as { id: string }[]).map((r) => r.id);
  for (const tenantId of tenantIds) {
    await withContext(db, tenantId, SYSTEM, (tx) => stopUnsubscribed(tx, names), { now });
    // 앞선 이벤트가 끝나야 다음 이벤트가 풀리므로, 더 전달할 것이 없을 때까지 반복한다
    for (;;) {
      const batch = await withContext(db, tenantId, SYSTEM, (tx) => deliverable(tx, now, names), {
        now,
      });
      let progressed = false;
      for (const item of batch) {
        const result = await deliverOne(db, tenantId, item, now);
        if (result === "done") {
          summary.delivered += 1;
          progressed = true;
        } else if (result === "failed") {
          summary.failed += 1;
        }
      }
      if (!progressed) break;
    }
  }
  return summary;
}

// 시스템 관리자용 전달 상태 목록. 이벤트 대상과 내용은 보이지 않는다(PRD 14.4-11).
export async function listDeliveries(tx: Tx, filter: { status?: string } = {}) {
  await requirePermission(tx, "admin", { action: "event.delivery_list" });
  const result = await tx.execute(sql`select * from app_delivery_list()`);
  const rows = result.rows as {
    delivery_id: string;
    subscriber: string;
    status: string;
    attempts: number;
    next_attempt_at: string;
    last_error: string | null;
    event_kind: string;
    event_phase: string;
    effective_date: string;
    emitted_at: string;
  }[];
  return rows
    .filter((r) => !filter.status || r.status === filter.status)
    .map((r) => ({
      deliveryId: r.delivery_id,
      subscriber: r.subscriber,
      status: r.status,
      attempts: r.attempts,
      lastError: r.last_error,
      eventKind: r.event_kind,
      eventPhase: r.event_phase,
      effectiveDate: r.effective_date,
      emittedAt: r.emitted_at,
    }));
}

// 전달 실패(또는 재시도 대기) 건을 다시 보낸다. 구독 종료로 중단된 건은 보내지 않는다.
export async function redeliver(tx: Tx, deliveryId: string) {
  await requirePermission(tx, "admin", { action: "event.redeliver" });
  const updated = await tx
    .update(deliveries)
    .set({ status: "pending", attempts: 0, lastError: null })
    .where(and(eq(deliveries.id, deliveryId), inArray(deliveries.status, ["pending", "failed"])))
    .returning({ id: deliveries.id });
  if (!updated.length) return false;
  await recordAudit(tx, {
    action: "event.redeliver",
    targetType: "delivery",
    targetId: deliveryId,
  });
  return true;
}
