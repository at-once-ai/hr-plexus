import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { tenantId } from "@/db/tenants";
import type { Sealed } from "./crypto";
import type { Settings } from "./fields";

// 고객사 포함 외래키·RLS·불변 이력 정책은 0015 마이그레이션에 함께 정의한다.
export const cardSettings = pgTable("hr_card_settings", {
  tenantId: tenantId().primaryKey(),
  version: integer("version").notNull(),
  enabled: jsonb("enabled").$type<Settings>().notNull(),
});
export const cardBlocks = pgTable(
  "hr_card_blocks",
  {
    tenantId: tenantId(),
    employeeId: uuid("employee_id").notNull(),
    section: text("section").notNull(),
    version: integer("version").notNull(),
    writeTransactionId: text("write_transaction_id"),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.employeeId, t.section] }),
    check("hr_card_block_version", sql`${t.version} > 0`),
  ],
);
export const cardVersions = pgTable(
  "hr_card_versions",
  {
    tenantId: tenantId(),
    employeeId: uuid("employee_id").notNull(),
    section: text("section").notNull(),
    version: integer("version").notNull(),
    sealed: jsonb("sealed").$type<Sealed>().notNull(),
    changedBy: uuid("changed_by"),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    writeTransactionId: text("write_transaction_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.employeeId, t.section, t.version] })],
);
export const cardRequests = pgTable(
  "hr_card_requests",
  {
    id: uuid("id").primaryKey(),
    tenantId: tenantId(),
    employeeId: uuid("employee_id").notNull(),
    section: text("section").notNull(),
    baseVersion: integer("base_version").notNull(),
    sealed: jsonb("sealed").$type<Sealed>().notNull(),
    status: text("status")
      .$type<"pending" | "approved" | "rejected" | "cancelled">()
      .notNull()
      .default("pending"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    reviewedBy: uuid("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    decision: jsonb("decision").$type<Sealed>(),
  },
  (t) => [
    uniqueIndex("hr_card_request_pending")
      .on(t.tenantId, t.employeeId, t.section)
      .where(sql`${t.status} = 'pending'`),
    index("hr_card_request_list").on(t.tenantId, t.status, t.createdAt),
    check("hr_card_request_section", sql`${t.section} in ('family','bank')`),
    check(
      "hr_card_request_status",
      sql`${t.status} in ('pending','approved','rejected','cancelled')`,
    ),
  ],
);
