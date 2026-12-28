import { sql } from "drizzle-orm";
import {
  bigint,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { tenantId } from "../../db/tenants";

// 이벤트 연동(PRD 14.4-11). 기록 순서와 발생(전달) 순서를 정하는 번호
export const eventSeq = pgSequence("event_seq");
export const eventEmitSeq = pgSequence("event_emit_seq");

// 입사·발령·휴직·복직·퇴사(사원), 조직 변경(조직), 데이터 이관 완료(고객사, PRD 14.4-12),
// 구독 시작(고객사, 그 모듈에만, PRD 14.4-14)
export const eventKind = pgEnum("event_kind", [
  "hire",
  "personnel",
  "leave",
  "return",
  "terminate",
  "org",
  "migration",
  "subscription",
  "consent_withdrawn",
]);
// 확정·효력 발생·취소·정정
export const eventPhase = pgEnum("event_phase", [
  "confirmed",
  "effective",
  "cancelled",
  "corrected",
]);
// 예정(효력일 전) → 발생, 또는 취소로 무효
export const eventStatus = pgEnum("event_status", ["scheduled", "emitted", "void"]);

export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    seq: bigint("seq", { mode: "number" }).notNull().default(sql`nextval('event_seq')`),
    kind: eventKind("kind").notNull(),
    phase: eventPhase("phase").notNull(),
    status: eventStatus("status").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    // 이벤트를 만든 건(정정 이벤트는 정정한 이력의 건)
    changeId: uuid("change_id"),
    effectiveDate: date("effective_date", { mode: "string" }).notNull(),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    // 이 업무 모듈에만 보낸다(구독 시작 이벤트). 비면 구독 중인 모든 모듈
    onlyModule: text("only_module"),
    // 발생 순서. 같은 대상의 이벤트는 이 순서대로 전달한다
    emitSeq: bigint("emit_seq", { mode: "number" }),
    emittedAt: timestamp("emitted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("events_due").on(t.tenantId, t.status, t.effectiveDate),
    index("events_change").on(t.changeId),
    index("events_subject").on(t.subjectId),
  ],
);

// 받는 모듈별 전달 기록. 이벤트·모듈 쌍마다 하나라서 같은 이벤트를 두 번 처리하지 않는다.
// stopped: 전달하려는 시점에 구독이 끝나 "구독 종료로 중단"(PRD 14.4-14). 다시 켜도 보내지 않는다.
export const deliveryStatus = pgEnum("delivery_status", ["pending", "done", "failed", "stopped"]);

export const deliveries = pgTable(
  "deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id),
    subscriber: text("subscriber").notNull(),
    status: deliveryStatus("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull(),
    lastError: text("last_error"),
    doneAt: timestamp("done_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("deliveries_once").on(t.eventId, t.subscriber),
    index("deliveries_pending").on(t.tenantId, t.status, t.nextAttemptAt),
  ],
);
