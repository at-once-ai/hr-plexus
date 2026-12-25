import {
  date,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { tenantId } from "@/db/tenants";
import type { ContractStatus } from "./client";
import type { Envelope } from "./crypto";

// 고객사 포함 외래키·불변 이력·RLS는0036·0041에서 정의한다.
export const contractDrafts = pgTable("econtract_drafts", {
  id: uuid("id").primaryKey(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  employeeUserId: uuid("employee_user_id").notNull(),
  companySignerId: uuid("company_signer_id").notNull(),
  template: text("template").notNull(),
  status: text("status").$type<ContractStatus>().notNull().default("draft"),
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
// 판마다 요청은 한 번이며 고치거나 지울 수 없다.
export const contractRequests = pgTable(
  "econtract_requests",
  {
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    revision: integer("revision").notNull(),
    dueOn: date("due_on").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    writeTransactionId: text("write_transaction_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.documentId, t.revision] })],
);
