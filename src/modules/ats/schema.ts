import { sql } from "drizzle-orm";
import {
  boolean,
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
import type { Envelope } from "./crypto";
import type {
  ApplicationForm,
  EmploymentType,
  InterviewItem,
  PostingStage,
  PostingStatus,
  RevisionContent,
  Stage,
} from "./labels";

// 2-3a 채용 공고(PRD 5.2). 권한·상태 순서·이력은 0062 마이그레이션의 RLS와 트리거가 지킨다.
const at = (name: string) => timestamp(name, { withTimezone: true });
const lines = (name: string) => text(name).array().notNull().default(sql`ARRAY[]::text[]`);

export const atsSettings = pgTable("ats_settings", {
  tenantId: tenantId().primaryKey(),
  retentionDays: integer("retention_days").notNull().default(90),
  careerSlug: text("career_slug"),
  careerOpen: boolean("career_open").notNull().default(false),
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

// 2-3h-2 접수와 합격 사이의 전형 단계. 공고를 만들면 DB(0067)가 기본 단계를 넣는다.
export const atsPostingStages = pgTable(
  "ats_posting_stages",
  {
    tenantId: tenantId(),
    postingId: uuid("posting_id").notNull(),
    stages: jsonb("stages").$type<PostingStage[]>().notNull(),
    version: integer("version").notNull().default(1),
    updatedBy: uuid("updated_by"),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.postingId] })],
);

// 2-3b 지원서. 접수 처리만 읽고 쓰며(0063) 이름·연락처·답변은 sealed 안에만 있다.
export const atsApplications = pgTable("ats_applications", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  postingId: uuid("posting_id").notNull(),
  postingVersion: integer("posting_version").notNull(),
  // unconfirmed: 제출을 마치지 못한 작성 중 지원서
  status: text("status").$type<"unconfirmed" | "received">().notNull().default("unconfirmed"),
  sealed: jsonb("sealed").$type<Envelope>().notNull(),
  emailKey: text("email_key").notNull(),
  phoneKey: text("phone_key").notNull(),
  noticeVersion: text("notice_version").notNull(),
  consentedAt: at("consented_at").notNull().defaultNow(),
  ticketHash: text("ticket_hash").notNull(),
  linkHash: text("link_hash"),
  mails: integer("mails").notNull().default(0),
  uploads: integer("uploads").notNull().default(0),
  expiresAt: at("expires_at").notNull().default(sql`now() + interval '1 day'`),
  receivedAt: at("received_at"),
  stage: text("stage").$type<Stage>().notNull().default("new"),
  // 지금 있는 면접의 번호. 면접 단계가 아니면 비어 있다.
  interviewRound: integer("interview_round"),
  stageVersion: integer("stage_version").notNull().default(0),
  firstViewedAt: at("first_viewed_at"),
  decidedAt: at("decided_at"),
  emailConfirmedAt: at("email_confirmed_at"),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const atsApplicationFiles = pgTable(
  "ats_application_files",
  {
    tenantId: tenantId(),
    applicationId: uuid("application_id").notNull(),
    fileNo: integer("file_no").notNull(),
    sealed: jsonb("sealed").$type<Envelope>().notNull(),
    pageCount: integer("page_count").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.applicationId, t.fileNo] })],
);

export const atsApplicationPages = pgTable(
  "ats_application_pages",
  {
    tenantId: tenantId(),
    applicationId: uuid("application_id").notNull(),
    fileNo: integer("file_no").notNull(),
    page: integer("page").notNull(),
    sealed: jsonb("sealed").$type<Envelope>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.applicationId, t.fileNo, t.page] })],
);

// 2-3c 단계 이력. 넣으면 DB(0064)가 지원서의 단계를 함께 바꾼다.
export const atsApplicationEvents = pgTable(
  "ats_application_events",
  {
    tenantId: tenantId(),
    applicationId: uuid("application_id").notNull(),
    version: integer("version").notNull(),
    fromStage: text("from_stage").$type<Stage>().notNull(),
    toStage: text("to_stage").$type<Stage>().notNull(),
    reason: jsonb("reason").$type<Envelope>(),
    undo: boolean("undo").notNull().default(false),
    // 되돌리거나 결과를 바꿀 때 "안내가 나갔나요?"에 답한 값(S4)
    notified: boolean("notified"),
    createdBy: uuid("created_by"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.applicationId, t.version] })],
);

// 2-3c-2 평가 항목. 첫 평가가 나오면 DB(0065)가 잠근다. 면접 이름은 전형 단계에 있다.
export const atsInterviewPlans = pgTable(
  "ats_interview_plans",
  {
    tenantId: tenantId(),
    postingId: uuid("posting_id").notNull(),
    items: jsonb("items").$type<InterviewItem[]>().notNull(),
    version: integer("version").notNull().default(1),
    itemsVersion: integer("items_version").notNull().default(1),
    updatedBy: uuid("updated_by"),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.postingId] })],
);

export const atsInterviewAssignments = pgTable(
  "ats_interview_assignments",
  {
    id: uuid("id").notNull().defaultRandom(),
    tenantId: tenantId(),
    postingId: uuid("posting_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    round: integer("round").notNull(),
    userId: uuid("user_id").notNull(),
    assignedBy: uuid("assigned_by"),
    assignedAt: at("assigned_at").notNull().defaultNow(),
    endedBy: uuid("ended_by"),
    endedAt: at("ended_at"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

// 2-3g-3 회사 공용 평가표 서식. 공고로 복사해 쓴다.
export const atsEvaluationTemplates = pgTable(
  "ats_evaluation_templates",
  {
    id: uuid("id").notNull().defaultRandom(),
    tenantId: tenantId(),
    name: text("name").notNull(),
    rounds: text("rounds").array().notNull(),
    items: jsonb("items").$type<InterviewItem[]>().notNull(),
    createdBy: uuid("created_by"),
    updatedBy: uuid("updated_by"),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

// 쓰던 평가. 배정된 본인만 읽고, 평가를 내면 DB(0066)가 지운다.
export const atsEvaluationDrafts = pgTable(
  "ats_evaluation_drafts",
  {
    tenantId: tenantId(),
    assignmentId: uuid("assignment_id").notNull(),
    version: integer("version").notNull().default(1),
    writer: uuid("writer").notNull(),
    itemsVersion: integer("items_version").notNull(),
    sealed: jsonb("sealed").$type<Envelope>().notNull(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.assignmentId] })],
);

export const atsEvaluations = pgTable(
  "ats_evaluations",
  {
    tenantId: tenantId(),
    assignmentId: uuid("assignment_id").notNull(),
    postingId: uuid("posting_id").notNull(),
    itemsVersion: integer("items_version").notNull(),
    sealed: jsonb("sealed").$type<Envelope>().notNull(),
    submittedAt: at("submitted_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.assignmentId] })],
);
