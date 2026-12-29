import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { attendanceLocationEnabled } from "@/config/env";
import type { Tx } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { currentActor, hasPermission, recordAudit } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { employees } from "@/modules/core-hr/schema";
import {
  calculateWorkBreakdown,
  isValidCidr,
  localDateInTimezone,
  type WorkTypeRule,
} from "./calc";
import {
  assertCleanText,
  currentSelfEmployeeId,
  dayBefore,
  isEmployedActiveOn,
  isHrForEmployee,
  isLeaderForEmployee,
  lockAttendanceEmployee,
  parsePgErrorCode,
  requireAttendanceSubscription,
  UUID_RE,
} from "./common";
import { AttendanceError } from "./errors";
import { formatMinuteOfDay, PLACE_RULE_LABELS } from "./labels";
import {
  type ClockContext,
  type ClockStep,
  effectivePlaceRule,
  evaluatePlace,
  myLocationConsent,
  type PlaceResult,
} from "./place-check";
import { loadPunctuality, settlementSummary } from "./punctuality";
import {
  type AllowedLocation,
  attendanceCorrectionRequests,
  attendancePlaceAssignments,
  attendancePlaceChecks,
  attendanceRecords,
  attendanceSettings,
  attendanceWorkAssignments,
  attendanceWorkTypes,
  type PlaceRule,
} from "./schema";

export { lockAttendanceEmployee, requireAttendanceSubscription } from "./common";
export type { ClockContext } from "./place-check";

async function canReadMeta(tx: Tx): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_attendance_can_read_meta() as ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

export type AttendanceSettingsDto = {
  weekStartDay: number;
  ipRestrictionEnabled: boolean;
  allowedCidrs: string[];
  locationRestrictionEnabled: boolean;
  allowedLocations: AllowedLocation[];
  annualLeaveBasis: "hire_date" | "fiscal_year";
  defaultPlaceRule: PlaceRule;
};

const DEFAULT_SETTINGS: AttendanceSettingsDto = {
  weekStartDay: 1,
  ipRestrictionEnabled: false,
  allowedCidrs: [],
  locationRestrictionEnabled: false,
  allowedLocations: [],
  annualLeaveBasis: "hire_date",
  defaultPlaceRule: "remote",
};

export async function getAttendanceSettings(tx: Tx): Promise<AttendanceSettingsDto> {
  await requireAttendanceSubscription(tx);
  if (!(await canReadMeta(tx))) {
    throw new AttendanceError("FORBIDDEN", "근태 설정을 조회할 권한이 없습니다.");
  }
  const [row] = await tx.select().from(attendanceSettings).limit(1);
  if (!row) return { ...DEFAULT_SETTINGS, allowedCidrs: [], allowedLocations: [] };
  return {
    weekStartDay: row.weekStartDay,
    ipRestrictionEnabled: row.ipRestrictionEnabled,
    allowedCidrs: [...row.allowedCidrs],
    locationRestrictionEnabled: row.locationRestrictionEnabled,
    allowedLocations: Array.isArray(row.allowedLocations) ? row.allowedLocations : [],
    annualLeaveBasis: row.annualLeaveBasis === "fiscal_year" ? "fiscal_year" : "hire_date",
    defaultPlaceRule: row.defaultPlaceRule,
  };
}

