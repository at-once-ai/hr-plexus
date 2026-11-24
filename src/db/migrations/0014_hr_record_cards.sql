CREATE TABLE "hr_card_blocks" (
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"section" text NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "hr_card_blocks_tenant_id_employee_id_section_pk" PRIMARY KEY("tenant_id","employee_id","section"),
	CONSTRAINT "hr_card_block_version" CHECK ("hr_card_blocks"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "hr_card_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"section" text NOT NULL,
	"base_version" integer NOT NULL,
	"sealed" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"decision" jsonb,
	CONSTRAINT "hr_card_request_section" CHECK ("hr_card_requests"."section" in ('family','bank')),
	CONSTRAINT "hr_card_request_status" CHECK ("hr_card_requests"."status" in ('pending','approved','rejected','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "hr_card_settings" (
	"tenant_id" uuid PRIMARY KEY DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"version" integer NOT NULL,
	"enabled" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hr_card_versions" (
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"section" text NOT NULL,
	"version" integer NOT NULL,
	"sealed" jsonb NOT NULL,
	"changed_by" uuid,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_card_versions_tenant_id_employee_id_section_version_pk" PRIMARY KEY("tenant_id","employee_id","section","version")
);
--> statement-breakpoint
ALTER TABLE "hr_card_blocks" ADD CONSTRAINT "hr_card_blocks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_card_requests" ADD CONSTRAINT "hr_card_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_card_settings" ADD CONSTRAINT "hr_card_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_card_versions" ADD CONSTRAINT "hr_card_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_card_request_pending" ON "hr_card_requests" USING btree ("tenant_id","employee_id","section") WHERE "hr_card_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "hr_card_request_list" ON "hr_card_requests" USING btree ("tenant_id","status","created_at");