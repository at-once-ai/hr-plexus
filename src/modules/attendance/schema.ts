import { sql } from "drizzle-orm";
import {
  bigint,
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
  defaultPlaceRule: text("default_place_rule").$type<PlaceRule>().notNull().default("remote"),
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
    // 시차출퇴근 사원에게 배정한 출근 시각(2-1e L5)
    startMinute: smallint("start_minute"),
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

// 2-1c 휴가·연차(0058_attendance_leave.sql)
export const attendanceLeaveUnit = pgEnum("attendance_leave_unit", ["day", "half_am", "half_pm"]);

export const attendanceLeaveRequestStatus = pgEnum("attendance_leave_request_status", [
  "pending",
  "approved",
  "rejected",
  "cancelled",
]);

export const attendanceLeaveTypes = pgTable(
  "attendance_leave_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    isAnnual: boolean("is_annual").notNull().default(false),
    paid: boolean("paid").notNull().default(true),
    allowHalfDay: boolean("allow_half_day").notNull().default(true),
    maxDaysPerRequest: smallint("max_days_per_request"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("attendance_leave_types_code").on(t.tenantId, t.code)],
);

export const attendanceLeaveGrants = pgTable(
  "attendance_leave_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    employeeId: uuid("employee_id").notNull(),
    grantKey: text("grant_key").notNull(),
    grantKind: text("grant_kind").notNull(),
    grantedTenths: integer("granted_tenths").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    expiresOn: date("expires_on", { mode: "string" }).notNull(),
    basis: text("basis").notNull(),
    note: text("note"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("attendance_leave_grants_key").on(t.tenantId, t.employeeId, t.grantKey),
    index("attendance_leave_grants_emp").on(t.tenantId, t.employeeId, t.expiresOn),
  ],
);

export const attendanceLeaveRequests = pgTable(
  "attendance_leave_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    employeeId: uuid("employee_id").notNull(),
    leaveTypeId: uuid("leave_type_id").notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    unit: attendanceLeaveUnit("unit").notNull().default("day"),
    daysTenths: integer("days_tenths").notNull(),
    reason: text("reason").notNull(),
    status: attendanceLeaveRequestStatus("status").notNull().default("pending"),
    requestedBy: uuid("requested_by").notNull(),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("attendance_leave_requests_emp_dates").on(t.tenantId, t.employeeId, t.startDate),
    index("attendance_leave_requests_status").on(t.tenantId, t.status, t.createdAt),
  ],
);

// 2-1e 근무 형태별 출퇴근 체크(0061_attendance_place_rules.sql). 좌표는 저장하지 않는다.
export type PlaceRule = "office" | "remote" | "hybrid";
export type CheckPlace = "office" | "home" | "field";
export type PlaceCheckStatus = "none" | "pending" | "approved" | "rejected";
export type LocationConsentAction = "agreed" | "declined" | "paused" | "withdrawn";

export const attendancePlaceAssignments = pgTable("attendance_place_assignments", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  rule: text("rule").$type<PlaceRule>().notNull(),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  effectiveTo: date("effective_to", { mode: "string" }),
  note: text("note"),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const attendancePlaceChecks = pgTable("attendance_place_checks", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  recordId: uuid("record_id").notNull(),
  kind: text("kind").$type<"clock_in" | "clock_out">().notNull(),
  rule: text("rule").$type<PlaceRule>().notNull(),
  place: text("place").$type<CheckPlace>(),
  verified: boolean("verified").notNull().default(false),
  status: text("status").$type<PlaceCheckStatus>().notNull(),
  reason: text("reason"),
  requestedBy: uuid("requested_by").notNull(),
  decidedBy: uuid("decided_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const attendanceLocationConsents = pgTable("attendance_location_consents", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  action: text("action").$type<LocationConsentAction>().notNull(),
  noticeVersion: text("notice_version").notNull(),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const attendanceLocationUsages = pgTable("attendance_location_usages", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  purpose: text("purpose").$type<"clock_in" | "clock_out">().notNull(),
  matched: boolean("matched").notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }).notNull().defaultNow(),
});
