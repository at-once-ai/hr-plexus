CREATE UNIQUE INDEX "changes_tenant_id_key" ON "changes" USING btree ("tenant_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "codes_tenant_id_key" ON "codes" USING btree ("tenant_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "employees_tenant_id_key" ON "employees" USING btree ("tenant_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "organizations_tenant_id_key" ON "organizations" USING btree ("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "codes" ADD CONSTRAINT "codes_tenant_id_change_id_changes_tenant_id_id_fk" FOREIGN KEY ("tenant_id","change_id") REFERENCES "public"."changes"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "emp_facts" ADD CONSTRAINT "emp_facts_employeeId_tenant_fk" FOREIGN KEY ("tenant_id","employee_id") REFERENCES "public"."employees"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "emp_facts" ADD CONSTRAINT "emp_facts_orgId_tenant_fk" FOREIGN KEY ("tenant_id","org_id") REFERENCES "public"."organizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "emp_facts" ADD CONSTRAINT "emp_facts_changeId_tenant_fk" FOREIGN KEY ("tenant_id","change_id") REFERENCES "public"."changes"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "emp_facts" ADD CONSTRAINT "emp_facts_codeId_tenant_fk" FOREIGN KEY ("tenant_id","code_id") REFERENCES "public"."codes"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "org_facts" ADD CONSTRAINT "org_facts_orgId_tenant_fk" FOREIGN KEY ("tenant_id","org_id") REFERENCES "public"."organizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "org_facts" ADD CONSTRAINT "org_facts_refOrgId_tenant_fk" FOREIGN KEY ("tenant_id","ref_org_id") REFERENCES "public"."organizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "org_facts" ADD CONSTRAINT "org_facts_changeId_tenant_fk" FOREIGN KEY ("tenant_id","change_id") REFERENCES "public"."changes"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "org_facts" ADD CONSTRAINT "org_facts_codeId_tenant_fk" FOREIGN KEY ("tenant_id","code_id") REFERENCES "public"."codes"("tenant_id","id") ON DELETE no action ON UPDATE no action;
