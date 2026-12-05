import { sql } from "drizzle-orm";
import { boolean, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

// 고객사는 모든 모듈이 함께 쓰는 플랫폼 공통 테이블이다(PRD 14.4-8).
export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  nameVersion: integer("name_version").notNull().default(1),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  // PRD 14.4-2: 고객사별 시간대, 기본 한국
  timezone: text("timezone").notNull().default("Asia/Seoul"),
  // PRD 14.4-10: 조직도 전사 공개(기본 켜짐)
  directoryPublic: boolean("directory_public").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 고객사 ID와 로그인 사용자 ID는 withContext가 지정한 값을 기본값으로 쓴다. RLS 정책과 같은 식이다.
export const currentTenant = sql`nullif(current_setting('app.tenant_id', true), '')::uuid`;
export const currentUser = sql`nullif(current_setting('app.user_id', true), '')::uuid`;

export const tenantId = () =>
  uuid("tenant_id")
    .notNull()
    .default(currentTenant)
    .references(() => tenants.id);
