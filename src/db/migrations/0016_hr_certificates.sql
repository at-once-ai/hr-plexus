CREATE TABLE "hr_certificate_issuer" (
	"tenant_id" uuid PRIMARY KEY DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hr_certificate_issuer_versions" (
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"version" integer NOT NULL,
	"sealed" jsonb NOT NULL,
	"changed_by" uuid NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_certificate_issuer_versions_tenant_id_version_pk" PRIMARY KEY("tenant_id","version")
);
--> statement-breakpoint
CREATE TABLE "hr_certificate_rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hr_certificates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"issued_on" text NOT NULL,
	"issuer_version" integer NOT NULL,
	"public_issuer" text NOT NULL,
	"verification_hash" text NOT NULL,
	"pdf_hash" text NOT NULL,
	"sealed" jsonb NOT NULL,
	"request_key" uuid NOT NULL,
	"issued_by" uuid NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'issued' NOT NULL,
	"revoked_by" uuid,
	"revoked_at" timestamp with time zone,
	"revocation" jsonb,
	CONSTRAINT "hr_certificate_kind" CHECK ("hr_certificates"."kind" in ('employment','career')),
	CONSTRAINT "hr_certificate_status" CHECK ("hr_certificates"."status" in ('issued','revoked'))
);
--> statement-breakpoint
ALTER TABLE "hr_certificate_issuer" ADD CONSTRAINT "hr_certificate_issuer_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_certificate_issuer_versions" ADD CONSTRAINT "hr_certificate_issuer_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_certificates" ADD CONSTRAINT "hr_certificates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_certificate_verification" ON "hr_certificates" USING btree ("verification_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_certificate_idempotency" ON "hr_certificates" USING btree ("tenant_id","issued_by","request_key");--> statement-breakpoint
CREATE INDEX "hr_certificate_list" ON "hr_certificates" USING btree ("tenant_id","employee_id","issued_at");