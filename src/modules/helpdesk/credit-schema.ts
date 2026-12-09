import {
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { tenantId } from "@/db/tenants";

// 후속 화면은 숫자/상태만 사용한다. 질문/답변/규정은 과금 표에 넣지 않는다.
export const helpdeskCreditMonths = pgTable(
  "helpdesk_credit_months",
  {
    tenantId: tenantId(),
    month: date("month").notNull(),
    limit: integer("monthly_limit").notNull().default(1000),
    revision: integer("revision").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.month] })],
);

export const helpdeskCreditGrants = pgTable(
  "helpdesk_credit_grants",
  {
    id: uuid("id").primaryKey(),
    tenantId: tenantId(),
    month: date("month").notNull(),
    amount: integer("amount").notNull(),
    mode: text("mode").$type<"prepaid" | "postpaid">().notNull(),
    basis: text("basis").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("helpdesk_credit_grants_month").on(t.tenantId, t.month)],
);

export const helpdeskCreditRequests = pgTable(
  "helpdesk_credit_requests",
  {
    id: uuid("id").primaryKey(),
    tenantId: tenantId(),
    userId: uuid("user_id").notNull(),
    month: date("month").notNull(),
    fingerprint: text("fingerprint").notNull(),
    state: text("state")
      .$type<"reserved" | "calling" | "unknown" | "used" | "released">()
      .notNull()
      .default("reserved"),
    usageId: uuid("usage_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("helpdesk_credit_requests_tenant_id").on(t.tenantId, t.id),
    uniqueIndex("helpdesk_credit_requests_usage").on(t.usageId),
    index("helpdesk_credit_requests_month").on(t.tenantId, t.month, t.state),
    index("helpdesk_credit_requests_actor").on(t.tenantId, t.userId, t.createdAt),
    index("helpdesk_credit_requests_created").on(t.createdAt),
  ],
);

export const helpdeskCreditAlerts = pgTable(
  "helpdesk_credit_alerts",
  {
    tenantId: tenantId(),
    month: date("month").notNull(),
    stage: integer("stage").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.month, t.stage] })],
);

// 공유 시험 요청 예산. 실제 공급자 원화/달러 예산·유료 호출 승인을 대신하지 않는다.
export const helpdeskCreditBudget = pgTable("helpdesk_credit_budget", {
  id: integer("id").primaryKey(),
  dailyLimit: integer("daily_limit").notNull().default(0),
  revision: integer("revision").notNull().default(0),
});
