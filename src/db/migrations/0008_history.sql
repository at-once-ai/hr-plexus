-- 0-5b 과거 이력 이관 (PRD 14.4-12): 과거 이력 건 종류, 과거 코드를 넣은 건
ALTER TYPE "public"."change_kind" ADD VALUE 'history';--> statement-breakpoint
ALTER TABLE "codes" ADD COLUMN "change_id" uuid;--> statement-breakpoint
ALTER TABLE "codes" ADD CONSTRAINT "codes_change_id_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."changes"("id") ON DELETE no action ON UPDATE no action;