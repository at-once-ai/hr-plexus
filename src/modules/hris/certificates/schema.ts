import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { tenantId } from "@/db/tenants";
import type { Sealed } from "../crypto";
import type { CertificateKind } from "./fields";

export const certificateIssuer = pgTable("hr_certificate_issuer", {
  tenantId: tenantId().primaryKey(),
  version: integer("version").notNull(),
});
export const certificateIssuerVersions = pgTable(
  "hr_certificate_issuer_versions",
  {
    tenantId: tenantId(),
    version: integer("version").notNull(),
    sealed: jsonb("sealed").$type<Sealed>().notNull(),
    changedBy: uuid("changed_by").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.version] })],
);
export const certificates = pgTable(
  "hr_certificates",
  {
    id: uuid("id").primaryKey(),
    tenantId: tenantId(),
    employeeId: uuid("employee_id").notNull(),
    kind: text("kind").$type<CertificateKind>().notNull(),
    issuedOn: text("issued_on").notNull(),
    issuerVersion: integer("issuer_version").notNull(),
    publicIssuer: text("public_issuer").notNull(),
    verificationHash: text("verification_hash").notNull(),
    pdfHash: text("pdf_hash").notNull(),
    sealed: jsonb("sealed").$type<Sealed>().notNull(),
    requestKey: uuid("request_key").notNull(),
    issuedBy: uuid("issued_by").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    status: text("status").$type<"issued" | "revoked">().notNull().default("issued"),
    revokedBy: uuid("revoked_by"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revocation: jsonb("revocation").$type<Sealed>(),
  },
  (t) => [
    uniqueIndex("hr_certificate_verification").on(t.verificationHash),
    uniqueIndex("hr_certificate_idempotency").on(t.tenantId, t.issuedBy, t.requestKey),
    index("hr_certificate_list").on(t.tenantId, t.employeeId, t.issuedAt),
    check("hr_certificate_kind", sql`${t.kind} in ('employment','career')`),
    check("hr_certificate_status", sql`${t.status} in ('issued','revoked')`),
  ],
);
export const certificateRateLimits = pgTable("hr_certificate_rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
