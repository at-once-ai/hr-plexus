import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import { attendanceProxyConfig } from "@/config/env";
import type { Tx } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { currentActor, hasPermission, recordAudit } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { employees } from "@/modules/core-hr/schema";
import {
  calculateWorkBreakdown,
  extractTrustedAttendanceIp,
  isValidCidr,
  localDateInTimezone,
  matchAllowedLocation,
  matchesAllowedCidrs,
  type WorkTypeRule,
} from "./calc";
import { AttendanceError } from "./errors";
import {
  type AllowedLocation,
  attendanceCorrectionRequests,
  attendanceRecords,
  attendanceSettings,
  attendanceWorkAssignments,
  attendanceWorkTypes,
} from "./schema";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function dayBefore(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function parsePgErrorCode(error: unknown): string | undefined {
  const err = error as { code?: string; cause?: { code?: string } } | null;
  return err?.code ?? err?.cause?.code;
}

export async function lockAttendanceEmployee(tx: Tx, employeeId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(public.app_tenant_id()::text || ':attendance:' || (${employeeId}::uuid)::text, 0))`,
  );
}

export async function requireAttendanceSubscription(tx: Tx) {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_module_subscribed('attendance', public.app_today()) as ok`,
  );
  if (!res.rows[0]?.ok) {
    throw new AttendanceError(
      "SUBSCRIPTION_REQUIRED",
      "근태·휴가 모듈을 구독 중인 회사만 이용할 수 있습니다.",
    );
  }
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

export type AttendanceSettingsDto = {
  weekStartDay: number;
  ipRestrictionEnabled: boolean;
  allowedCidrs: string[];
  locationRestrictionEnabled: boolean;
  allowedLocations: AllowedLocation[];
  annualLeaveBasis: "hire_date" | "fiscal_year";
};

const DEFAULT_SETTINGS: AttendanceSettingsDto = {
  weekStartDay: 1,
  ipRestrictionEnabled: false,
  allowedCidrs: [],
  locationRestrictionEnabled: false,
  allowedLocations: [],
  annualLeaveBasis: "hire_date",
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
  };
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
    },
  });
  return {
    weekStartDay: input.weekStartDay,
    ipRestrictionEnabled: input.ipRestrictionEnabled,
    allowedCidrs: cidrs,
    locationRestrictionEnabled: input.locationRestrictionEnabled,
    allowedLocations: locations,
    annualLeaveBasis: basis,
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
  input: { employeeId: string; workTypeId: string; effectiveFrom: string; note?: string | null },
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
    },
  });
  return created;
}

export async function effectiveWorkTypeForDate(tx: Tx, employeeId: string, workDate: string) {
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
  return rows[0]?.workType ?? null;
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

export type ClockContext = {
  now?: Date;
  source?: "web" | "mobile";
  headers?: Headers | null;
  coords?: { lat: number; lng: number } | null;
  proxyToken?: string | null;
  manualBreakMinutes?: number;
};

async function verifyClockRestrictions(
  tx: Tx,
  ctx: ClockContext,
): Promise<{
  ipVerified: boolean | null;
  locationVerified: boolean | null;
  locationLabel: string | null;
}> {
  const settings = await getAttendanceSettings(tx);
  let ipVerified: boolean | null = null;
  let locationVerified: boolean | null = null;
  let locationLabel: string | null = null;

  if (settings.ipRestrictionEnabled) {
    const token =
      ctx.proxyToken !== undefined ? ctx.proxyToken : (attendanceProxyConfig()?.proxyToken ?? null);
    const trustedIp = extractTrustedAttendanceIp(ctx.headers, token);
    if (!trustedIp) {
      throw new AttendanceError(
        "CHECK_RESTRICTED",
        "허용된 사내 네트워크 확인에 실패했습니다. 신뢰 프록시 설정 또는 사내망 연결을 확인해 주세요.",
      );
    }
    if (!matchesAllowedCidrs(trustedIp, settings.allowedCidrs)) {
      throw new AttendanceError(
        "CHECK_RESTRICTED",
        "허용된 사내 IP 대역에서만 출퇴근 체크가 가능합니다.",
      );
    }
    ipVerified = true;
  }

  if (settings.locationRestrictionEnabled) {
    const matched = matchAllowedLocation(ctx.coords, settings.allowedLocations);
    if (!matched) {
      throw new AttendanceError(
        "CHECK_RESTRICTED",
        "허용된 사업장 반경 내에서만 출퇴근 체크가 가능합니다. 위치 권한을 허용한 뒤 다시 시도해 주세요.",
      );
    }
    locationVerified = true;
    locationLabel = matched.name;
  }

  return { ipVerified, locationVerified, locationLabel };
}

function toRule(workType: typeof attendanceWorkTypes.$inferSelect | null): WorkTypeRule | null {
  if (!workType) return null;
  return {
    workDays: workType.workDays,
    autoBreakStatutory: workType.autoBreakStatutory,
    fixedBreakMinutes: workType.fixedBreakMinutes,
  };
}

export async function clockIn(tx: Tx, ctx: ClockContext = {}) {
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

  const restrictions = await verifyClockRestrictions(tx, ctx);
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
    now.getTime() - openShift[0].clockInAt.getTime() < 24 * 60 * 60_000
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
        ipVerified: restrictions.ipVerified,
        locationVerified: restrictions.locationVerified,
        locationLabel: restrictions.locationLabel,
      })
      .returning();

    await recordAudit(tx, {
      action: "attendance.clock_in",
      targetType: "attendance_record",
      targetId: created.id,
      detail: {
        workDate,
        source,
        ipVerified: restrictions.ipVerified,
        locationVerified: restrictions.locationVerified,
        locationLabel: restrictions.locationLabel,
      },
    });
    return created;
  } catch (error) {
    if (parsePgErrorCode(error) === "23505") {
      throw new AttendanceError("CONFLICT", `${workDate} 출근 기록이 이미 존재합니다.`);
    }
    throw error;
  }
}

export async function clockOut(tx: Tx, ctx: ClockContext = {}) {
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

  const restrictions = await verifyClockRestrictions(tx, ctx);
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
      ipVerified: restrictions.ipVerified ?? target.ipVerified,
      locationVerified: restrictions.locationVerified ?? target.locationVerified,
      locationLabel: restrictions.locationLabel ?? target.locationLabel,
      updatedAt: now,
    })
    .where(eq(attendanceRecords.id, target.id))
    .returning();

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
  return updated;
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
    };
  }

  const workType = await effectiveWorkTypeForDate(tx, employeeId, today);
  const recentRecords = await tx
    .select()
    .from(attendanceRecords)
    .where(eq(attendanceRecords.employeeId, employeeId))
    .orderBy(desc(attendanceRecords.workDate))
    .limit(14);

  const todayRecord = recentRecords.find((r) => r.workDate === today) ?? null;
  const openRecord =
    recentRecords.find(
      (r) =>
        (r.workDate === today || r.workDate === yesterday) &&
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
    canClockOut: Boolean(openRecord),
    canClockIn: employedToday && !openRecord && !todayRecord,
    today,
    openWorkDate: openRecord?.workDate ?? null,
    openClockInAt: openRecord?.clockInAt ?? null,
    missedWorkDate: missed?.workDate ?? null,
    timezone: overview.timezone,
    ipRestrictionEnabled: overview.settings.ipRestrictionEnabled,
    locationRestrictionEnabled: overview.settings.locationRestrictionEnabled,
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
