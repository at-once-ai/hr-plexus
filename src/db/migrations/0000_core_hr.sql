CREATE TYPE "public"."change_kind" AS ENUM('system', 'hire', 'personnel', 'org', 'batch');--> statement-breakpoint
CREATE TYPE "public"."change_status" AS ENUM('pending', 'confirmed', 'rejected', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."code_kind" AS ENUM('org_unit', 'grade', 'position', 'duty', 'employment_type');--> statement-breakpoint
CREATE TYPE "public"."emp_dimension" AS ENUM('status', 'primary_org', 'duty', 'grade', 'position', 'employment_type', 'concurrent');--> statement-breakpoint
CREATE TYPE "public"."org_dimension" AS ENUM('existence', 'name', 'parent', 'unit', 'kind');--> statement-breakpoint
CREATE TABLE "changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"kind" "change_kind" NOT NULL,
	"status" "change_status" DEFAULT 'pending' NOT NULL,
	"effective_date" date NOT NULL,
	"title" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" text
);
--> statement-breakpoint
CREATE TABLE "codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"kind" "code_kind" NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"is_leader" boolean DEFAULT false NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date
);
--> statement-breakpoint
CREATE TABLE "corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"field" text NOT NULL,
	"before_value" jsonb,
	"after_value" jsonb,
	"reason" text NOT NULL,
	"corrected_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "corrections_reason_required" CHECK (length(trim("corrections"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "emp_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"change_id" uuid NOT NULL,
	"dimension" "emp_dimension" NOT NULL,
	"slot" text NOT NULL,
	"text_value" text,
	"org_id" uuid,
	"code_id" uuid,
	"ended" boolean DEFAULT false NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"emp_no" text NOT NULL,
	"name" text NOT NULL,
	"hire_date" date NOT NULL,
	"registered" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "org_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"change_id" uuid NOT NULL,
	"dimension" "org_dimension" NOT NULL,
	"text_value" text,
	"ref_org_id" uuid,
	"code_id" uuid,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"is_root" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"timezone" text DEFAULT 'Asia/Seoul' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "changes" ADD CONSTRAINT "changes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "codes" ADD CONSTRAINT "codes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "corrections" ADD CONSTRAINT "corrections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emp_facts" ADD CONSTRAINT "emp_facts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emp_facts" ADD CONSTRAINT "emp_facts_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emp_facts" ADD CONSTRAINT "emp_facts_change_id_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."changes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emp_facts" ADD CONSTRAINT "emp_facts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emp_facts" ADD CONSTRAINT "emp_facts_code_id_codes_id_fk" FOREIGN KEY ("code_id") REFERENCES "public"."codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_facts" ADD CONSTRAINT "org_facts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_facts" ADD CONSTRAINT "org_facts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_facts" ADD CONSTRAINT "org_facts_change_id_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."changes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_facts" ADD CONSTRAINT "org_facts_ref_org_id_organizations_id_fk" FOREIGN KEY ("ref_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_facts" ADD CONSTRAINT "org_facts_code_id_codes_id_fk" FOREIGN KEY ("code_id") REFERENCES "public"."codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "codes_tenant_kind_code" ON "codes" USING btree ("tenant_id","kind","code");--> statement-breakpoint
CREATE UNIQUE INDEX "emp_facts_one_per_day" ON "emp_facts" USING btree ("employee_id","slot","effective_from") WHERE "emp_facts"."active";--> statement-breakpoint
CREATE INDEX "emp_facts_lookup" ON "emp_facts" USING btree ("tenant_id","active","effective_from");--> statement-breakpoint
CREATE INDEX "emp_facts_change" ON "emp_facts" USING btree ("change_id");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_emp_no" ON "employees" USING btree ("tenant_id","emp_no") WHERE "employees"."registered";--> statement-breakpoint
CREATE UNIQUE INDEX "org_facts_one_per_day" ON "org_facts" USING btree ("org_id","dimension","effective_from") WHERE "org_facts"."active";--> statement-breakpoint
CREATE INDEX "org_facts_lookup" ON "org_facts" USING btree ("tenant_id","active","effective_from");--> statement-breakpoint
CREATE INDEX "org_facts_change" ON "org_facts" USING btree ("change_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organizations_one_root" ON "organizations" USING btree ("tenant_id") WHERE "organizations"."is_root";