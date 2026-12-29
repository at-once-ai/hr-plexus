import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { tenantId } from "@/db/tenants";

export const hrisCompetencyCategory = pgEnum("hris_competency_category", [
  "core",
  "leadership",
  "job",
]);

export const hrisJobProfileStatus = pgEnum("hris_job_profile_status", [
  "draft",
  "published",
  "archived",
]);

export const hrisCompetencies = pgTable(
  "hris_competencies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    category: hrisCompetencyCategory("category").notNull(),
    description: text("description").notNull(),
    levelGuide: jsonb("level_guide")
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    active: boolean("active").notNull().default(true),
    createdBy: uuid("created_by"),
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("hris_competencies_code").on(t.tenantId, t.code)],
);

export const hrisJobProfiles = pgTable(
  "hris_job_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    jobCodeId: uuid("job_code_id").notNull(),
    jobFamily: text("job_family").notNull(),
    summary: text("summary").notNull(),
    responsibilities: text("responsibilities").array().notNull().default(sql`ARRAY[]::text[]`),
    requirements: text("requirements").array().notNull().default(sql`ARRAY[]::text[]`),
    preferred: text("preferred").array().notNull().default(sql`ARRAY[]::text[]`),
    status: hrisJobProfileStatus("status").notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("hris_job_profiles_job_code").on(t.tenantId, t.jobCodeId),
    index("hris_job_profiles_status").on(t.tenantId, t.status, t.jobFamily),
  ],
);

export const hrisJobProfileCompetencies = pgTable(
  "hris_job_profile_competencies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    jobProfileId: uuid("job_profile_id").notNull(),
    competencyId: uuid("competency_id").notNull(),
    requiredLevel: smallint("required_level").notNull(),
    required: boolean("required").notNull().default(true),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("hris_job_profile_comp_uniq").on(t.tenantId, t.jobProfileId, t.competencyId),
    index("hris_job_profile_comp_profile").on(t.tenantId, t.jobProfileId),
  ],
);

// 2-2b 정원(TO) 계획(PRD v1.30.93 H1~H7). 겹침 검사와 권한은 0060 마이그레이션에 있다.
export const hrisHeadcountPlans = pgTable(
  "hris_headcount_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    orgId: uuid("org_id").notNull(),
    // 비어 있으면 조직 전체 계획
    jobCodeId: uuid("job_code_id"),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    plannedCount: integer("planned_count").notNull(),
    note: text("note"),
    version: integer("version").notNull().default(1),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdBy: uuid("created_by"),
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hris_headcount_plans_org")
      .on(t.tenantId, t.orgId, t.startDate)
      .where(sql`${t.cancelledAt} is null`),
  ],
);