export async function lockPlaceSettings(tx: Tx) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(public.app_tenant_id()::text || ':attendance-place-settings', 0))`,
  );
}

export type UpdateSettingsInput = {
  weekStartDay: number;
  ipRestrictionEnabled: boolean;
  allowedCidrs: string[];
  locationRestrictionEnabled: boolean;
  allowedLocations: Array<{
    id?: string;
    name: string;
    lat: number;
    lng: number;
    radiusMeters: number;
  }>;
  annualLeaveBasis?: "hire_date" | "fiscal_year";
  defaultPlaceRule: PlaceRule;
};

export async function updateAttendanceSettings(
  tx: Tx,
  input: UpdateSettingsInput,
): Promise<AttendanceSettingsDto> {
  await requireAttendanceSubscription(tx);
  if (!(await hasPermission(tx, "hr.all"))) {
    throw new AttendanceError("FORBIDDEN", "전사 범위 HR 담당자만 근태 설정을 변경할 수 있습니다.");
  }
  if (!Number.isInteger(input.weekStartDay) || input.weekStartDay < 0 || input.weekStartDay > 6) {
    throw new AttendanceError("INVALID_INPUT", "주 시작 요일은 일(0)~토(6) 범위여야 합니다.");
  }
  const cidrs = [...new Set(input.allowedCidrs.map((c) => c.trim()).filter(Boolean))];
  if (cidrs.length > 30) {
    throw new AttendanceError("INVALID_INPUT", "허용 IP/CIDR는 최대 30개까지 등록할 수 있습니다.");
  }
  for (const cidr of cidrs) {
    if (!isValidCidr(cidr)) {
      throw new AttendanceError("INVALID_INPUT", `올바른 IP/CIDR 형식이 아닙니다: ${cidr}`);
    }
  }
  if (input.ipRestrictionEnabled && cidrs.length === 0) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "IP 제한을 켜려면 허용 IP/CIDR를 1개 이상 등록해야 합니다.",
    );
  }
  if (input.allowedLocations.length > 20) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "허용 사업장 위치는 최대 20개까지 등록할 수 있습니다.",
    );
  }
  const locations: AllowedLocation[] = input.allowedLocations.map((loc) => {
    if (!loc || typeof loc !== "object" || typeof loc.name !== "string") {
      throw new AttendanceError("INVALID_INPUT", "사업장 위치 항목 형식이 올바르지 않습니다.");
    }
    const name = assertCleanText(loc.name, "사업장 이름", 1, 60);
    if (!Number.isFinite(loc.lat) || loc.lat < -90 || loc.lat > 90) {
      throw new AttendanceError("INVALID_INPUT", "위도는 -90~90 범위여야 합니다.");
    }
    if (!Number.isFinite(loc.lng) || loc.lng < -180 || loc.lng > 180) {
      throw new AttendanceError("INVALID_INPUT", "경도는 -180~180 범위여야 합니다.");
    }
    if (!Number.isFinite(loc.radiusMeters) || loc.radiusMeters < 20 || loc.radiusMeters > 5000) {
      throw new AttendanceError("INVALID_INPUT", "허용 반경은 20~5,000m 범위여야 합니다.");
    }
    return {
      id: loc.id && UUID_RE.test(loc.id) ? loc.id : randomUUID(),
      name,
      lat: Number(loc.lat.toFixed(6)),
      lng: Number(loc.lng.toFixed(6)),
      radiusMeters: Math.round(loc.radiusMeters),
    };
  });
  if (input.locationRestrictionEnabled && locations.length === 0) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "위치 제한을 켜려면 허용 사업장 위치를 1곳 이상 등록해야 합니다.",
    );
  }
  if (input.locationRestrictionEnabled && !attendanceLocationEnabled()) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "이 서비스는 아직 위치 확인을 제공하지 않습니다. 사내 네트워크 확인을 사용해 주세요.",
    );
  }
  const defaultPlaceRule = input.defaultPlaceRule;
  if (!Object.hasOwn(PLACE_RULE_LABELS, defaultPlaceRule)) {
    throw new AttendanceError("INVALID_INPUT", "회사 기본 체크 장소 규칙을 확인해 주세요.");
  }
  // 배정과 설정이 동시에 바뀌어 확인 방법 없는 출근 전용 사원이 생기지 않게 회사 단위로 줄을 세운다.
  await lockPlaceSettings(tx);
  if (!input.ipRestrictionEnabled && !input.locationRestrictionEnabled) {
    if (defaultPlaceRule !== "remote") {
      throw new AttendanceError(
        "INVALID_INPUT",
        "출근 전용·혼합 규칙을 쓰려면 사내 네트워크나 사업장 반경 확인을 하나 이상 켜야 합니다.",
      );
    }
    const today = localDateInTimezone(new Date(), (await getTenant(tx)).timezone);
    const [needed] = await tx
      .select({ id: attendancePlaceAssignments.id })
      .from(attendancePlaceAssignments)
      .where(
        and(
          ne(attendancePlaceAssignments.rule, "remote"),
          or(
            isNull(attendancePlaceAssignments.effectiveTo),
            gte(attendancePlaceAssignments.effectiveTo, today),
          ),
        ),
      )
      .limit(1);
    if (needed) {
      throw new AttendanceError(
        "CONFLICT",
        "출근 전용·혼합 규칙을 배정받은 사원이 있어 사업장 확인 방법을 모두 끌 수 없습니다.",
      );
    }
  }
  const basis = input.annualLeaveBasis ?? "hire_date";
  if (basis !== "hire_date" && basis !== "fiscal_year") {
    throw new AttendanceError(
      "INVALID_INPUT",
      "연차 산정 기준은 입사일 또는 회계연도만 허용합니다.",
    );
  }
  const actor = await currentActor(tx);
  const updatedBy = actor?.kind === "user" ? actor.userId : null;
  const now = new Date();
  await tx
    .insert(attendanceSettings)
    .values({
      weekStartDay: input.weekStartDay,
      ipRestrictionEnabled: input.ipRestrictionEnabled,
      allowedCidrs: cidrs,
      locationRestrictionEnabled: input.locationRestrictionEnabled,
      allowedLocations: locations,
      annualLeaveBasis: basis,
      defaultPlaceRule,
      updatedAt: now,
      updatedBy,
    })
    .onConflictDoUpdate({
      target: attendanceSettings.tenantId,
      set: {
        weekStartDay: input.weekStartDay,
        ipRestrictionEnabled: input.ipRestrictionEnabled,
        allowedCidrs: cidrs,
        locationRestrictionEnabled: input.locationRestrictionEnabled,
        allowedLocations: locations,
        annualLeaveBasis: basis,
        defaultPlaceRule,
        updatedAt: now,
        updatedBy,
      },
    });
  await recordAudit(tx, {
    action: "attendance.settings.update",
    targetType: "attendance_settings",
    detail: {
      weekStartDay: input.weekStartDay,
      ipRestrictionEnabled: input.ipRestrictionEnabled,
      cidrCount: cidrs.length,
      locationRestrictionEnabled: input.locationRestrictionEnabled,
      locationCount: locations.length,
      annualLeaveBasis: basis,
      defaultPlaceRule,
    },
  });
  return {
    weekStartDay: input.weekStartDay,
    ipRestrictionEnabled: input.ipRestrictionEnabled,
    allowedCidrs: cidrs,
    locationRestrictionEnabled: input.locationRestrictionEnabled,
    allowedLocations: locations,
    annualLeaveBasis: basis,
    defaultPlaceRule,
  };
}

export type CreateWorkTypeInput = {
  code: string;
  name: string;
  kind: "fixed" | "staggered" | "flexible" | "shift";
  workDays: number[];
  startMinute: number;
  endMinute: number;
  flexStartMin?: number | null;
  flexStartMax?: number | null;
  coreStartMinute?: number | null;
  coreEndMinute?: number | null;
  settlementWeeks?: number | null;
  autoBreakStatutory?: boolean;
  fixedBreakMinutes?: number;
};

export async function listWorkTypes(tx: Tx, includeInactive = false) {
  await requireAttendanceSubscription(tx);
  if (!(await canReadMeta(tx))) {
    throw new AttendanceError("FORBIDDEN", "근무 유형을 조회할 권한이 없습니다.");
  }
  const rows = await tx
    .select()
    .from(attendanceWorkTypes)
    .orderBy(desc(attendanceWorkTypes.active), attendanceWorkTypes.code);
  return includeInactive ? rows : rows.filter((r) => r.active);
}

export async function createWorkType(tx: Tx, input: CreateWorkTypeInput) {
  await requireAttendanceSubscription(tx);
  if (!(await hasPermission(tx, "hr.all"))) {
    throw new AttendanceError("FORBIDDEN", "전사 범위 HR 담당자만 근무 유형을 등록할 수 있습니다.");
  }
  const code = assertCleanText(input.code, "근무 유형 코드", 1, 40).toUpperCase();
  if (!/^[A-Z0-9_-]{1,40}$/.test(code)) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "근무 유형 코드는 영문 대문자·숫자·밑줄·하이픈만 사용할 수 있습니다.",
    );
  }
  const name = assertCleanText(input.name, "근무 유형 이름", 1, 80);
  if (!["fixed", "staggered", "flexible", "shift"].includes(input.kind)) {
    throw new AttendanceError("INVALID_INPUT", "지원하지 않는 근무 유형 종류입니다.");
  }
  const workDays = [...new Set(input.workDays)].sort((a, b) => a - b);
  if (
    workDays.length < 1 ||
    workDays.length > 7 ||
    workDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
  ) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "소정근로요일은 일(0)~토(6) 중 1개 이상 선택해야 합니다.",
    );
  }
  if (
    !Number.isInteger(input.startMinute) ||
    input.startMinute < 0 ||
    input.startMinute > 1439 ||
    !Number.isInteger(input.endMinute) ||
    input.endMinute <= input.startMinute ||
    input.endMinute > 2879 ||
    input.endMinute - input.startMinute > 1440
  ) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "기준 시작·종료 시각이 올바르지 않습니다(최대 24시간, 야간 교대는 익일 시각 허용).",
    );
  }
  if (input.kind !== "shift" && input.endMinute > 1440) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "자정을 넘는 익일 종료 시각은 교대근무(shift) 유형에서만 설정할 수 있습니다.",
    );
  }
  const flexStartMin = input.kind === "staggered" ? (input.flexStartMin ?? null) : null;
  const flexStartMax = input.kind === "staggered" ? (input.flexStartMax ?? null) : null;
  if (input.kind === "staggered") {
    if (
      flexStartMin === null ||
      flexStartMax === null ||
      !Number.isInteger(flexStartMin) ||
      !Number.isInteger(flexStartMax) ||
      flexStartMin < 0 ||
      flexStartMax > 1439 ||
      flexStartMax < flexStartMin
    ) {
      throw new AttendanceError(
        "INVALID_INPUT",
        "시차출퇴근 유형은 출근 가능 시작·마감 시각을 올바르게 입력해야 합니다.",
      );
    }
  }
  const coreStartMinute = input.kind === "flexible" ? (input.coreStartMinute ?? null) : null;
  const coreEndMinute = input.kind === "flexible" ? (input.coreEndMinute ?? null) : null;
  const settlementWeeks = input.kind === "flexible" ? (input.settlementWeeks ?? 4) : null;
  if (input.kind === "flexible") {
    if (
      (coreStartMinute === null) !== (coreEndMinute === null) ||
      (coreStartMinute !== null &&
        coreEndMinute !== null &&
        (!Number.isInteger(coreStartMinute) ||
          !Number.isInteger(coreEndMinute) ||
          coreStartMinute < 0 ||
          coreEndMinute > 1440 ||
          coreEndMinute <= coreStartMinute))
    ) {
      throw new AttendanceError("INVALID_INPUT", "코어타임 시작·종료 시각이 올바르지 않습니다.");
    }
    if (
      !Number.isInteger(settlementWeeks) ||
      (settlementWeeks ?? 0) < 1 ||
      (settlementWeeks ?? 0) > 4
    ) {
      throw new AttendanceError(
        "INVALID_INPUT",
        "선택적 근로시간제 정산 기간은 1~4주 범위여야 합니다.",
      );
    }
  }
  const fixedBreakMinutes = input.fixedBreakMinutes ?? 0;
  if (!Number.isInteger(fixedBreakMinutes) || fixedBreakMinutes < 0 || fixedBreakMinutes > 480) {
    throw new AttendanceError("INVALID_INPUT", "고정 휴게시간은 0~480분 범위여야 합니다.");
  }

  try {
    const [created] = await tx
      .insert(attendanceWorkTypes)
      .values({
        code,
        name,
        kind: input.kind,
        workDays,
        startMinute: input.startMinute,
        endMinute: input.endMinute,
        flexStartMin,
        flexStartMax,
        coreStartMinute,
        coreEndMinute,
        settlementWeeks,
        autoBreakStatutory: input.autoBreakStatutory ?? true,
        fixedBreakMinutes,
      })
      .returning();
    await recordAudit(tx, {
      action: "attendance.work_type.create",
      targetType: "attendance_work_type",
      targetId: created.id,
      detail: { code, name, kind: input.kind },
    });
    return created;
  } catch (error) {
    if (parsePgErrorCode(error) === "23505") {
      throw new AttendanceError("CONFLICT", `이미 같은 코드(${code})의 근무 유형이 있습니다.`);
    }
    throw error;
  }
}

export async function toggleWorkType(tx: Tx, workTypeId: string, active: boolean) {
  await requireAttendanceSubscription(tx);
  if (!(await hasPermission(tx, "hr.all"))) {
    throw new AttendanceError(
      "FORBIDDEN",
      "전사 범위 HR 담당자만 근무 유형 상태를 변경할 수 있습니다.",
    );
  }
  if (!UUID_RE.test(workTypeId)) {
    throw new AttendanceError("INVALID_INPUT", "유효하지 않은 근무 유형 ID입니다.");
  }
  const [updated] = await tx
    .update(attendanceWorkTypes)
    .set({ active, updatedAt: new Date() })
    .where(eq(attendanceWorkTypes.id, workTypeId))
    .returning();
  if (!updated) throw new AttendanceError("NOT_FOUND", "근무 유형을 찾을 수 없습니다.");
  await recordAudit(tx, {
    action: "attendance.work_type.toggle",
    targetType: "attendance_work_type",
    targetId: updated.id,
    detail: { code: updated.code, active },
  });
  return updated;
}

export async function assignWorkType(
  tx: Tx,
  input: {
    employeeId: string;
    workTypeId: string;
    effectiveFrom: string;
    startMinute?: number | null;
    note?: string | null;
  },
) {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(input.employeeId) || !UUID_RE.test(input.workTypeId)) {
    throw new AttendanceError("INVALID_INPUT", "사원 또는 근무 유형 ID 형식이 올바르지 않습니다.");
  }
  if (!isCalendarDate(input.effectiveFrom)) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "적용 시작일은 YYYY-MM-DD 형식의 유효한 날짜여야 합니다.",
    );
  }
  if (!(await isHrForEmployee(tx, input.employeeId))) {
    throw new AttendanceError("FORBIDDEN", "해당 사원의 근무 유형을 배정할 권한이 없습니다.");
  }
  const note = input.note?.trim() ? assertCleanText(input.note, "배정 메모", 1, 200) : null;

  await lockAttendanceEmployee(tx, input.employeeId);

  const [workType] = await tx
    .select()
    .from(attendanceWorkTypes)
    .where(and(eq(attendanceWorkTypes.id, input.workTypeId), eq(attendanceWorkTypes.active, true)))
    .limit(1);
  if (!workType) {
    throw new AttendanceError("NOT_FOUND", "사용 중인 근무 유형을 찾을 수 없습니다.");
  }

  // 시차출퇴근은 지각·조퇴 기준이 되는 본인 출근 시각을 함께 정한다(2-1e L5).
  let startMinute: number | null = null;
  if (workType.kind === "staggered") {
    startMinute = input.startMinute ?? workType.startMinute;
    if (
      !Number.isInteger(startMinute) ||
      startMinute < (workType.flexStartMin ?? 0) ||
      startMinute > (workType.flexStartMax ?? 1439)
    ) {
      throw new AttendanceError(
        "INVALID_INPUT",
        `시차 출근 시각은 ${formatMinuteOfDay(workType.flexStartMin ?? 0)}~${formatMinuteOfDay(workType.flexStartMax ?? 1439)} 사이로 정해 주세요.`,
      );
    }
  }

  const existing = await tx
    .select()
    .from(attendanceWorkAssignments)
    .where(eq(attendanceWorkAssignments.employeeId, input.employeeId))
    .orderBy(desc(attendanceWorkAssignments.effectiveFrom));

  if (existing.some((a) => a.effectiveFrom === input.effectiveFrom)) {
    throw new AttendanceError(
      "CONFLICT",
      `${input.effectiveFrom}에 이미 배정된 근무 유형이 있습니다.`,
    );
  }
  // 새 시작일보다 이른 기존 배정 중 열려 있거나 겹치는 구간을 전날로 마감
  const prevEnd = dayBefore(input.effectiveFrom);
  for (const row of existing) {
    if (
      row.effectiveFrom < input.effectiveFrom &&
      (!row.effectiveTo || row.effectiveTo >= input.effectiveFrom)
    ) {
      await tx
        .update(attendanceWorkAssignments)
        .set({ effectiveTo: prevEnd })
        .where(eq(attendanceWorkAssignments.id, row.id));
    }
  }
  // 새 시작일 이후 배정이 이미 있으면 그 전날을 종료일로 맞춤
  const nextAssignment = existing
    .filter((a) => a.effectiveFrom > input.effectiveFrom)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0];
  const effectiveTo = nextAssignment ? dayBefore(nextAssignment.effectiveFrom) : null;

  const actor = await currentActor(tx);
  const [created] = await tx
    .insert(attendanceWorkAssignments)
    .values({
      employeeId: input.employeeId,
      workTypeId: workType.id,
      effectiveFrom: input.effectiveFrom,
      effectiveTo,
      startMinute,
      note,
      createdBy: actor?.kind === "user" ? actor.userId : null,
    })
    .returning();

  await recordAudit(tx, {
    action: "attendance.assignment.set",
    targetType: "attendance_assignment",
    targetId: created.id,
    detail: {
      employeeId: input.employeeId,
      workTypeId: workType.id,
      workTypeCode: workType.code,
      effectiveFrom: input.effectiveFrom,
      effectiveTo,
      startMinute,
    },
  });
  return created;
}

export async function effectiveWorkTypeForDate(tx: Tx, employeeId: string, workDate: string) {
  return (await effectiveWorkAssignment(tx, employeeId, workDate))?.workType ?? null;
}

async function effectiveWorkAssignment(tx: Tx, employeeId: string, workDate: string) {
  const rows = await tx
    .select({
      assignment: attendanceWorkAssignments,
      workType: attendanceWorkTypes,
    })
    .from(attendanceWorkAssignments)
    .innerJoin(
      attendanceWorkTypes,
      eq(attendanceWorkTypes.id, attendanceWorkAssignments.workTypeId),
    )
    .where(
      and(
        eq(attendanceWorkAssignments.employeeId, employeeId),
        lte(attendanceWorkAssignments.effectiveFrom, workDate),
        or(
          isNull(attendanceWorkAssignments.effectiveTo),
          gte(attendanceWorkAssignments.effectiveTo, workDate),
        ),
      ),
    )
    .orderBy(desc(attendanceWorkAssignments.effectiveFrom))
    .limit(1);
  return rows[0] ?? null;
}

export async function listWorkAssignments(tx: Tx, employeeId?: string) {
  await requireAttendanceSubscription(tx);
  const base = tx
    .select({
      id: attendanceWorkAssignments.id,
      employeeId: attendanceWorkAssignments.employeeId,
      empNo: employees.empNo,
      workTypeId: attendanceWorkTypes.id,
      workTypeCode: attendanceWorkTypes.code,
      workTypeName: attendanceWorkTypes.name,
      workTypeKind: attendanceWorkTypes.kind,
      effectiveFrom: attendanceWorkAssignments.effectiveFrom,
      effectiveTo: attendanceWorkAssignments.effectiveTo,
      startMinute: attendanceWorkAssignments.startMinute,
      note: attendanceWorkAssignments.note,
    })
    .from(attendanceWorkAssignments)
    .innerJoin(employees, eq(employees.id, attendanceWorkAssignments.employeeId))
    .innerJoin(
      attendanceWorkTypes,
      eq(attendanceWorkTypes.id, attendanceWorkAssignments.workTypeId),
    );

  if (employeeId) {
    if (!UUID_RE.test(employeeId)) throw new AttendanceError("INVALID_INPUT", "사원 ID 형식 오류");
    return base
      .where(eq(attendanceWorkAssignments.employeeId, employeeId))
      .orderBy(desc(attendanceWorkAssignments.effectiveFrom));
  }
  return base.orderBy(desc(attendanceWorkAssignments.effectiveFrom)).limit(200);
}

export type ClockOutcome =
  | { record: typeof attendanceRecords.$inferSelect; needsApproval: boolean; step?: undefined }
  | { record?: undefined; step: ClockStep; message: string };

// 화면용 체크: 장소 확인이 더 필요하면 오류 대신 다음 단계를 돌려준다. 이때도 위치 이용 기록은 남는다.
export async function clock(
  tx: Tx,
  kind: "clock_in" | "clock_out",
  ctx: ClockContext = {},
): Promise<ClockOutcome> {
  return kind === "clock_in" ? runClockIn(tx, ctx) : runClockOut(tx, ctx);
}

function mustRecord(outcome: ClockOutcome) {
  if (!outcome.record) throw new AttendanceError("CHECK_RESTRICTED", outcome.message);
  return outcome.record;
}

export async function clockIn(tx: Tx, ctx: ClockContext = {}) {
  return mustRecord(await runClockIn(tx, ctx));
}

export async function clockOut(tx: Tx, ctx: ClockContext = {}) {
  return mustRecord(await runClockOut(tx, ctx));
}

async function savePlaceCheck(
  tx: Tx,
  record: { id: string; employeeId: string },
  kind: "clock_in" | "clock_out",
  place: PlaceResult,
) {
  const actor = await currentActor(tx);
  if (actor?.kind !== "user") return;
  await tx.insert(attendancePlaceChecks).values({
    employeeId: record.employeeId,
    recordId: record.id,
    kind,
    rule: place.rule,
    place: place.place,
    verified: place.verified,
    status: place.reason ? "pending" : "none",
    reason: place.reason,
    requestedBy: actor.userId,
  });
}

function toRule(workType: typeof attendanceWorkTypes.$inferSelect | null): WorkTypeRule | null {
  if (!workType) return null;
  return {
    workDays: workType.workDays,
    autoBreakStatutory: workType.autoBreakStatutory,
    fixedBreakMinutes: workType.fixedBreakMinutes,
  };
}

// 본인이 퇴근 체크로 닫을 수 있는 기록인지. HR 수정·정정으로 바뀌었거나 이미 퇴근을 체크했던 기록은 정정으로만 닫는다.
async function selfClosable(tx: Tx, record: { id: string; clockInSource: string | null }) {
  if (!selfClocked(record)) return false;
  const [checkedOut] = await tx
    .select({ id: attendancePlaceChecks.id })
    .from(attendancePlaceChecks)
    .where(
      and(
        eq(attendancePlaceChecks.recordId, record.id),
        eq(attendancePlaceChecks.kind, "clock_out"),
      ),
    )
    .limit(1);
  return !checkedOut;
}

function selfClocked(record: { clockInSource: string | null }) {
  return record.clockInSource === "web" || record.clockInSource === "mobile";
}

async function runClockIn(tx: Tx, ctx: ClockContext): Promise<ClockOutcome> {
  await requireAttendanceSubscription(tx);
  const employeeId = await currentSelfEmployeeId(tx);
  if (!employeeId) {
    throw new AttendanceError(
      "FORBIDDEN",
      "사원 정보와 연결된 재직 계정만 출근 체크할 수 있습니다.",
    );
  }
  const now = ctx.now ?? new Date();
  const tenant = await getTenant(tx);
  const workDate = localDateInTimezone(now, tenant.timezone);
  const yesterday = dayBefore(workDate);

  if (!(await isEmployedActiveOn(tx, employeeId, workDate))) {
    throw new AttendanceError("FORBIDDEN", "재직 중인 사원만 출근 체크할 수 있습니다.");
  }

  await lockAttendanceEmployee(tx, employeeId);

  // 어제 야간·교대 미퇴근 기록이 24시간 이내에 열려 있으면 중복 출근 차단
  const openShift = await tx
    .select()
    .from(attendanceRecords)
    .where(
      and(
        eq(attendanceRecords.employeeId, employeeId),
        eq(attendanceRecords.workDate, yesterday),
        isNull(attendanceRecords.clockOutAt),
      ),
    )
    .limit(1);
  if (
    openShift[0]?.clockInAt &&
    now.getTime() - openShift[0].clockInAt.getTime() < 24 * 60 * 60_000 &&
    // 본인이 닫을 수 없는 기록 때문에 오늘 출근이 막히지 않게 한다.
    (await selfClosable(tx, openShift[0]))
  ) {
    throw new AttendanceError(
      "CONFLICT",
      `${yesterday} 근무의 퇴근 체크가 아직 남아 있습니다. 먼저 퇴근 체크하거나 정정을 요청해 주세요.`,
    );
  }

  const existing = await tx
    .select()
    .from(attendanceRecords)
    .where(
      and(eq(attendanceRecords.employeeId, employeeId), eq(attendanceRecords.workDate, workDate)),
    )
    .limit(1);
  if (existing[0]) {
    throw new AttendanceError("CONFLICT", `${workDate} 출근 기록이 이미 존재합니다.`);
  }

  // 이미 체크한 사람에게 위치를 묻지 않도록 장소 확인은 중복 검사 뒤에 한다.
  const settings = await getAttendanceSettings(tx);
  const place = await evaluatePlace(tx, "clock_in", { employeeId, workDate, settings, ctx });
  if ("step" in place) return place;
  const workType = await effectiveWorkTypeForDate(tx, employeeId, workDate);
  const source = ctx.source === "mobile" ? "mobile" : "web";
  try {
    const [created] = await tx
      .insert(attendanceRecords)
      .values({
        employeeId,
        workDate,
        workTypeId: workType?.id ?? null,
        clockInAt: now,
        clockInSource: source,
        ipVerified: place.ipVerified,
        locationVerified: place.locationVerified,
        locationLabel: place.locationLabel,
      })
      .returning();
    await savePlaceCheck(tx, created, "clock_in", place);

    await recordAudit(tx, {
      action: "attendance.clock_in",
      targetType: "attendance_record",
      targetId: created.id,
      detail: {
        workDate,
        source,
      },
    });
    return { record: created, needsApproval: place.reason !== null };
  } catch (error) {
    if (parsePgErrorCode(error) === "23505") {
      throw new AttendanceError("CONFLICT", `${workDate} 출근 기록이 이미 존재합니다.`);
    }
    throw error;
  }
}

async function runClockOut(tx: Tx, ctx: ClockContext): Promise<ClockOutcome> {
  await requireAttendanceSubscription(tx);
  const employeeId = await currentSelfEmployeeId(tx);
  if (!employeeId) {
    throw new AttendanceError(
      "FORBIDDEN",
      "사원 정보와 연결된 재직 계정만 퇴근 체크할 수 있습니다.",
    );
  }
  const now = ctx.now ?? new Date();
  const tenant = await getTenant(tx);
  const today = localDateInTimezone(now, tenant.timezone);
  const yesterday = dayBefore(today);

  const manualBreakMinutes = ctx.manualBreakMinutes ?? 0;
  if (!Number.isInteger(manualBreakMinutes) || manualBreakMinutes < 0 || manualBreakMinutes > 480) {
    throw new AttendanceError("INVALID_INPUT", "휴게시간은 0~480분 사이로 입력해 주세요.");
  }

  await lockAttendanceEmployee(tx, employeeId);

  // 오늘 또는 어제(자정 넘김 교대·야간) 미퇴근 기록 탐색
  const candidates = await tx
    .select()
    .from(attendanceRecords)
    .where(
      and(
        eq(attendanceRecords.employeeId, employeeId),
        or(eq(attendanceRecords.workDate, today), eq(attendanceRecords.workDate, yesterday)),
        isNull(attendanceRecords.clockOutAt),
      ),
    )
    .orderBy(desc(attendanceRecords.workDate))
    .limit(2);

  const target = candidates.find(
    (c) =>
      c.clockInAt &&
      now.getTime() > c.clockInAt.getTime() &&
      now.getTime() - c.clockInAt.getTime() <= 24 * 60 * 60_000,
  );
  if (!target?.clockInAt) {
    throw new AttendanceError(
      "CONFLICT",
      "퇴근 처리할 출근 기록이 없거나 출근 후 24시간이 지났습니다. 정정 요청을 이용해 주세요.",
    );
  }
  if (!(await isEmployedActiveOn(tx, employeeId, target.workDate))) {
    throw new AttendanceError("FORBIDDEN", "재직 중인 사원만 퇴근 체크할 수 있습니다.");
  }

  // HR 수정·정정으로 퇴근을 비운 기록은 다시 체크하지 않고 정정으로 받는다(첫 체크의 장소 기록을 덮지 않는다).
  const fixed = "HR 수정이나 정정으로 바뀐 기록입니다. 정정 요청으로 퇴근 시각을 보내 주세요.";
  // 위치를 쓰기 전에 막아야 이용 기록 없이 좌표만 쓰는 일이 없다.
  if (!(await selfClosable(tx, target))) throw new AttendanceError("CONFLICT", fixed);

  const settings = await getAttendanceSettings(tx);
  const place = await evaluatePlace(tx, "clock_out", {
    employeeId,
    workDate: target.workDate,
    settings,
    ctx,
  });
  if ("step" in place) return place;

  const workType = target.workTypeId
    ? ((
        await tx
          .select()
          .from(attendanceWorkTypes)
          .where(eq(attendanceWorkTypes.id, target.workTypeId))
          .limit(1)
      )[0] ?? null)
    : await effectiveWorkTypeForDate(tx, employeeId, target.workDate);

  const breakdown = calculateWorkBreakdown({
    clockInAt: target.clockInAt,
    clockOutAt: now,
    workDate: target.workDate,
    timezone: tenant.timezone,
    rule: toRule(workType),
    manualBreakMinutes,
  });

  const source = ctx.source === "mobile" ? "mobile" : "web";
  const [updated] = await tx
    .update(attendanceRecords)
    .set({
      clockOutAt: now,
      clockOutSource: source,
      manualBreakMinutes,
      appliedBreakMinutes: breakdown.appliedBreakMinutes,
      workedMinutes: breakdown.workedMinutes,
      regularMinutes: breakdown.regularMinutes,
      overtimeMinutes: breakdown.overtimeMinutes,
      nightMinutes: breakdown.nightMinutes,
      holidayMinutes: breakdown.holidayMinutes,
      ipVerified: place.ipVerified ?? target.ipVerified,
      locationVerified: place.locationVerified ?? target.locationVerified,
      locationLabel: place.locationLabel ?? target.locationLabel,
      updatedAt: now,
    })
    .where(eq(attendanceRecords.id, target.id))
    .returning()
    .catch((error: unknown) => {
      // 정정으로 바뀐 기록은 DB 정책이 본인 수정을 막는다.
      if (parsePgErrorCode(error) === "42501") throw new AttendanceError("CONFLICT", fixed);
      throw error;
    });

  await savePlaceCheck(tx, updated, "clock_out", place);

  await recordAudit(tx, {
    action: "attendance.clock_out",
    targetType: "attendance_record",
    targetId: updated.id,
    detail: {
      workDate: updated.workDate,
      source,
      workedMinutes: updated.workedMinutes,
      overtimeMinutes: updated.overtimeMinutes,
      nightMinutes: updated.nightMinutes,
      holidayMinutes: updated.holidayMinutes,
    },
  });
  return { record: updated, needsApproval: place.reason !== null };
}

export async function editAttendanceRecord(
  tx: Tx,
  input: {
    employeeId: string;
    workDate: string;
    clockInAt: Date;
    clockOutAt: Date | null;
    manualBreakMinutes?: number;
    reason: string;
  },
) {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(input.employeeId)) {
    throw new AttendanceError("INVALID_INPUT", "사원 ID 형식이 올바르지 않습니다.");
  }
  if (!isCalendarDate(input.workDate)) {
    throw new AttendanceError("INVALID_INPUT", "근무일은 YYYY-MM-DD 형식이어야 합니다.");
  }
  const todayRow = await tx.execute<{ today: string }>(
    sql`select public.app_today()::text as today`,
  );
  if (todayRow.rows[0]?.today && input.workDate > todayRow.rows[0].today) {
    throw new AttendanceError("INVALID_INPUT", "미래 날짜의 근태 기록은 수정할 수 없습니다.");
  }
  if (!(await isHrForEmployee(tx, input.employeeId))) {
    throw new AttendanceError("FORBIDDEN", "해당 사원의 근태 기록을 직접 수정할 권한이 없습니다.");
  }
  const reason = assertCleanText(input.reason, "수정 사유", 2, 300);
  const manualBreakMinutes = input.manualBreakMinutes ?? 0;
  if (!Number.isInteger(manualBreakMinutes) || manualBreakMinutes < 0 || manualBreakMinutes > 480) {
    throw new AttendanceError("INVALID_INPUT", "휴게시간은 0~480분 사이여야 합니다.");
  }
  if (
    input.clockOutAt &&
    (input.clockOutAt.getTime() <= input.clockInAt.getTime() ||
      input.clockOutAt.getTime() - input.clockInAt.getTime() > 24 * 60 * 60_000)
  ) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "퇴근 시각은 출근 시각보다 늦고 24시간 이내여야 합니다.",
    );
  }

  await lockAttendanceEmployee(tx, input.employeeId);
  const tenant = await getTenant(tx);
  const workType = await effectiveWorkTypeForDate(tx, input.employeeId, input.workDate);
  const breakdown = calculateWorkBreakdown({
    clockInAt: input.clockInAt,
    clockOutAt: input.clockOutAt,
    workDate: input.workDate,
    timezone: tenant.timezone,
    rule: toRule(workType),
    manualBreakMinutes,
  });

  const [existing] = await tx
    .select()
    .from(attendanceRecords)
    .where(
      and(
        eq(attendanceRecords.employeeId, input.employeeId),
        eq(attendanceRecords.workDate, input.workDate),
      ),
    )
    .limit(1);

  const now = new Date();
  let saved: typeof attendanceRecords.$inferSelect;
  if (existing) {
    const [updated] = await tx
      .update(attendanceRecords)
      .set({
        workTypeId: workType?.id ?? existing.workTypeId,
        clockInAt: input.clockInAt,
        clockOutAt: input.clockOutAt,
        clockInSource: "hr_manual",
        clockOutSource: input.clockOutAt ? "hr_manual" : null,
        manualBreakMinutes,
        appliedBreakMinutes: breakdown.appliedBreakMinutes,
        workedMinutes: breakdown.workedMinutes,
        regularMinutes: breakdown.regularMinutes,
        overtimeMinutes: breakdown.overtimeMinutes,
        nightMinutes: breakdown.nightMinutes,
        holidayMinutes: breakdown.holidayMinutes,
        note: reason,
        updatedAt: now,
      })
      .where(eq(attendanceRecords.id, existing.id))
      .returning();
    saved = updated;
  } else {
    const [inserted] = await tx
      .insert(attendanceRecords)
      .values({
        employeeId: input.employeeId,
        workDate: input.workDate,
        workTypeId: workType?.id ?? null,
        clockInAt: input.clockInAt,
        clockOutAt: input.clockOutAt,
        clockInSource: "hr_manual",
        clockOutSource: input.clockOutAt ? "hr_manual" : null,
        manualBreakMinutes,
        appliedBreakMinutes: breakdown.appliedBreakMinutes,
        workedMinutes: breakdown.workedMinutes,
        regularMinutes: breakdown.regularMinutes,
        overtimeMinutes: breakdown.overtimeMinutes,
        nightMinutes: breakdown.nightMinutes,
        holidayMinutes: breakdown.holidayMinutes,
        note: reason,
      })
      .returning();
    saved = inserted;
  }

  await recordAudit(tx, {
    action: "attendance.record.edit",
    targetType: "attendance_record",
    targetId: saved.id,
    detail: {
      employeeId: input.employeeId,
      workDate: input.workDate,
      reason,
      previousClockInAt: existing?.clockInAt?.toISOString() ?? null,
      previousClockOutAt: existing?.clockOutAt?.toISOString() ?? null,
      clockInAt: input.clockInAt.toISOString(),
      clockOutAt: input.clockOutAt?.toISOString() ?? null,
      workedMinutes: saved.workedMinutes,
    },
  });
  return saved;
}

export async function requestCorrection(
  tx: Tx,
  input: {
    workDate: string;
    requestedClockInAt: Date;
    requestedClockOutAt: Date | null;
    requestedBreakMinutes?: number;
    reason: string;
  },
) {
  await requireAttendanceSubscription(tx);
  const actor = await currentActor(tx);
  if (actor?.kind !== "user") {
    throw new AttendanceError("FORBIDDEN", "로그인한 본인만 근태 정정을 요청할 수 있습니다.");
  }
  const employeeId = await currentSelfEmployeeId(tx);
  if (!employeeId) {
    throw new AttendanceError("FORBIDDEN", "사원 정보와 연결된 계정만 정정을 요청할 수 있습니다.");
  }
  if (!isCalendarDate(input.workDate)) {
    throw new AttendanceError("INVALID_INPUT", "근무일은 YYYY-MM-DD 형식이어야 합니다.");
  }
  const todayRow = await tx.execute<{ today: string }>(
    sql`select public.app_today()::text as today`,
  );
  if (todayRow.rows[0]?.today && input.workDate > todayRow.rows[0].today) {
    throw new AttendanceError("INVALID_INPUT", "미래 날짜의 근태 정정은 요청할 수 없습니다.");
  }
  if (!(await isEmployedActiveOn(tx, employeeId, input.workDate))) {
    throw new AttendanceError(
      "FORBIDDEN",
      "해당 날짜에 재직 상태인 사원만 정정을 요청할 수 있습니다.",
    );
  }
  const reason = assertCleanText(input.reason, "정정 사유", 2, 300);
  const requestedBreakMinutes = input.requestedBreakMinutes ?? 0;
  if (
    !Number.isInteger(requestedBreakMinutes) ||
    requestedBreakMinutes < 0 ||
    requestedBreakMinutes > 480
  ) {
    throw new AttendanceError("INVALID_INPUT", "휴게시간은 0~480분 사이여야 합니다.");
  }
  if (
    input.requestedClockOutAt &&
    (input.requestedClockOutAt.getTime() <= input.requestedClockInAt.getTime() ||
      input.requestedClockOutAt.getTime() - input.requestedClockInAt.getTime() > 24 * 60 * 60_000)
  ) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "퇴근 시각은 출근 시각보다 늦고 24시간 이내여야 합니다.",
    );
  }

  await lockAttendanceEmployee(tx, employeeId);

  const [existingRecord] = await tx
    .select()
    .from(attendanceRecords)
    .where(
      and(
        eq(attendanceRecords.employeeId, employeeId),
        eq(attendanceRecords.workDate, input.workDate),
      ),
    )
    .limit(1);

  try {
    const [created] = await tx
      .insert(attendanceCorrectionRequests)
      .values({
        employeeId,
        workDate: input.workDate,
        recordId: existingRecord?.id ?? null,
        status: "pending",
        requestedClockInAt: input.requestedClockInAt,
        requestedClockOutAt: input.requestedClockOutAt,
        requestedBreakMinutes,
        previousClockInAt: existingRecord?.clockInAt ?? null,
        previousClockOutAt: existingRecord?.clockOutAt ?? null,
        previousBreakMinutes: existingRecord?.manualBreakMinutes ?? null,
        reason,
        requestedBy: actor.userId,
      })
      .returning();

    await recordAudit(tx, {
      action: "attendance.correction.request",
      targetType: "attendance_correction",
      targetId: created.id,
      detail: { workDate: input.workDate, reason },
    });
    return created;
  } catch (error) {
    if (parsePgErrorCode(error) === "23505") {
      throw new AttendanceError(
        "CONFLICT",
        `${input.workDate}에 이미 승인 대기 중인 정정 요청이 있습니다.`,
      );
    }
    throw error;
  }
}

export async function cancelCorrectionRequest(tx: Tx, requestId: string) {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(requestId)) {
    throw new AttendanceError("INVALID_INPUT", "유효하지 않은 정정 요청 ID입니다.");
  }
  const actor = await currentActor(tx);
  if (actor?.kind !== "user") {
    throw new AttendanceError("FORBIDDEN", "본인만 정정 요청을 취소할 수 있습니다.");
  }
  const [req] = await tx
    .select()
    .from(attendanceCorrectionRequests)
    .where(eq(attendanceCorrectionRequests.id, requestId))
    .limit(1);
  if (!req) throw new AttendanceError("NOT_FOUND", "정정 요청을 찾을 수 없습니다.");
  if (req.requestedBy !== actor.userId) {
    throw new AttendanceError("FORBIDDEN", "본인이 요청한 정정 건만 취소할 수 있습니다.");
  }

  await lockAttendanceEmployee(tx, req.employeeId);
  const [fresh] = await tx
    .select()
    .from(attendanceCorrectionRequests)
    .where(eq(attendanceCorrectionRequests.id, requestId))
    .limit(1);
  if (fresh?.status !== "pending") {
    throw new AttendanceError("CONFLICT", "이미 처리되었거나 취소된 정정 요청입니다.");
  }

  const [updated] = await tx
    .update(attendanceCorrectionRequests)
    .set({ status: "cancelled" })
    .where(eq(attendanceCorrectionRequests.id, requestId))
    .returning();

  await recordAudit(tx, {
    action: "attendance.correction.cancel",
    targetType: "attendance_correction",
    targetId: updated.id,
    detail: { workDate: updated.workDate },
  });
  return updated;
}

export async function decideCorrectionRequest(
  tx: Tx,
  input: { requestId: string; decision: "approved" | "rejected"; note?: string | null },
) {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(input.requestId)) {
    throw new AttendanceError("INVALID_INPUT", "유효하지 않은 정정 요청 ID입니다.");
  }
  const actor = await currentActor(tx);
  if (actor?.kind !== "user") {
    throw new AttendanceError("FORBIDDEN", "승인 권한이 있는 로그인 사용자만 처리할 수 있습니다.");
  }
  const note =
    input.decision === "rejected"
      ? assertCleanText(input.note ?? "", "반려 사유", 1, 300)
      : input.note?.trim()
        ? assertCleanText(input.note, "처리 메모", 1, 300)
        : null;

  const [initial] = await tx
    .select()
    .from(attendanceCorrectionRequests)
    .where(eq(attendanceCorrectionRequests.id, input.requestId))
    .limit(1);
  if (!initial) throw new AttendanceError("NOT_FOUND", "정정 요청을 찾을 수 없습니다.");

  await lockAttendanceEmployee(tx, initial.employeeId);

  const [req] = await tx
    .select()
    .from(attendanceCorrectionRequests)
    .where(eq(attendanceCorrectionRequests.id, input.requestId))
    .limit(1);
  if (req?.status !== "pending") {
    throw new AttendanceError("CONFLICT", "이미 처리되었거나 취소된 정정 요청입니다.");
  }
  if (req.requestedBy === actor.userId) {
    throw new AttendanceError(
      "FORBIDDEN",
      "본인이 요청한 근태 정정은 스스로 승인·반려할 수 없습니다.",
    );
  }
  const canApprove =
    (await isHrForEmployee(tx, req.employeeId)) || (await isLeaderForEmployee(tx, req.employeeId));
  if (!canApprove) {
    throw new AttendanceError(
      "FORBIDDEN",
      "해당 사원의 소속 리더 또는 담당 HR만 정정 요청을 승인·반려할 수 있습니다.",
    );
  }

  const now = new Date();
  let recordId = req.recordId;

  if (input.decision === "approved") {
    const tenant = await getTenant(tx);
    const workType = await effectiveWorkTypeForDate(tx, req.employeeId, req.workDate);
    const breakdown = calculateWorkBreakdown({
      clockInAt: req.requestedClockInAt,
      clockOutAt: req.requestedClockOutAt,
      workDate: req.workDate,
      timezone: tenant.timezone,
      rule: toRule(workType),
      manualBreakMinutes: req.requestedBreakMinutes,
    });

    const [existingRecord] = await tx
      .select()
      .from(attendanceRecords)
      .where(
        and(
          eq(attendanceRecords.employeeId, req.employeeId),
          eq(attendanceRecords.workDate, req.workDate),
        ),
      )
      .limit(1);

    if (existingRecord) {
      await tx
        .update(attendanceRecords)
        .set({
          workTypeId: workType?.id ?? existingRecord.workTypeId,
          clockInAt: req.requestedClockInAt,
          clockOutAt: req.requestedClockOutAt,
          clockInSource: "correction",
          clockOutSource: req.requestedClockOutAt ? "correction" : null,
          manualBreakMinutes: req.requestedBreakMinutes,
          appliedBreakMinutes: breakdown.appliedBreakMinutes,
          workedMinutes: breakdown.workedMinutes,
          regularMinutes: breakdown.regularMinutes,
          overtimeMinutes: breakdown.overtimeMinutes,
          nightMinutes: breakdown.nightMinutes,
          holidayMinutes: breakdown.holidayMinutes,
          note: req.reason,
          updatedAt: now,
        })
        .where(eq(attendanceRecords.id, existingRecord.id));
      recordId = existingRecord.id;
    } else {
      const [inserted] = await tx
        .insert(attendanceRecords)
        .values({
          employeeId: req.employeeId,
          workDate: req.workDate,
          workTypeId: workType?.id ?? null,
          clockInAt: req.requestedClockInAt,
          clockOutAt: req.requestedClockOutAt,
          clockInSource: "correction",
          clockOutSource: req.requestedClockOutAt ? "correction" : null,
          manualBreakMinutes: req.requestedBreakMinutes,
          appliedBreakMinutes: breakdown.appliedBreakMinutes,
          workedMinutes: breakdown.workedMinutes,
          regularMinutes: breakdown.regularMinutes,
          overtimeMinutes: breakdown.overtimeMinutes,
          nightMinutes: breakdown.nightMinutes,
          holidayMinutes: breakdown.holidayMinutes,
          note: req.reason,
        })
        .returning();
      recordId = inserted.id;
    }
  }

  const [updated] = await tx
    .update(attendanceCorrectionRequests)
    .set({
      status: input.decision,
      recordId,
      decidedBy: actor.userId,
      decidedAt: now,
      decisionNote: note,
    })
    .where(eq(attendanceCorrectionRequests.id, req.id))
    .returning();

  await recordAudit(tx, {
    action:
      input.decision === "approved"
        ? "attendance.correction.approve"
        : "attendance.correction.reject",
    targetType: "attendance_correction",
    targetId: updated.id,
    detail: {
      employeeId: updated.employeeId,
      workDate: updated.workDate,
      decision: input.decision,
      note,
    },
  });
  return updated;
}

export async function getMyAttendanceOverview(tx: Tx, now: Date = new Date()) {
  await requireAttendanceSubscription(tx);
  const employeeId = await currentSelfEmployeeId(tx);
  const tenant = await getTenant(tx);
  const today = localDateInTimezone(now, tenant.timezone);
  const yesterday = dayBefore(today);
  const settings = await getAttendanceSettings(tx);

  if (!employeeId) {
    return {
      linkedEmployeeId: null,
      timezone: tenant.timezone,
      today,
      settings,
      workType: null,
      openRecord: null,
      todayRecord: null,
      recentRecords: [],
      employedToday: false,
      assignedStartMinute: null,
      settlement: null,
      place: null,
    };
  }

  const assigned = await effectiveWorkAssignment(tx, employeeId, today);
  const workType = assigned?.workType ?? null;
  const rows = await tx
    .select()
    .from(attendanceRecords)
    .where(eq(attendanceRecords.employeeId, employeeId))
    .orderBy(desc(attendanceRecords.workDate))
    .limit(14);
  const placeChecks = rows.length
    ? await tx
        .select()
        .from(attendancePlaceChecks)
        .where(
          inArray(
            attendancePlaceChecks.recordId,
            rows.map((r) => r.id),
          ),
        )
    : [];
  const punctuality = await loadPunctuality(tx, rows, tenant.timezone);
  const recentRecords = rows.map((row) => ({
    ...row,
    placeChecks: placeChecks.filter((check) => check.recordId === row.id),
    punctuality: punctuality.get(row.id) ?? null,
  }));

  const todayRecord = recentRecords.find((r) => r.workDate === today) ?? null;
  const closable = (r: (typeof recentRecords)[number]) =>
    selfClocked(r) && !r.placeChecks.some((check) => check.kind === "clock_out");
  // 어제 기록이 HR 수정·정정으로 바뀌었으면 열린 근무로 보지 않고 "퇴근 기록 없음"으로 안내한다.
  const openRecord =
    recentRecords.find(
      (r) =>
        (r.workDate === today || (r.workDate === yesterday && closable(r))) &&
        r.clockInAt &&
        !r.clockOutAt &&
        now.getTime() - r.clockInAt.getTime() <= 24 * 60 * 60_000,
    ) ?? null;

  return {
    linkedEmployeeId: employeeId,
    timezone: tenant.timezone,
    today,
    settings,
    workType,
    openRecord,
    todayRecord,
    recentRecords,
    employedToday: await isEmployedActiveOn(tx, employeeId, today),
    assignedStartMinute: assigned?.assignment.startMinute ?? null,
    settlement: assigned
      ? await settlementSummary(tx, assigned, today, settings.weekStartDay)
      : null,
    place: {
      rule: await effectivePlaceRule(tx, employeeId, openRecord?.workDate ?? today, settings),
      network: settings.ipRestrictionEnabled,
      location: settings.locationRestrictionEnabled && attendanceLocationEnabled(),
      consent: await myLocationConsent(tx, employeeId),
    },
  };
}

// 홈과 근태 화면이 함께 쓰는 출퇴근 단추 상태. 누를 수 있는지의 최종 판단은 clockIn·clockOut이 한다.
export function clockPanelState(overview: Awaited<ReturnType<typeof getMyAttendanceOverview>>) {
  const { openRecord, todayRecord, recentRecords, employedToday, today } = overview;
  const weekAgo = new Date(Date.parse(today) - 7 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  const missed = recentRecords.find(
    (r) =>
      r.clockInAt &&
      !r.clockOutAt &&
      r.id !== openRecord?.id &&
      r.workDate < today &&
      r.workDate >= weekAgo,
  );
  return {
    employedToday,
    // HR 수정·정정으로 바뀐 기록은 단추 대신 정정 요청을 안내한다.
    canClockOut: Boolean(
      openRecord &&
        selfClocked(openRecord) &&
        !openRecord.placeChecks.some((c) => c.kind === "clock_out"),
    ),
    canClockIn: employedToday && !openRecord && !todayRecord,
    today,
    openWorkDate: openRecord?.workDate ?? null,
    openClockInAt: openRecord?.clockInAt ?? null,
    openPlace: openRecord?.placeChecks.find((c) => c.kind === "clock_in")?.place ?? null,
    missedWorkDate: missed?.workDate ?? null,
    timezone: overview.timezone,
    place: overview.place,
  };
}

export async function listCorrectionRequests(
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
        request: attendanceCorrectionRequests,
        empNo: employees.empNo,
      })
      .from(attendanceCorrectionRequests)
      .innerJoin(employees, eq(employees.id, attendanceCorrectionRequests.employeeId))
      .where(eq(attendanceCorrectionRequests.employeeId, selfEmployeeId))
      .orderBy(desc(attendanceCorrectionRequests.createdAt))
      .limit(100);
  }

  if (mode === "pending_approvals") {
    const pendingRows = await tx
      .select({
        request: attendanceCorrectionRequests,
        empNo: employees.empNo,
      })
      .from(attendanceCorrectionRequests)
      .innerJoin(employees, eq(employees.id, attendanceCorrectionRequests.employeeId))
      .where(eq(attendanceCorrectionRequests.status, "pending"))
      .orderBy(desc(attendanceCorrectionRequests.createdAt))
      .limit(100);
    const out: typeof pendingRows = [];
    for (const row of pendingRows) {
      if (actor?.kind === "user" && row.request.requestedBy === actor.userId) continue;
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
      request: attendanceCorrectionRequests,
      empNo: employees.empNo,
    })
    .from(attendanceCorrectionRequests)
    .innerJoin(employees, eq(employees.id, attendanceCorrectionRequests.employeeId))
    .orderBy(desc(attendanceCorrectionRequests.createdAt))
    .limit(100);
}
