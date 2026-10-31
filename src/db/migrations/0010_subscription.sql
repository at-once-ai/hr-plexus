CREATE TYPE "public"."credit_entry_kind" AS ENUM('use', 'correction');--> statement-breakpoint
CREATE TYPE "public"."module_kind" AS ENUM('hris', 'ats', 'attendance', 'payroll', 'hr_ops', 'performance', 'lms', 'econtract', 'groupware');--> statement-breakpoint
ALTER TYPE "public"."delivery_status" ADD VALUE 'stopped';--> statement-breakpoint
ALTER TYPE "public"."event_kind" ADD VALUE 'subscription';--> statement-breakpoint
CREATE TABLE "credit_usages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"kind" "credit_entry_kind" NOT NULL,
	"module" "module_kind" NOT NULL,
	"feature" text NOT NULL,
	"credits" integer NOT NULL,
	"user_id" uuid,
	"billing_month" date NOT NULL,
	"corrects_id" uuid,
	"reason" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_usages_shape" CHECK (("credit_usages"."kind" = 'use' and "credit_usages"."credits" > 0 and "credit_usages"."user_id" is not null and "credit_usages"."corrects_id" is null)
        or ("credit_usages"."kind" = 'correction' and "credit_usages"."credits" < 0 and "credit_usages"."corrects_id" is not null and "credit_usages"."reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "module_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid DEFAULT nullif(current_setting('app.tenant_id', true), '')::uuid NOT NULL,
	"module" "module_kind" NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"basis" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_subscriptions_period" CHECK ("module_subscriptions"."end_date" is null or "module_subscriptions"."end_date" >= "module_subscriptions"."start_date")
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "only_module" text;--> statement-breakpoint
ALTER TABLE "credit_usages" ADD CONSTRAINT "credit_usages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_subscriptions" ADD CONSTRAINT "module_subscriptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_usages_month" ON "credit_usages" USING btree ("tenant_id","billing_month");--> statement-breakpoint
CREATE INDEX "credit_usages_corrects" ON "credit_usages" USING btree ("corrects_id");--> statement-breakpoint
CREATE INDEX "module_subscriptions_tenant" ON "module_subscriptions" USING btree ("tenant_id","module","start_date");