import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { tenantId } from "../../db/tenants";

export const attendanceWorkTypeKind = pgEnum("attendance_work_type_kind", [
  "fixed",
  "staggered",
  "flexible",
  "shift",
]);

export const attendanceRecordSource = pgEnum("attendance_record_source", [
  "web",
  "mobile",
  "hr_manual",
  "correction",
]);

export const attendanceCorrectionStatus = pgEnum("attendance_correction_status", [
  "pending",
  "approved",
  "rejected",
  "cancelled",
]);

export type AllowedLocation = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusMeters: number;
};

export const attendanceSettings = pgTable("attendance_settings", {
  tenantId: tenantId().primaryKey(),
  weekStartDay: smallint("week_start_day").notNull().default(1),
  ipRestrictionEnabled: boolean("ip_restriction_enabled").notNull().default(false),
  allowedCidrs: text("allowed_cidrs").array().notNull().default(sql`ARRAY[]::text[]`),
  locationRestrictionEnabled: boolean("location_restriction_enabled").notNull().default(false),
  allowedLocations: jsonb("allowed_locations")
    .$type<AllowedLocation[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  annualLeaveBasis: text("annual_leave_basis").notNull().default("hire_date"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid("updated_by"),
});

export const attendanceWorkTypes = pgTable(
  "attendance_work_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    kind: attendanceWorkTypeKind("kind").notNull(),
    workDays: smallint("work_days").array().notNull().default(sql`ARRAY[1,2,3,4,5]::smallint[]`),
    startMinute: smallint("start_minute").notNull(),
    endMinute: smallint("end_minute").notNull(),
    flexStartMin: smallint("flex_start_min"),
    flexStartMax: smallint("flex_start_max"),
    coreStartMinute: smallint("core_start_minute"),
    coreEndMinute: smallint("core_end_minute"),
    settlementWeeks: smallint("settlement_weeks"),
    autoBreakStatutory: boolean("auto_break_statutory").notNull().default(true),
    fixedBreakMinutes: smallint("fixed_break_minutes").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("attendance_work_types_tenant_code").on(t.tenantId, t.code)],
);

export const attendanceWorkAssignments = pgTable(
  "attendance_work_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    employeeId: uuid("employee_id").notNull(),
    workTypeId: uuid("work_type_id").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    effectiveTo: date("effective_to", { mode: "string" }),
    note: text("note"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("attendance_work_assignments_emp").on(t.tenantId, t.employeeId, t.effectiveFrom)],
);

export const attendanceRecords = pgTable(
  "attendance_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    employeeId: uuid("employee_id").notNull(),
    workDate: date("work_date", { mode: "string" }).notNull(),
    workTypeId: uuid("work_type_id"),
    clockInAt: timestamp("clock_in_at", { withTimezone: true }),
    clockOutAt: timestamp("clock_out_at", { withTimezone: true }),
    manualBreakMinutes: integer("manual_break_minutes").notNull().default(0),
    appliedBreakMinutes: integer("applied_break_minutes").notNull().default(0),
    workedMinutes: integer("worked_minutes").notNull().default(0),
    regularMinutes: integer("regular_minutes").notNull().default(0),
    overtimeMinutes: integer("overtime_minutes").notNull().default(0),
    nightMinutes: integer("night_minutes").notNull().default(0),
    holidayMinutes: integer("holiday_minutes").notNull().default(0),
    clockInSource: attendanceRecordSource("clock_in_source").notNull().default("web"),
    clockOutSource: attendanceRecordSource("clock_out_source"),
    ipVerified: boolean("ip_verified"),
    locationVerified: boolean("location_verified"),
    locationLabel: text("location_label"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("attendance_records_emp_date").on(t.tenantId, t.employeeId, t.workDate),
    index("attendance_records_date").on(t.tenantId, t.workDate, t.employeeId),
  ],
);

export const attendanceCorrectionRequests = pgTable(
  "attendance_correction_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    employeeId: uuid("employee_id").notNull(),
    workDate: date("work_date", { mode: "string" }).notNull(),
    recordId: uuid("record_id"),
    status: attendanceCorrectionStatus("status").notNull().default("pending"),
    requestedClockInAt: timestamp("requested_clock_in_at", { withTimezone: true }).notNull(),
    requestedClockOutAt: timestamp("requested_clock_out_at", { withTimezone: true }),
    requestedBreakMinutes: integer("requested_break_minutes").notNull().default(0),
    previousClockInAt: timestamp("previous_clock_in_at", { withTimezone: true }),
    previousClockOutAt: timestamp("previous_clock_out_at", { withTimezone: true }),
    previousBreakMinutes: integer("previous_break_minutes"),
    reason: text("reason").notNull(),
    requestedBy: uuid("requested_by").notNull(),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("attendance_correction_tenant_status").on(t.tenantId, t.status, t.createdAt)],
);
