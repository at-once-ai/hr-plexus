import { and, asc, eq, inArray, lte, type SQL, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { deliveries, events } from "./schema";
import { subscriberNames } from "./subscribers";

// 이벤트 기록과 발생(PRD 14.4-11).
// - 확정·취소·정정 이벤트는 기록과 함께 바로 발생한다.
// - 효력 발생 이벤트는 "예정"으로 기록해 두고 효력일이 되면 발생시킨다.
// - 발생할 때 등록된 받는 모듈마다 전달 기록을 하나씩 만든다.

export type EventKind = (typeof events.$inferSelect)["kind"];
export type EventPhase = (typeof events.$inferSelect)["phase"];
export type EventRecord = typeof events.$inferSelect;

export type NewEvent = {
  kind: EventKind;
  phase: EventPhase;
  subjectType: "employee" | "org" | "tenant";
  subjectId: string;
  changeId?: string | null;
  effectiveDate: string;
  payload: Record<string, unknown>;
};

// 자동 종료 이벤트처럼 발생 시점에 조건을 다시 확인해야 하는 경우. false면 무효 처리한다.
export type EmitCheck = (tx: Tx, event: EventRecord) => Promise<boolean>;

export async function recordEvents(tx: Tx, list: NewEvent[]) {
  if (list.length === 0) return [];
  const rows: EventRecord[] = [];
  // 기록 순서(seq)가 목록 순서와 같도록 하나씩 넣는다
  for (const e of list) {
    const [row] = await tx
      .insert(events)
      .values({ ...e, changeId: e.changeId ?? null, status: "scheduled" })
      .returning();
    rows.push(row);
  }
  await emit(
    tx,
    rows.filter((r) => r.phase !== "effective").map((r) => r.id),
  );
  return rows;
}

// 예정 이벤트를 효력일·기록 순서대로 발생시키고 전달 기록을 만든다.
async function emit(tx: Tx, ids: string[]) {
  if (ids.length === 0) return;
  const idList = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const emitted = await tx.execute(sql`
    with ordered as (
      select id from events
      where id in (${idList}) and status = 'scheduled'
      order by effective_date, seq
    ),
    numbered as (select id, nextval('event_emit_seq') as n from ordered)
    update events e set status = 'emitted', emit_seq = numbered.n, emitted_at = now()
    from numbered where e.id = numbered.id
    returning e.id
  `);
  const names = subscriberNames();
  const emittedIds = (emitted.rows as { id: string }[]).map((r) => r.id);
  if (names.length === 0 || emittedIds.length === 0) return;
  const values = emittedIds.flatMap((eventId) =>
    names.map((subscriber) => ({ eventId, subscriber, nextAttemptAt: new Date(0) })),
  );
  for (let i = 0; i < values.length; i += 1000) {
    await tx
      .insert(deliveries)
      .values(values.slice(i, i + 1000))
      .onConflictDoNothing();
  }
}

// 효력일이 오늘까지인 예정 이벤트를 발생시킨다. 같은 날 여러 번 돌려도 한 번만 발생한다.
export async function emitDue(
  tx: Tx,
  opts: { today: string; changeId?: string; check?: EmitCheck },
) {
  const conditions: SQL[] = [eq(events.status, "scheduled"), lte(events.effectiveDate, opts.today)];
  if (opts.changeId) conditions.push(eq(events.changeId, opts.changeId));
  const due = await tx
    .select()
    .from(events)
    .where(and(...conditions))
    .orderBy(asc(events.effectiveDate), asc(events.seq));
  const ready: string[] = [];
  const dropped: string[] = [];
  for (const event of due) {
    if (opts.check && !(await opts.check(tx, event))) dropped.push(event.id);
    else ready.push(event.id);
  }
  if (dropped.length > 0) {
    await tx.update(events).set({ status: "void" }).where(inArray(events.id, dropped));
  }
  await emit(tx, ready);
  return { emitted: ready.length, dropped: dropped.length };
}

// 건 취소: 아직 발생하지 않은 효력 발생 이벤트를 무효로 한다.
export async function voidScheduled(tx: Tx, changeId: string) {
  await tx
    .update(events)
    .set({ status: "void" })
    .where(and(eq(events.changeId, changeId), eq(events.status, "scheduled")));
}

// 예정 이벤트의 효력일을 바꾼다(정정). newDate가 null이면 무효로 한다.
export type RescheduleFilter = {
  changeId?: string;
  subjectId?: string;
  phase?: EventPhase;
  effectiveDate?: string;
  // payload의 값으로 찾기. 예: ["leaveFactId", 이력 ID]
  payload?: [string, string];
};

export async function reschedule(tx: Tx, filter: RescheduleFilter, newDate: string | null) {
  const conditions: SQL[] = [eq(events.status, "scheduled")];
  if (filter.changeId) conditions.push(eq(events.changeId, filter.changeId));
  if (filter.subjectId) conditions.push(eq(events.subjectId, filter.subjectId));
  if (filter.phase) conditions.push(eq(events.phase, filter.phase));
  if (filter.effectiveDate) conditions.push(eq(events.effectiveDate, filter.effectiveDate));
  if (filter.payload) {
    conditions.push(sql`${events.payload}->>${filter.payload[0]} = ${filter.payload[1]}`);
  }
  const condition = and(...conditions);
  if (newDate === null) {
    await tx.update(events).set({ status: "void" }).where(condition);
  } else {
    await tx.update(events).set({ effectiveDate: newDate }).where(condition);
  }
}

export async function listEvents(
  tx: Tx,
  filter: { subjectId?: string; changeId?: string; phase?: EventPhase; status?: string } = {},
) {
  const conditions: SQL[] = [];
  if (filter.subjectId) conditions.push(eq(events.subjectId, filter.subjectId));
  if (filter.changeId) conditions.push(eq(events.changeId, filter.changeId));
  if (filter.phase) conditions.push(eq(events.phase, filter.phase));
  if (filter.status) conditions.push(sql`${events.status} = ${filter.status}`);
  return tx
    .select()
    .from(events)
    .where(conditions.length ? and(...conditions) : sql`true`)
    .orderBy(sql`${events.emitSeq} nulls last`, asc(events.seq));
}
