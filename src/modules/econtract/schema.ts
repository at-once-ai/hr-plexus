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
import type { StoredStatus } from "./client";
import type { AccessLevel, Area, ConsentChoice } from "./content";
import type { Envelope } from "./crypto";
import type { Party } from "./signature";

// 고객사 포함 외래키·불변 이력·RLS는0036·0041~0053에서 정의한다.
export const contractDrafts = pgTable("econtract_drafts", {
  id: uuid("id").primaryKey(),
  tenantId: tenantId(),
  // 외부인과의 계약이면 둘 다 비어 있다.
  employeeId: uuid("employee_id"),
  employeeUserId: uuid("employee_user_id"),
  // 서약서·동의서처럼 직원 혼자 서명하는 문서(C2)이면 비어 있다.
  companySignerId: uuid("company_signer_id"),
  // 사원과 연결되지 않은 서명자일 때만 있다.
  companySignerName: text("company_signer_name"),
  // 동의서 완료 시 직원의 동의·미동의 선택(C4). 그 외에는 비어 있다.
  consentChoice: text("consent_choice").$type<ConsentChoice>(),
  // 일괄 등록으로 만든 계약의 묶음
  batchId: uuid("batch_id"),
  // 서식 종류에서 계산하는 구역. DB만 정한다.
  area: text("area")
    .$type<Area>()
    .generatedAlwaysAs(sql`case when template like 'business-%' then 'business' else 'hr' end`)
    .notNull(),
  template: text("template").notNull(),
  status: text("status").$type<StoredStatus>().notNull().default("draft"),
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
    // 목록에 보일 외부인 이름
    externalName: text("external_name"),
    // 계약 종료일(E1·E2). 정규직·종료일 없는 계약은 비어 있다.
    expiresOn: date("expires_on", { mode: "string" }),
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
// 서명과 요청 종료(거절·요청 취소) 기록. DB 함수로만 생기고 앱은 읽기만 한다.
export const contractSignatures = pgTable(
  "econtract_signatures",
  {
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    revision: integer("revision").notNull(),
    party: text("party").$type<Party>().notNull(),
    // 외부인의 서명이면 비어 있다.
    signerId: uuid("signer_id"),
    sealed: jsonb("sealed").$type<Envelope>().notNull(),
    signedAt: timestamp("signed_at", { withTimezone: true }).notNull().defaultNow(),
    writeTransactionId: text("write_transaction_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.documentId, t.revision, t.party] })],
);
export const contractClosures = pgTable(
  "econtract_closures",
  {
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    revision: integer("revision").notNull(),
    kind: text("kind").$type<"declined" | "recalled">().notNull(),
    closedBy: uuid("closed_by"),
    sealed: jsonb("sealed").$type<Envelope>().notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull().defaultNow(),
    writeTransactionId: text("write_transaction_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.documentId, t.revision] })],
);
// 완료 PDF(econtract_documents)는 앱이 표로 읽을 수 없어 여기에 두지 않는다. documents.ts의 DB 함수로만 다룬다.
// 내려받기 기록도 함수로만 읽고 쓴다.
export const contractDownloads = pgTable("econtract_downloads", {
  id: uuid("id").primaryKey(),
  tenantId: tenantId(),
  documentId: uuid("document_id").notNull(),
  userId: uuid("user_id"),
  copyHash: text("copy_hash").notNull(),
  // HR이 직원 대신 받을 때만 있는 사유
  sealed: jsonb("sealed").$type<Envelope>(),
  downloadedAt: timestamp("downloaded_at", { withTimezone: true }).notNull().defaultNow(),
  writeTransactionId: text("write_transaction_id"),
});
export type Attachment = "attached" | "too_large";
export type DeliveryChannel = "email" | "kakao";
export const contractDeliveries = pgTable("econtract_deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  documentId: uuid("document_id").notNull(),
  revision: integer("revision").notNull(),
  kind: text("kind").$type<"turn" | "completed">().notNull(),
  party: text("party").$type<Party>().notNull(),
  channel: text("channel").$type<DeliveryChannel>().notNull().default("email"),
  status: text("status").$type<"pending" | "mocked" | "sent" | "failed">().notNull(),
  fallbackSms: boolean("fallback_sms").notNull().default(false),
  attemptedBy: uuid("attempted_by"),
  attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull().defaultNow(),
  // 완료 메일에 서명본을 첨부했는지. 첨부했으면 보낸 사본의 해시가 있다.
  attachment: text("attachment").$type<Attachment>(),
  copyHash: text("copy_hash"),
});
// 올린 PDF의 쪽 그림. 넣기만 하고, 읽기는 DB 함수로만 한다.
export const contractUploadPages = pgTable(
  "econtract_upload_pages",
  {
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    uploadId: uuid("upload_id").notNull(),
    page: integer("page").notNull(),
    sealed: jsonb("sealed").$type<Envelope>().notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.uploadId, t.page] })],
);
// 업무 계약 권한. 행이 없으면 권한이 없다.
export const contractBusinessAccess = pgTable(
  "econtract_business_access",
  {
    tenantId: tenantId(),
    userId: uuid("user_id").notNull(),
    level: text("level").$type<AccessLevel>().notNull(),
    grantedBy: uuid("granted_by").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.userId] })],
);
// 일괄 등록 한 번. 계약과 같은 트랜잭션에서만 만들어진다.
export const contractBatches = pgTable("econtract_batches", {
  id: uuid("id").primaryKey(),
  tenantId: tenantId(),
  template: text("template").notNull(),
  // 직원 단독 서명 문서 묶음(C6)에서는 비어 있다.
  companySignerId: uuid("company_signer_id"),
  size: integer("size").notNull(),
  dueOn: date("due_on").notNull(),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  writeTransactionId: text("write_transaction_id"),
});
// 회사 서명자에게 묶음마다 한 통 보내는 안내
export const contractBatchDeliveries = pgTable("econtract_batch_deliveries", {
  id: uuid("id").primaryKey(),
  tenantId: tenantId(),
  batchId: uuid("batch_id").notNull(),
  status: text("status").$type<"pending" | "mocked" | "sent" | "failed">().notNull(),
  attemptedBy: uuid("attempted_by").notNull(),
  attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull().defaultNow(),
});
export const contractTemplates = pgTable("econtract_templates", {
  id: uuid("id").primaryKey(),
  tenantId: tenantId(),
  kind: text("kind").notNull(),
  area: text("area")
    .$type<Area>()
    .generatedAlwaysAs(sql`case when kind like 'business-%' then 'business' else 'hr' end`)
    .notNull(),
  status: text("status").$type<"active" | "stopped">().notNull().default("active"),
  revision: integer("revision").notNull(),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export type ExpiryActionKind = "renewed" | "ended" | "snoozed";
// 만료·갱신 처리 기록(E6). DB 함수로만 추가하며 수정·삭제할 수 없다.
export const contractExpiryActions = pgTable("econtract_expiry_actions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  documentId: uuid("document_id").notNull(),
  action: text("action").$type<ExpiryActionKind>().notNull(),
  remindOn: date("remind_on", { mode: "string" }),
  renewedDocumentId: uuid("renewed_document_id"),
  note: text("note"),
  actedBy: uuid("acted_by").notNull(),
  actedAt: timestamp("acted_at", { withTimezone: true }).notNull().defaultNow(),
  writeTransactionId: text("write_transaction_id"),
});
export type ConsentWithdrawalStatus = "requested" | "stopped_deleted" | "retained_legal";
// 동의 철회 요청·처리 기록(C8·C9). DB 함수로만 쓰고 처리 후에는 불변이다.
export const contractConsentWithdrawals = pgTable("econtract_consent_withdrawals", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  documentId: uuid("document_id").notNull(),
  status: text("status").$type<ConsentWithdrawalStatus>().notNull(),
  requestSealed: jsonb("request_sealed").$type<Envelope>(),
  requestedBy: uuid("requested_by").notNull(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  requestTxId: text("request_tx_id").notNull(),
  resolutionSealed: jsonb("resolution_sealed").$type<Envelope>(),
  resolvedBy: uuid("resolved_by"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  resolveTxId: text("resolve_tx_id"),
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
