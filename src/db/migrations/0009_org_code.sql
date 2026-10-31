-- 조직 코드 (PRD 14.4-6 v1.15): 이미 있는 조직에는 자동 코드를 붙인다(회사 최상위 조직 ORG0000, 나머지는 만든 순서로 ORG0001부터)
ALTER TABLE "organizations" ADD COLUMN "code" text;--> statement-breakpoint
UPDATE "organizations" o SET "code" = CASE WHEN x.is_root THEN 'ORG0000' ELSE 'ORG' || lpad(x.rn::text, 4, '0') END
FROM (
  SELECT id, is_root, row_number() OVER (PARTITION BY tenant_id, is_root ORDER BY created_at, id) AS rn
  FROM "organizations"
) x
WHERE x.id = o.id;--> statement-breakpoint
ALTER TABLE "organizations" ALTER COLUMN "code" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "organizations_code" ON "organizations" USING btree ("tenant_id","code");
