import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { tenantId } from "@/db/tenants";
import type { HelpdeskEnvelope } from "./crypto";

// 본문/조항 이름/원문은 sealed 안에만 둔다. 복합참조·RLS·불변/기간 보호는0031에서 정의한다.
export const helpdeskDocuments = pgTable(
  "helpdesk_documents",
  {
    id: uuid("id").primaryKey(),
    tenantId: tenantId(),
    revision: integer("revision").notNull().default(0),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    writeTransactionId: text("write_transaction_id"),
  },
  (t) => [
    uniqueIndex("helpdesk_documents_tenant_id").on(t.tenantId, t.id),
    check("helpdesk_documents_revision", sql`${t.revision} >= 0`),
  ],
);

export const helpdeskVersions = pgTable(
  "helpdesk_versions",
  {
    id: uuid("id").primaryKey(),
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    number: integer("number").notNull(),
    status: text("status").$type<"draft" | "published" | "stopped">().notNull().default("draft"),
    effectiveFrom: date("effective_from").notNull(),
    effectiveTo: date("effective_to"),
    clauseCount: integer("clause_count").notNull(),
    sealed: jsonb("sealed").$type<HelpdeskEnvelope>().notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    publishedBy: uuid("published_by"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    stoppedBy: uuid("stopped_by"),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    writeTransactionId: text("write_transaction_id"),
  },
  (t) => [
    uniqueIndex("helpdesk_versions_tenant_id").on(t.tenantId, t.id),
    uniqueIndex("helpdesk_versions_number").on(t.tenantId, t.documentId, t.number),
    index("helpdesk_versions_visible").on(t.tenantId, t.status, t.effectiveFrom, t.id),
    check("helpdesk_versions_number_positive", sql`${t.number} > 0`),
    check("helpdesk_versions_status", sql`${t.status} in ('draft','published','stopped')`),
    check(
      "helpdesk_versions_dates",
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check("helpdesk_versions_clause_count", sql`${t.clauseCount} between 1 and 100`),
  ],
);
