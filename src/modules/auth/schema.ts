import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { currentUser, tenantId } from "../../db/tenants";

// 계정(PRD 14.4-10). 이메일은 플랫폼 전체에서 고유하고, 계정은 고객사 1곳에 속한다.
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    // 임시 비밀번호로 만든 계정은 처음 로그인 후 비밀번호를 바꿔야 한다
    mustChangePassword: boolean("must_change_password").notNull().default(true),
    // 연결된 사원(시스템 관리자는 비어 있을 수 있음). 외래키는 마이그레이션에서 건다
    employeeId: uuid("employee_id"),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    // 시스템 관리자가 사용 중지한 시각. 비어 있지 않으면 로그인할 수 없다(PRD 14.4-10 v1.23)
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("users_email").on(sql`lower(${t.email})`),
    uniqueIndex("users_employee").on(t.employeeId),
  ],
);

// 지정하는 역할. 구성원과 리더는 사원·직책에서 자동으로 정해지므로 저장하지 않는다.
export const roleKind = pgEnum("role_kind", ["hr", "executive", "sysadmin", "interviewer"]);
// HR 담당자 범위: 전사 또는 지정 조직(하위 포함)
export const roleScope = pgEnum("role_scope", ["all", "orgs"]);

export const userRoles = pgTable(
  "user_roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    role: roleKind("role").notNull(),
    scope: roleScope("scope").notNull().default("all"),
    orgIds: uuid("org_ids").array().notNull().default(sql`'{}'::uuid[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("user_roles_one").on(t.userId, t.role)],
);

// 로그인 세션. 브라우저에는 토큰 원문만 주고 DB에는 해시만 둔다.
export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    tokenHash: text("token_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // 이 로그인에서 2단계 인증을 마친 시각
    secondFactorAt: timestamp("second_factor_at", { withTimezone: true }),
    // 이 로그인에서 인증 앱 번호를 실제로 넣은 시각. 기억한 브라우저로 넘어간 경우에는 비어 있다
    secondFactorCodeAt: timestamp("second_factor_code_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("sessions_token").on(t.tokenHash)],
);

export type SealedSecret = { keyVersion: string; nonce: string; tag: string; ciphertext: string };
// 2단계 인증 등록(PRD 5.8 T1~T7). 비밀은 암호화하고 복구코드는 해시만 둔다.
export const secondFactors = pgTable("auth_second_factors", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id),
  tenantId: tenantId(),
  secret: jsonb("secret").$type<SealedSecret>(),
  pending: jsonb("pending").$type<SealedSecret>(),
  pendingAt: timestamp("pending_at", { withTimezone: true }),
  lastCounter: integer("last_counter"),
  recoveryHashes: text("recovery_hashes").array().notNull().default(sql`'{}'::text[]`),
  failures: integer("failures").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  enrolledAt: timestamp("enrolled_at", { withTimezone: true }),
});

// 2단계 인증을 기억한 브라우저. 쿠키 값은 해시만 둔다.
export const trustedBrowsers = pgTable("auth_trusted_browsers", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  tokenHash: text("token_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const emailTokens = pgTable(
  "auth_email_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    purpose: text("purpose").notNull(),
    tokenHash: text("token_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("auth_email_tokens_hash").on(t.tokenHash),
    index("auth_email_tokens_user_purpose").on(t.userId, t.purpose, t.createdAt),
  ],
);

// 감사 로그(PRD 14.4-10). 앱은 추가만 할 수 있다(고치기·지우기 권한 없음).
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    // 비어 있으면 시스템 처리(효력일 반영, 샘플 생성 등)
    actorUserId: uuid("actor_user_id").default(currentUser),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: uuid("target_id"),
    // 열람 기록의 조회 기준일
    asOf: date("as_of", { mode: "string" }),
    detail: jsonb("detail").notNull().default(sql`'{}'::jsonb`),
    // DB 트리거 전용. 기존 로그는 NULL, 앱에서 전달한 값은 DB가 덮어쓴다.
    writeTransactionId: text("write_transaction_id"),
  },
  (t) => [index("audit_logs_at").on(t.tenantId, t.at), index("audit_logs_target").on(t.targetId)],
);
