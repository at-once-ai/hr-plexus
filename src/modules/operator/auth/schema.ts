import { integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { ProtectedSecret } from "./secrets";

// 운영사 전역 보안 영역. 고객사 업무 표가 아니며 app_user 접근을 명시적으로 회수한다.
export const operatorUsers = pgTable("operator_users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  mustChangePassword: integer("must_change_password").notNull().default(1),
  secret: jsonb("secret").$type<ProtectedSecret>(),
  lastCounter: integer("last_counter"),
  generation: integer("generation").notNull().default(1),
  failures: integer("failures").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const operatorSessions = pgTable("operator_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(),
  userId: uuid("user_id")
    .notNull()
    .references(() => operatorUsers.id),
  generation: integer("generation").notNull(),
  kind: text("kind").$type<"login" | "enroll" | "session">().notNull(),
  pendingSecret: jsonb("pending_secret").$type<ProtectedSecret>(),
  failures: integer("failures").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  reauthenticatedAt: timestamp("reauthenticated_at", { withTimezone: true }),
});

export const operatorRecoveryCodes = pgTable("operator_recovery_codes", {
  hash: text("hash").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => operatorUsers.id),
});

export const operatorRateLimits = pgTable("operator_rate_limits", {
  key: text("key").primaryKey(),
  attempts: integer("attempts").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const operatorAudit = pgTable("operator_audit", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorId: uuid("actor_id").references(() => operatorUsers.id),
  action: text("action").notNull(),
  targetId: uuid("target_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});
