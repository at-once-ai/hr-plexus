import { integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tenantId } from "@/db/tenants";
import type { HelpdeskEnvelope } from "./crypto";

// 0037의 연결 전 저장소. 기존 규정/게시/직원검색과 연결하지 않는다.
export const policyDrafts = pgTable("helpdesk_policy_drafts", {
  id: uuid("id").primaryKey(),
  tenantId: tenantId(),
  revision: integer("revision").notNull(),
  purpose: text("purpose").$type<"adjustment" | "holdout">().notNull(),
  stage: text("stage").$type<"unlinked">().notNull().default("unlinked"),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
const versionColumns = () => ({
  tenantId: tenantId(),
  draftId: uuid("draft_id").notNull(),
  revision: integer("revision").notNull(),
  sealed: jsonb("sealed").$type<HelpdeskEnvelope>().notNull(),
  writeTransactionId: text("write_transaction_id"),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const policyBundleVersions = pgTable(
  "helpdesk_policy_bundle_versions",
  versionColumns(),
  (t) => [primaryKey({ columns: [t.tenantId, t.draftId, t.revision] })],
);
export const policyEvaluationVersions = pgTable(
  "helpdesk_policy_evaluation_versions",
  versionColumns(),
  (t) => [primaryKey({ columns: [t.tenantId, t.draftId, t.revision] })],
);
export const policyDraftRequests = pgTable(
  "helpdesk_policy_draft_requests",
  {
    tenantId: tenantId(),
    actorId: uuid("actor_id").notNull(),
    requestId: uuid("request_id").notNull(),
    draftId: uuid("draft_id").notNull(),
    revision: integer("revision").notNull(),
    fingerprint: text("fingerprint").notNull(),
    writeTransactionId: text("write_transaction_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.actorId, t.requestId] })],
);
