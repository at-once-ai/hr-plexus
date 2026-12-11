import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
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
import { users } from "@/modules/auth/schema";
import type { HelpdeskEnvelope } from "./crypto";

export const helpdeskInquiries = pgTable(
  "helpdesk_inquiries",
  {
    id: uuid("id").primaryKey(),
    tenantId: tenantId(),
    createdBy: uuid("created_by").notNull(),
    status: text("status").$type<"open" | "resolved" | "expired">().notNull().default("open"),
    revision: integer("revision").notNull().default(1),
    sealed: jsonb("sealed").$type<HelpdeskEnvelope>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    respondedBy: uuid("responded_by"),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("helpdesk_inquiries_tenant_id").on(t.tenantId, t.id),
    index("helpdesk_inquiries_inbox").on(t.tenantId, t.createdAt, t.id),
    foreignKey({
      name: "helpdesk_inquiries_author",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: "helpdesk_inquiries_responder",
      columns: [t.tenantId, t.respondedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check("helpdesk_inquiries_status", sql`${t.status} in ('open','resolved','expired')`),
    check("helpdesk_inquiries_revision", sql`${t.revision} > 0`),
    check("helpdesk_inquiries_expiry", sql`${t.expiresAt} = ${t.createdAt} + interval '720 hours'`),
    check(
      "helpdesk_inquiries_payload",
      sql`(${t.status}='expired' and ${t.sealed} is null) or (${t.status}<>'expired' and ${t.sealed} is not null)`,
    ),
  ],
);
