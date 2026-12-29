// 2-1c 휴가·연차 자동 부여·소멸·신청·승인 서비스(PRD 5.3, v1.30.91 A1·A5·A8).
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { currentActor, hasPermission, recordAudit } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { employees } from "@/modules/core-hr/schema";
import { localDateInTimezone } from "./calc";
import { AttendanceError } from "./errors";
import type { LeaveUnit } from "./labels";
import {
  calculateLeaveDaysTenths,
  computeStatutoryLeaveGrants,
  type LeaveBalanceSummary,
  summarizeLeaveBalance,
} from "./leave-calc";
import { attendanceLeaveGrants, attendanceLeaveRequests, attendanceLeaveTypes } from "./schema";
import {
  effectiveWorkTypeForDate,
  getAttendanceSettings,
  lockAttendanceEmployee,
  requireAttendanceSubscription,
} from "./service";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_DATE = "1970-01-01";
const MAX_DATE = "2100-12-31";

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function assertCleanText(value: string, label: string, min: number, max: number): string {
  if (hasControlChar(value)) {
    throw new AttendanceError("INVALID_INPUT", `${label}에 제어 문자를 사용할 수 없습니다.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new AttendanceError(
      "INVALID_INPUT",
      `${label}은(는) ${min}~${max}자 이내로 입력해 주세요.`,
    );
  }
  return trimmed;
}

function assertDateInRange(ymd: string, label: string) {
  if (!isCalendarDate(ymd) || ymd < MIN_DATE || ymd > MAX_DATE) {
    throw new AttendanceError(
      "INVALID_INPUT",
      `${label}은(는) 1970-01-01~2100-12-31 범위의 YYYY-MM-DD 형식이어야 합니다.`,
    );
  }
}

function parsePgErrorCode(error: unknown): string | undefined {
  const err = error as { code?: string; cause?: { code?: string } } | null;
  return err?.code ?? err?.cause?.code;
}

async function currentSelfEmployeeId(tx: Tx): Promise<string | null> {
  const res = await tx.execute<{ id: string | null }>(
    sql`select public.app_attendance_self_employee() as id`,
  );
  return res.rows[0]?.id ?? null;
}

async function isHrForEmployee(tx: Tx, employeeId: string): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_attendance_hr(${employeeId}::uuid) as ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

async function isLeaderForEmployee(tx: Tx, employeeId: string): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_attendance_leader(${employeeId}::uuid) as ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

async function isEmployedActiveOn(tx: Tx, employeeId: string, ymd: string): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_attendance_employed(${employeeId}::uuid, ${ymd}::date) as ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

async function canReadMeta(tx: Tx): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_attendance_can_read_meta() as ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

async function appToday(tx: Tx): Promise<string> {
  const res = await tx.execute<{ today: string }>(sql`select public.app_today()::text as today`);
  if (res.rows[0]?.today) return res.rows[0].today;
  const tenant = await getTenant(tx);
  return localDateInTimezone(new Date(), tenant.timezone);
}

export const DEFAULT_LEAVE_TYPES = [
  {
    code: "ANNUAL",
    name: "연차",
    isAnnual: true,
    paid: true,
    allowHalfDay: true,
    maxDaysPerRequest: 30,
  },
  {
    code: "SICK",
    name: "병가",
    isAnnual: false,
    paid: true,
    allowHalfDay: true,
    maxDaysPerRequest: 30,
  },
  {
    code: "FAMILY",
    name: "경조사 휴가",
    isAnnual: false,
    paid: true,
    allowHalfDay: false,
    maxDaysPerRequest: 10,
  },
  {
    code: "OFFICIAL",
    name: "공가",
    isAnnual: false,
    paid: true,
    allowHalfDay: true,
    maxDaysPerRequest: 14,
  },
] as const;

export async function ensureDefaultLeaveTypes(tx: Tx) {
  await requireAttendanceSubscription(tx);
  if (!(await hasPermission(tx, "hr.all"))) {
    throw new AttendanceError(
      "FORBIDDEN",
      "전사 범위 HR 담당자만 기본 휴가 유형을 초기화할 수 있습니다.",
    );
  }
  await tx
    .insert(attendanceLeaveTypes)
    .values(
      DEFAULT_LEAVE_TYPES.map((t) => ({
        code: t.code,
        name: t.name,
        isAnnual: t.isAnnual,
        paid: t.paid,
        allowHalfDay: t.allowHalfDay,
        maxDaysPerRequest: t.maxDaysPerRequest,
        active: true,
      })),
    )
    .onConflictDoNothing();
}

export async function listLeaveTypes(tx: Tx, includeInactive = false) {
  await requireAttendanceSubscription(tx);
  if (!(await canReadMeta(tx))) {
    throw new AttendanceError("FORBIDDEN", "휴가 유형을 조회할 권한이 없습니다.");
  }
  if (includeInactive) {
    return tx
      .select()
      .from(attendanceLeaveTypes)
      .orderBy(desc(attendanceLeaveTypes.isAnnual), attendanceLeaveTypes.code);
  }
  return tx
    .select()
    .from(attendanceLeaveTypes)
    .where(eq(attendanceLeaveTypes.active, true))
    .orderBy(desc(attendanceLeaveTypes.isAnnual), attendanceLeaveTypes.code);
}

export type CreateLeaveTypeInput = {
  code: string;
  name: string;
  isAnnual?: boolean;
  paid?: boolean;
  allowHalfDay?: boolean;
  maxDaysPerRequest?: number | null;
};

export async function createLeaveType(tx: Tx, input: CreateLeaveTypeInput) {
  await requireAttendanceSubscription(tx);
  if (!(await hasPermission(tx, "hr.all"))) {
    throw new AttendanceError("FORBIDDEN", "전사 범위 HR 담당자만 휴가 유형을 등록할 수 있습니다.");
  }
  const code = assertCleanText(input.code, "휴가 코드", 1, 40).toUpperCase();
  if (!/^[A-Z0-9_-]+$/.test(code)) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "휴가 코드는 영문 대문자·숫자·하이픈(-)·밑줄(_)만 사용할 수 있습니다.",
    );
  }
  const name = assertCleanText(input.name, "휴가 이름", 1, 80);
  const maxDays = input.maxDaysPerRequest ?? null;
  if (maxDays !== null && (!Number.isInteger(maxDays) || maxDays < 1 || maxDays > 365)) {
    throw new AttendanceError("INVALID_INPUT", "1회 최대 신청 일수는 1~365일 사이여야 합니다.");
  }
  try {
    const [created] = await tx
      .insert(attendanceLeaveTypes)
      .values({
        code,
        name,
        isAnnual: Boolean(input.isAnnual),
        paid: input.paid ?? true,
        allowHalfDay: input.allowHalfDay ?? true,
        maxDaysPerRequest: maxDays,
      })
      .returning();

    await recordAudit(tx, {
      action: "attendance.leave_type.create",
      targetType: "attendance_leave_type",
      targetId: created.id,
      detail: { code, name, isAnnual: created.isAnnual, paid: created.paid },
    });
    return created;
  } catch (error) {
    if (parsePgErrorCode(error) === "23505") {
      throw new AttendanceError("CONFLICT", `이미 존재하는 휴가 코드(${code})입니다.`);
    }
    throw error;
  }
}

export async function toggleLeaveType(tx: Tx, leaveTypeId: string, active: boolean) {
  await requireAttendanceSubscription(tx);
  if (!(await hasPermission(tx, "hr.all"))) {
    throw new AttendanceError("FORBIDDEN", "전사 범위 HR 담당자만 휴가 유형을 변경할 수 있습니다.");
  }
  if (!UUID_RE.test(leaveTypeId)) {
    throw new AttendanceError("INVALID_INPUT", "휴가 유형 ID 형식이 올바르지 않습니다.");
  }
  const [updated] = await tx
    .update(attendanceLeaveTypes)
    .set({ active, updatedAt: new Date() })
    .where(eq(attendanceLeaveTypes.id, leaveTypeId))
    .returning();
  if (!updated) throw new AttendanceError("NOT_FOUND", "휴가 유형을 찾을 수 없습니다.");

  await recordAudit(tx, {
    action: "attendance.leave_type.toggle",
    targetType: "attendance_leave_type",
    targetId: updated.id,
    detail: { code: updated.code, active },
  });
  return updated;
}

export async function syncEmployeeAnnualLeave(
  tx: Tx,
  employeeId: string,
  asOfDate?: string,
): Promise<{ insertedCount: number; totalTenthsAdded: number }> {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(employeeId)) {
    throw new AttendanceError("INVALID_INPUT", "사원 ID 형식이 올바르지 않습니다.");
  }
  if (!(await isHrForEmployee(tx, employeeId))) {
    throw new AttendanceError("FORBIDDEN", "해당 사원의 연차를 부여할 HR 권한이 없습니다.");
  }
  const asOf = asOfDate ?? (await appToday(tx));
  assertDateInRange(asOf, "기준일");

  const [emp] = await tx
    .select({ id: employees.id, hireDate: employees.hireDate, registered: employees.registered })
    .from(employees)
    .where(eq(employees.id, employeeId))
    .limit(1);
  if (!emp || !emp.registered) {
    throw new AttendanceError("NOT_FOUND", "확정된 사원 정보를 찾을 수 없습니다.");
  }

  const settings = await getAttendanceSettings(tx);
  const plans = computeStatutoryLeaveGrants({
    hireDate: emp.hireDate,
    asOfDate: asOf,
    basis: settings.annualLeaveBasis,
  });
  if (plans.length === 0) return { insertedCount: 0, totalTenthsAdded: 0 };

  await lockAttendanceEmployee(tx, employeeId);
  const actor = await currentActor(tx);
  const createdBy = actor?.kind === "user" ? actor.userId : null;

  const inserted = await tx
    .insert(attendanceLeaveGrants)
    .values(
      plans.map((p) => ({
        employeeId,
        grantKey: p.grantKey,
        grantKind: p.grantKind,
        grantedTenths: p.grantedTenths,
        effectiveFrom: p.effectiveFrom,
        expiresOn: p.expiresOn,
        basis: p.basis,
        note: p.note,
        createdBy,
      })),
    )
    .onConflictDoNothing()
    .returning({
      id: attendanceLeaveGrants.id,
      grantedTenths: attendanceLeaveGrants.grantedTenths,
    });

  if (inserted.length > 0) {
    const totalTenthsAdded = inserted.reduce((acc, row) => acc + row.grantedTenths, 0);
    await recordAudit(tx, {
      action: "attendance.leave.grant_sync",
      targetType: "attendance_leave_grant",
      targetId: inserted[0].id,
      detail: {
        employeeId,
        asOfDate: asOf,
        basis: settings.annualLeaveBasis,
        insertedCount: inserted.length,
        totalTenthsAdded,
      },
    });
    return { insertedCount: inserted.length, totalTenthsAdded };
  }
  return { insertedCount: 0, totalTenthsAdded: 0 };
}

export async function syncAllAnnualLeave(tx: Tx, asOfDate?: string) {
  await requireAttendanceSubscription(tx);
  if (!(await hasPermission(tx, "hr.all"))) {
    throw new AttendanceError(
      "FORBIDDEN",
      "전사 범위 HR 담당자만 전사 연차를 일괄 동기화할 수 있습니다.",
    );
  }
  const asOf = asOfDate ?? (await appToday(tx));
  assertDateInRange(asOf, "기준일");

  const activeEmps = await tx.execute<{ id: string }>(sql`
    select e.id
    from public.employees e
    join public.app_emp_state(public.app_tenant_id(), ${asOf}::date) s
      on s.employee_id = e.id and s.dimension = 'status' and s.text_value in ('active', 'leave')
    where e.registered
    order by e.id
  `);
  let totalInserted = 0;
  let employeesUpdated = 0;
  for (const row of activeEmps.rows) {
    const r = await syncEmployeeAnnualLeave(tx, row.id, asOf);
    if (r.insertedCount > 0) {
      totalInserted += r.insertedCount;
      employeesUpdated++;
    }
  }
  return {
    asOfDate: asOf,
    scannedEmployees: activeEmps.rows.length,
    employeesUpdated,
    totalInserted,
  };
}

export type AdjustAnnualLeaveInput = {
  employeeId: string;
  deltaTenths: number;
  effectiveFrom: string;
  expiresOn: string;
  note: string;
};

export async function adjustAnnualLeave(tx: Tx, input: AdjustAnnualLeaveInput) {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(input.employeeId)) {
    throw new AttendanceError("INVALID_INPUT", "사원 ID 형식이 올바르지 않습니다.");
  }
  if (!(await isHrForEmployee(tx, input.employeeId))) {
    throw new AttendanceError("FORBIDDEN", "해당 사원의 연차를 조정할 HR 권한이 없습니다.");
  }
  if (
    !Number.isInteger(input.deltaTenths) ||
    input.deltaTenths === 0 ||
    input.deltaTenths < -3650 ||
    input.deltaTenths > 3650 ||
    input.deltaTenths % 5 !== 0
  ) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "조정 일수는 0.5일 단위로 -365~+365일(0 제외) 범위여야 합니다.",
    );
  }
  assertDateInRange(input.effectiveFrom, "효력 시작일");
  assertDateInRange(input.expiresOn, "소멸일");
  if (input.expiresOn < input.effectiveFrom) {
    throw new AttendanceError("INVALID_INPUT", "소멸일은 효력 시작일 이후여야 합니다.");
  }
  const note = assertCleanText(input.note, "조정 사유", 2, 200);

  await lockAttendanceEmployee(tx, input.employeeId);
  const actor = await currentActor(tx);
  const [created] = await tx
    .insert(attendanceLeaveGrants)
    .values({
      employeeId: input.employeeId,
      grantKey: `manual:${randomUUID()}`,
      grantKind: "manual_adjust",
      grantedTenths: input.deltaTenths,
      effectiveFrom: input.effectiveFrom,
      expiresOn: input.expiresOn,
      basis: "manual",
      note,
      createdBy: actor?.kind === "user" ? actor.userId : null,
    })
    .returning();

  await recordAudit(tx, {
    action: "attendance.leave.grant_adjust",
    targetType: "attendance_leave_grant",
    targetId: created.id,
    detail: {
      employeeId: input.employeeId,
      deltaTenths: input.deltaTenths,
      effectiveFrom: input.effectiveFrom,
      expiresOn: input.expiresOn,
      note,
    },
  });
  return created;
}

async function computeBalanceLocked(
  tx: Tx,
  employeeId: string,
  asOfDate: string,
  excludeRequestId?: string,
): Promise<LeaveBalanceSummary> {
  const grants = await tx
    .select({
      grantedTenths: attendanceLeaveGrants.grantedTenths,
      effectiveFrom: attendanceLeaveGrants.effectiveFrom,
      expiresOn: attendanceLeaveGrants.expiresOn,
    })
    .from(attendanceLeaveGrants)
    .where(eq(attendanceLeaveGrants.employeeId, employeeId));

  const annualReqRows = await tx
    .select({
      id: attendanceLeaveRequests.id,
      startDate: attendanceLeaveRequests.startDate,
      daysTenths: attendanceLeaveRequests.daysTenths,
      status: attendanceLeaveRequests.status,
    })
    .from(attendanceLeaveRequests)
    .innerJoin(
      attendanceLeaveTypes,
      eq(attendanceLeaveTypes.id, attendanceLeaveRequests.leaveTypeId),
    )
    .where(
      and(
        eq(attendanceLeaveRequests.employeeId, employeeId),
        eq(attendanceLeaveTypes.isAnnual, true),
        inArray(attendanceLeaveRequests.status, ["pending", "approved"]),
      ),
    );

  const filtered = excludeRequestId
    ? annualReqRows.filter((r) => r.id !== excludeRequestId)
    : annualReqRows;

  return summarizeLeaveBalance({
    asOfDate,
    grants,
    annualRequests: filtered,
  });
}

export async function getEmployeeLeaveBalance(
  tx: Tx,
  employeeId: string,
  asOfDate?: string,
): Promise<LeaveBalanceSummary> {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(employeeId)) {
    throw new AttendanceError("INVALID_INPUT", "사원 ID 형식이 올바르지 않습니다.");
  }
  const asOf = asOfDate ?? (await appToday(tx));
  assertDateInRange(asOf, "기준일");
  return computeBalanceLocked(tx, employeeId, asOf);
}

export type RequestLeaveInput = {
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  unit?: LeaveUnit;
  reason: string;
};

export async function requestLeave(tx: Tx, input: RequestLeaveInput) {
  await requireAttendanceSubscription(tx);
  const actor = await currentActor(tx);
  const employeeId = await currentSelfEmployeeId(tx);
  if (!actor || actor.kind !== "user" || !employeeId) {
    throw new AttendanceError(
      "FORBIDDEN",
      "사원 정보와 연결된 재직 계정만 휴가를 신청할 수 있습니다.",
    );
  }
  if (!UUID_RE.test(input.leaveTypeId)) {
    throw new AttendanceError("INVALID_INPUT", "휴가 유형 ID 형식이 올바르지 않습니다.");
  }
  assertDateInRange(input.startDate, "시작일");
  assertDateInRange(input.endDate, "종료일");
  if (input.endDate < input.startDate) {
    throw new AttendanceError("INVALID_INPUT", "종료일은 시작일 이후여야 합니다.");
  }
  const unit: LeaveUnit = input.unit ?? "day";
  if (unit !== "day" && unit !== "half_am" && unit !== "half_pm") {
    throw new AttendanceError("INVALID_INPUT", "지원하지 않는 휴가 단위입니다.");
  }
  if (unit !== "day" && input.startDate !== input.endDate) {
    throw new AttendanceError("INVALID_INPUT", "반차는 시작일과 종료일이 같아야 합니다.");
  }
  const reason = assertCleanText(input.reason, "휴가 사유", 2, 300);

  if (!(await isEmployedActiveOn(tx, employeeId, input.startDate))) {
    throw new AttendanceError(
      "FORBIDDEN",
      "신청 시작일 기준 재직 중인 사원만 휴가를 신청할 수 있습니다.",
    );
  }

  const [leaveType] = await tx
    .select()
    .from(attendanceLeaveTypes)
    .where(eq(attendanceLeaveTypes.id, input.leaveTypeId))
    .limit(1);
  if (!leaveType || !leaveType.active) {
    throw new AttendanceError("NOT_FOUND", "사용 가능한 휴가 유형을 찾을 수 없습니다.");
  }
  if (unit !== "day" && !leaveType.allowHalfDay) {
    throw new AttendanceError(
      "INVALID_INPUT",
      `${leaveType.name} 유형은 반차 신청을 지원하지 않습니다.`,
    );
  }

  const workType = await effectiveWorkTypeForDate(tx, employeeId, input.startDate);
  const daysTenths = calculateLeaveDaysTenths({
    startDate: input.startDate,
    endDate: input.endDate,
    unit,
    workDays: workType?.workDays ?? [1, 2, 3, 4, 5],
  });
  if (daysTenths <= 0) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "선택한 기간에 소정근로일이 포함되어 있지 않습니다.",
    );
  }
  if (leaveType.maxDaysPerRequest !== null && daysTenths > leaveType.maxDaysPerRequest * 10) {
    throw new AttendanceError(
      "INVALID_INPUT",
      `${leaveType.name}은(는) 1회 최대 ${leaveType.maxDaysPerRequest}일까지 신청할 수 있습니다.`,
    );
  }

  // 동시 신청·잔여 연차 초과·중복 기간 경합을 사원 단위 자문 잠금으로 직렬화한다.
  await lockAttendanceEmployee(tx, employeeId);

  const overlapping = await tx
    .select({
      id: attendanceLeaveRequests.id,
      unit: attendanceLeaveRequests.unit,
      startDate: attendanceLeaveRequests.startDate,
      endDate: attendanceLeaveRequests.endDate,
    })
    .from(attendanceLeaveRequests)
    .where(
      and(
        eq(attendanceLeaveRequests.employeeId, employeeId),
        inArray(attendanceLeaveRequests.status, ["pending", "approved"]),
        lte(attendanceLeaveRequests.startDate, input.endDate),
        gte(attendanceLeaveRequests.endDate, input.startDate),
      ),
    );
  const conflict = overlapping.some((o) => {
    if (unit === "day" || o.unit === "day") return true;
    return o.unit === unit;
  });
  if (conflict) {
    throw new AttendanceError("CONFLICT", "이미 신청되었거나 승인된 휴가 기간과 겹칩니다.");
  }

  if (leaveType.isAnnual) {
    const balance = await computeBalanceLocked(tx, employeeId, input.startDate);
    if (balance.remainingTenths < daysTenths) {
      throw new AttendanceError(
        "CONFLICT",
        `잔여 연차(${balance.remainingTenths / 10}일)가 신청 일수(${daysTenths / 10}일)보다 부족합니다.`,
      );
    }
  }

  const [created] = await tx
    .insert(attendanceLeaveRequests)
    .values({
      employeeId,
      leaveTypeId: leaveType.id,
      startDate: input.startDate,
      endDate: input.endDate,
      unit,
      daysTenths,
      reason,
      status: "pending",
      requestedBy: actor.userId,
    })
    .returning();

  await recordAudit(tx, {
    action: "attendance.leave.request",
    targetType: "attendance_leave_request",
    targetId: created.id,
    detail: {
      employeeId,
      leaveTypeCode: leaveType.code,
      startDate: input.startDate,
      endDate: input.endDate,
      unit,
      daysTenths,
    },
  });
  return created;
}

export async function cancelLeaveRequest(tx: Tx, requestId: string) {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(requestId)) {
    throw new AttendanceError("INVALID_INPUT", "휴가 신청 ID 형식이 올바르지 않습니다.");
  }
  const actor = await currentActor(tx);
  if (!actor) throw new AttendanceError("FORBIDDEN", "로그인이 필요합니다.");

  const [req] = await tx
    .select()
    .from(attendanceLeaveRequests)
    .where(eq(attendanceLeaveRequests.id, requestId))
    .limit(1);
  if (!req) throw new AttendanceError("NOT_FOUND", "휴가 신청을 찾을 수 없습니다.");

  await lockAttendanceEmployee(tx, req.employeeId);
  const [fresh] = await tx
    .select()
    .from(attendanceLeaveRequests)
    .where(eq(attendanceLeaveRequests.id, requestId))
    .limit(1);
  if (!fresh || (fresh.status !== "pending" && fresh.status !== "approved")) {
    throw new AttendanceError("CONFLICT", "대기 중이거나 승인된 휴가만 취소할 수 있습니다.");
  }

  const isHr = await isHrForEmployee(tx, fresh.employeeId);
  const isOwner = actor.kind === "user" && fresh.requestedBy === actor.userId;
  const today = await appToday(tx);
  if (fresh.status === "pending") {
    if (!isOwner && !isHr) {
      throw new AttendanceError("FORBIDDEN", "본인 또는 관할 HR 담당자만 취소할 수 있습니다.");
    }
  } else {
    // approved 건은 HR 또는 시작일 전 본인만 취소 가능
    if (!isHr && !(isOwner && fresh.startDate > today)) {
      throw new AttendanceError(
        "FORBIDDEN",
        "이미 시작된 승인 휴가는 HR 담당자만 취소할 수 있습니다.",
      );
    }
  }

  const [updated] = await tx
    .update(attendanceLeaveRequests)
    .set({
      status: "cancelled",
      decidedBy: null,
      decidedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(attendanceLeaveRequests.id, fresh.id))
    .returning();

  await recordAudit(tx, {
    action: "attendance.leave.cancel",
    targetType: "attendance_leave_request",
    targetId: updated.id,
    detail: {
      employeeId: fresh.employeeId,
      previousStatus: fresh.status,
      previousDecidedBy: fresh.decidedBy,
      startDate: fresh.startDate,
      endDate: fresh.endDate,
    },
  });
  return updated;
}

export async function decideLeaveRequest(
  tx: Tx,
  input: { requestId: string; decision: "approved" | "rejected"; note?: string | null },
) {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(input.requestId)) {
    throw new AttendanceError("INVALID_INPUT", "휴가 신청 ID 형식이 올바르지 않습니다.");
  }
  const actor = await currentActor(tx);
  if (!actor || actor.kind !== "user") {
    throw new AttendanceError("FORBIDDEN", "승인·반려 권한이 없습니다.");
  }
  const note = input.note ? assertCleanText(input.note, "처리 의견", 1, 300) : null;

  const [initial] = await tx
    .select()
    .from(attendanceLeaveRequests)
    .where(eq(attendanceLeaveRequests.id, input.requestId))
    .limit(1);
  if (!initial) throw new AttendanceError("NOT_FOUND", "휴가 신청을 찾을 수 없습니다.");

  await lockAttendanceEmployee(tx, initial.employeeId);
  const [req] = await tx
    .select()
    .from(attendanceLeaveRequests)
    .where(eq(attendanceLeaveRequests.id, input.requestId))
    .limit(1);
  if (!req || req.status !== "pending") {
    throw new AttendanceError("CONFLICT", "이미 처리되었거나 취소된 휴가 신청입니다.");
  }
  if (req.requestedBy === actor.userId) {
    throw new AttendanceError("FORBIDDEN", "본인이 신청한 휴가는 직접 승인·반려할 수 없습니다.");
  }
  const canApprove =
    (await isHrForEmployee(tx, req.employeeId)) || (await isLeaderForEmployee(tx, req.employeeId));
  if (!canApprove) {
    throw new AttendanceError("FORBIDDEN", "해당 사원의 휴가를 승인·반려할 권한이 없습니다.");
  }

  if (input.decision === "approved") {
    const [leaveType] = await tx
      .select({ isAnnual: attendanceLeaveTypes.isAnnual })
      .from(attendanceLeaveTypes)
      .where(eq(attendanceLeaveTypes.id, req.leaveTypeId))
      .limit(1);
    if (leaveType?.isAnnual) {
      const bal = await computeBalanceLocked(tx, req.employeeId, req.startDate, req.id);
      if (bal.remainingTenths < req.daysTenths) {
        throw new AttendanceError(
          "CONFLICT",
          `승인 시점 잔여 연차(${bal.remainingTenths / 10}일)가 신청 일수(${req.daysTenths / 10}일)보다 부족합니다.`,
        );
      }
    }
  }

  const [updated] = await tx
    .update(attendanceLeaveRequests)
    .set({
      status: input.decision,
      decidedBy: actor.userId,
      decidedAt: new Date(),
      decisionNote: note,
      updatedAt: new Date(),
    })
    .where(
      and(eq(attendanceLeaveRequests.id, req.id), eq(attendanceLeaveRequests.status, "pending")),
    )
    .returning();
  if (!updated) {
    throw new AttendanceError("CONFLICT", "이미 처리되었거나 취소된 휴가 신청입니다.");
  }

  await recordAudit(tx, {
    action: input.decision === "approved" ? "attendance.leave.approve" : "attendance.leave.reject",
    targetType: "attendance_leave_request",
    targetId: updated.id,
    detail: {
      employeeId: updated.employeeId,
      startDate: updated.startDate,
      endDate: updated.endDate,
      daysTenths: updated.daysTenths,
      decision: input.decision,
      note,
    },
  });
  return updated;
}

export async function getMyLeaveOverview(tx: Tx, asOfDate?: string) {
  await requireAttendanceSubscription(tx);
  const asOf = asOfDate ?? (await appToday(tx));
  assertDateInRange(asOf, "기준일");
  const employeeId = await currentSelfEmployeeId(tx);
  const types = await listLeaveTypes(tx, false);
  const settings = await getAttendanceSettings(tx);

  if (!employeeId) {
    return {
      linkedEmployeeId: null,
      asOfDate: asOf,
      annualLeaveBasis: settings.annualLeaveBasis,
      leaveTypes: types,
      balance: null,
      grants: [],
      myRequests: [],
    };
  }

  const balance = await computeBalanceLocked(tx, employeeId, asOf);
  const grants = await tx
    .select()
    .from(attendanceLeaveGrants)
    .where(eq(attendanceLeaveGrants.employeeId, employeeId))
    .orderBy(desc(attendanceLeaveGrants.effectiveFrom))
    .limit(50);

  const myRequests = await tx
    .select({
      request: attendanceLeaveRequests,
      leaveTypeName: attendanceLeaveTypes.name,
      leaveTypeCode: attendanceLeaveTypes.code,
      isAnnual: attendanceLeaveTypes.isAnnual,
    })
    .from(attendanceLeaveRequests)
    .innerJoin(
      attendanceLeaveTypes,
      eq(attendanceLeaveTypes.id, attendanceLeaveRequests.leaveTypeId),
    )
    .where(eq(attendanceLeaveRequests.employeeId, employeeId))
    .orderBy(desc(attendanceLeaveRequests.createdAt))
    .limit(50);

  return {
    linkedEmployeeId: employeeId,
    asOfDate: asOf,
    annualLeaveBasis: settings.annualLeaveBasis,
    leaveTypes: types,
    balance,
    grants,
    myRequests,
  };
}

export async function listLeaveRequests(
  tx: Tx,
  opts: { scope?: "mine" | "pending_approvals" | "all" } = {},
) {
  await requireAttendanceSubscription(tx);
  const actor = await currentActor(tx);
  const selfEmployeeId = await currentSelfEmployeeId(tx);
  const mode = opts.scope ?? "all";

  if (mode === "mine") {
    if (!selfEmployeeId) return [];
    return tx
      .select({
        request: attendanceLeaveRequests,
        empNo: employees.empNo,
        employeeName: employees.name,
        leaveTypeName: attendanceLeaveTypes.name,
      })
      .from(attendanceLeaveRequests)
      .innerJoin(employees, eq(employees.id, attendanceLeaveRequests.employeeId))
      .innerJoin(
        attendanceLeaveTypes,
        eq(attendanceLeaveTypes.id, attendanceLeaveRequests.leaveTypeId),
      )
      .where(eq(attendanceLeaveRequests.employeeId, selfEmployeeId))
      .orderBy(desc(attendanceLeaveRequests.createdAt))
      .limit(100);
  }

  if (mode === "pending_approvals") {
    const conds = [eq(attendanceLeaveRequests.status, "pending")];
    if (actor?.kind === "user") {
      conds.push(ne(attendanceLeaveRequests.requestedBy, actor.userId));
    }
    const rows = await tx
      .select({
        request: attendanceLeaveRequests,
        empNo: employees.empNo,
        employeeName: employees.name,
        leaveTypeName: attendanceLeaveTypes.name,
      })
      .from(attendanceLeaveRequests)
      .innerJoin(employees, eq(employees.id, attendanceLeaveRequests.employeeId))
      .innerJoin(
        attendanceLeaveTypes,
        eq(attendanceLeaveTypes.id, attendanceLeaveRequests.leaveTypeId),
      )
      .where(and(...conds))
      .orderBy(desc(attendanceLeaveRequests.createdAt))
      .limit(100);

    const out: typeof rows = [];
    for (const row of rows) {
      if (
        (await isHrForEmployee(tx, row.request.employeeId)) ||
        (await isLeaderForEmployee(tx, row.request.employeeId))
      ) {
        out.push(row);
      }
    }
    return out;
  }

  return tx
    .select({
      request: attendanceLeaveRequests,
      empNo: employees.empNo,
      employeeName: employees.name,
      leaveTypeName: attendanceLeaveTypes.name,
    })
    .from(attendanceLeaveRequests)
    .innerJoin(employees, eq(employees.id, attendanceLeaveRequests.employeeId))
    .innerJoin(
      attendanceLeaveTypes,
      eq(attendanceLeaveTypes.id, attendanceLeaveRequests.leaveTypeId),
    )
    .orderBy(desc(attendanceLeaveRequests.createdAt))
    .limit(100);
}
