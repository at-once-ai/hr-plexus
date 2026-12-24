import { integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tenantId } from "@/db/tenants";
import type { HelpdeskEnvelope } from "./crypto";

const authored = () => ({
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  writeTransactionId: text("write_transaction_id"),
});
export const policyDocumentOwners = pgTable(
  "helpdesk_policy_document_owners",
  {
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    draftId: uuid("draft_id").notNull(),
    ...authored(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.documentId] })],
);
export const policyLinkSets = pgTable(
  "helpdesk_policy_link_sets",
  {
    tenantId: tenantId(),
    draftId: uuid("draft_id").notNull(),
    revision: integer("revision").notNull(),
    documentCount: integer("document_count").notNull(),
    clauseCount: integer("clause_count").notNull(),
    sealed: jsonb("sealed").$type<HelpdeskEnvelope>().notNull(),
    ...authored(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.draftId, t.revision] })],
);
export const policyLinkDocuments = pgTable(
  "helpdesk_policy_link_documents",
  {
    tenantId: tenantId(),
    draftId: uuid("draft_id").notNull(),
    revision: integer("revision").notNull(),
    documentIndex: integer("document_index").notNull(),
    documentId: uuid("document_id").notNull(),
    versionId: uuid("version_id").notNull(),
    kind: text("kind").$type<"company" | "law_reference">().notNull(),
    clauseCount: integer("clause_count").notNull(),
    ...authored(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.draftId, t.revision, t.documentIndex] })],
);
export const policyClauseRegistry = pgTable(
  "helpdesk_policy_clause_registry",
  {
    tenantId: tenantId(),
    versionId: uuid("version_id").notNull(),
    clauseId: uuid("clause_id").notNull(),
    clauseIndex: integer("clause_index").notNull(),
    ...authored(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.versionId, t.clauseId] })],
);
export const policyLinkRequests = pgTable(
  "helpdesk_policy_link_requests",
  {
    tenantId: tenantId(),
    actorId: uuid("actor_id").notNull(),
    requestId: uuid("request_id").notNull(),
    draftId: uuid("draft_id").notNull(),
    revision: integer("revision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    writeTransactionId: text("write_transaction_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.actorId, t.requestId] })],
);
