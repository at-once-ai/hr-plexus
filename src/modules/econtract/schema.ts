import { integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tenantId } from "@/db/tenants";
import type { Envelope } from "./crypto";

// 고객사 포함 외래키·불변 이력·RLS는0036에서 정의한다.
export const contractDrafts = pgTable("econtract_drafts", {
  id: uuid("id").primaryKey(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  employeeUserId: uuid("employee_user_id").notNull(),
  companySignerId: uuid("company_signer_id").notNull(),
  template: text("template").notNull(),
  status: text("status").$type<"draft" | "cancelled">().notNull().default("draft"),
  revision: integer("revision").notNull(),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const contractRevisions = pgTable(
  "econtract_revisions",
  {
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    revision: integer("revision").notNull(),
    sealed: jsonb("sealed").$type<Envelope>().notNull(),
    writeTransactionId: text("write_transaction_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.documentId, t.revision] })],
);
