import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { tenantId } from "../../db/tenants";

// 구독·AI 크레딧 기록(PRD 14.4-14).

// 구독 단위인 업무 모듈 9개(PRD 5장). Core HR·이벤트·인증·데이터 이관은 항상 포함이라 넣지 않는다.
export const moduleKind = pgEnum("module_kind", [
  "hris",
  "ats",
  "attendance",
  "payroll",
  "hr_ops",
  "performance",
  "lms",
  "econtract",
  "groupware",
]);

// 구독 기간. 시작일부터 종료일(포함)까지 켜져 있다. 종료일이 비면 해지할 때까지.
// 운영사만 만들고 바꾼다(운영사 명령은 시스템 문맥). 고객사 시스템 관리자는 읽기만 한다.
export const moduleSubscriptions = pgTable(
  "module_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    module: moduleKind("module").notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }),
    // 근거(계약 번호 등)
    basis: text("basis").notNull(),
    // 운영사 변경 요청의 예상 상태 확인
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("module_subscriptions_tenant").on(t.tenantId, t.module, t.startDate),
    check(
      "module_subscriptions_period",
      sql`${t.endDate} is null or ${t.endDate} >= ${t.startDate}`,
    ),
  ],
);

// 사용(use)과 운영사 바로잡기(correction)
export const creditEntryKind = pgEnum("credit_entry_kind", ["use", "correction"]);

// AI 크레딧 사용 기록. 추가만 할 수 있다(고치기·지우기 권한 없음).
// 질문·답변·문서 내용은 저장하지 않는다.
export const creditUsages = pgTable(
  "credit_usages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    kind: creditEntryKind("kind").notNull(),
    module: moduleKind("module").notNull(),
    // 기능 이름(예: 챗봇 답변, 이력서 요약)
    feature: text("feature").notNull(),
    // 사용은 양수, 바로잡기는 음수
    credits: integer("credits").notNull(),
    // 사용한 사람. 바로잡기(운영사)는 비어 있다
    userId: uuid("user_id"),
    // 합계에 넣는 달(그달 1일, 고객사 시간대). 바로잡기는 원래 기록의 달
    billingMonth: date("billing_month", { mode: "string" }).notNull(),
    // 바로잡기: 원래 기록과 사유
    correctsId: uuid("corrects_id"),
    reason: text("reason"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("credit_usages_month").on(t.tenantId, t.billingMonth),
    index("credit_usages_corrects").on(t.correctsId),
    check(
      "credit_usages_shape",
      sql`(${t.kind} = 'use' and ${t.credits} > 0 and ${t.userId} is not null and ${t.correctsId} is null)
        or (${t.kind} = 'correction' and ${t.credits} < 0 and ${t.correctsId} is not null and ${t.reason} is not null)`,
    ),
  ],
);
