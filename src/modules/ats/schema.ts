import { sql } from "drizzle-orm";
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
import type { ApplicationForm, EmploymentType, PostingStatus, RevisionContent } from "./labels";

// 2-3a 채용 공고(PRD 5.2). 권한·상태 순서·이력은 0062 마이그레이션의 RLS와 트리거가 지킨다.
const at = (name: string) => timestamp(name, { withTimezone: true });
const lines = (name: string) => text(name).array().notNull().default(sql`ARRAY[]::text[]`);

export const atsSettings = pgTable("ats_settings", {
  tenantId: tenantId().primaryKey(),
  retentionDays: integer("retention_days").notNull().default(90),
  version: integer("version").notNull().default(1),
  updatedBy: uuid("updated_by"),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

export const atsPostings = pgTable("ats_postings", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  orgId: uuid("org_id").notNull(),
  jobCodeId: uuid("job_code_id"),
  headcountPlanId: uuid("headcount_plan_id"),
  status: text("status").$type<PostingStatus>().notNull().default("draft"),
  title: text("title").notNull(),
  employmentType: text("employment_type").$type<EmploymentType>().notNull(),
  headcount: integer("headcount").notNull(),
  workLocation: text("work_location").notNull().default(""),
  summary: text("summary").notNull().default(""),
  responsibilities: lines("responsibilities"),
  requirements: lines("requirements"),
  preferred: lines("preferred"),
  conditions: text("conditions").notNull().default(""),
  process: text("process").notNull().default(""),
  closesOn: date("closes_on"),
  form: jsonb("form").$type<ApplicationForm>().notNull(),
  changeReason: text("change_reason"),
  retentionDays: integer("retention_days"),
  version: integer("version").notNull().default(1),
  publishedAt: at("published_at"),
  closedAt: at("closed_at"),
  endedAt: at("ended_at"),
  createdBy: uuid("created_by"),
  updatedBy: uuid("updated_by"),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

export const atsPostingRevisions = pgTable(
  "ats_posting_revisions",
  {
    tenantId: tenantId(),
    postingId: uuid("posting_id").notNull(),
    version: integer("version").notNull(),
    kind: text("kind").$type<"publish" | "edit" | "close" | "end">().notNull(),
    reason: text("reason"),
    content: jsonb("content").$type<RevisionContent>().notNull(),
    createdBy: uuid("created_by"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.postingId, t.version] })],
);
