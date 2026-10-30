-- 0-5 데이터 이관 (PRD 14.4-12): 이관 건 종류와 "데이터 이관 완료" 이벤트 종류
ALTER TYPE "public"."change_kind" ADD VALUE 'migration';--> statement-breakpoint
ALTER TYPE "public"."event_kind" ADD VALUE 'migration';