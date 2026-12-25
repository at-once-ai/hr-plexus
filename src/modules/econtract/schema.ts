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

// 고객사 포함 외래키·불변 이력·RLS는0036·0041·0042에서 정의한다.
export const contractDrafts = pgTable("econtract_drafts", {
  id: uuid("id").primaryKey(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  employeeUserId: uuid("employee_user_id").notNull(),
  companySignerId: uuid("company_signer_id").notNull(),
  // 사원과 연결되지 않은 서명자일 때만 있다.
  companySignerName: text("company_signer_name"),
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
export const contractTemplates = pgTable("econtract_templates", {
  id: uuid("id").primaryKey(),
  tenantId: tenantId(),
  kind: text("kind").notNull(),
  status: text("status").$type<"active" | "stopped">().notNull().default("active"),
  revision: integer("revision").notNull(),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const contractTemplateVersions = pgTable(
  "econtract_template_versions",
  {
    tenantId: tenantId(),
    templateId: uuid("template_id").notNull(),
    revision: integer("revision").notNull(),
    name: text("name").notNull(),
    sealed: jsonb("sealed").$type<Envelope>().notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    writeTransactionId: text("write_transaction_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.templateId, t.revision] })],
);
