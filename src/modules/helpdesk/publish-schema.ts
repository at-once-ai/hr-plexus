import { integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tenantId } from "@/db/tenants";

const authored = () => ({
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  writeTransactionId: text("write_transaction_id"),
});
const state = () => ({
  tenantId: tenantId(),
  draftId: uuid("draft_id").notNull(),
  revision: integer("revision").notNull(),
  stateSeq: integer("state_seq").notNull(),
  checker: text("checker").notNull(),
});
// 0040의 추가 전용 표. 복합참조·RLS·상태 일치는 DB에서도 검사한다.
export const policyChecks = pgTable(
  "helpdesk_policy_checks",
  {
    ...state(),
    caseCount: integer("case_count").notNull(),
    ...authored(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.draftId, t.revision, t.stateSeq, t.checker] })],
);
export const policyCaseReviews = pgTable(
  "helpdesk_policy_case_reviews",
  { ...state(), caseIndex: integer("case_index").notNull(), ...authored() },
  (t) => [
    primaryKey({
      columns: [t.tenantId, t.draftId, t.revision, t.stateSeq, t.checker, t.caseIndex, t.createdBy],
    }),
  ],
);
export const policyEvents = pgTable(
  "helpdesk_policy_events",
  {
    tenantId: tenantId(),
    draftId: uuid("draft_id").notNull(),
    seq: integer("seq").notNull(),
    kind: text("kind").$type<"publish" | "stop_document" | "stop_all">().notNull(),
    revision: integer("revision").notNull(),
    documentId: uuid("document_id"),
    requestId: uuid("request_id").notNull(),
    ...authored(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.draftId, t.seq] })],
);
