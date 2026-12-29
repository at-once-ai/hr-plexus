// 2-1e 체크 장소 규칙 배정, 장소 사유 승인, 본인의 위치 동의·이용 기록(PRD 5.3 L1, L4, L6).
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { attendanceLocationEnabled } from "@/config/env";
import type { Tx } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { currentActor, recordAudit } from "@/modules/auth";
import { employees } from "@/modules/core-hr/schema";
import {
  assertCleanText,
  currentSelfEmployeeId,
  dayBefore,
  isHrForEmployee,
  isLeaderForEmployee,
  lockAttendanceEmployee,
  requireAttendanceSubscription,
  UUID_RE,
} from "./common";
import { AttendanceError } from "./errors";
import { LOCATION_NOTICE_VERSION, PLACE_RULE_LABELS } from "./labels";
import { myLocationConsent } from "./place-check";
import {
  attendanceLocationConsents,
  attendanceLocationUsages,
  attendancePlaceAssignments,
  attendancePlaceChecks,
  attendanceRecords,
  type LocationConsentAction,
  type PlaceRule,
} from "./schema";
import { getAttendanceSettings, lockPlaceSettings } from "./service";

export async function assignPlaceRule(
  tx: Tx,
  input: { employeeId: string; rule: PlaceRule; effectiveFrom: string; note?: string | null },
) {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(input.employeeId)) {
    throw new AttendanceError("INVALID_INPUT", "사원을 골라 주세요.");
  }
  if (!Object.hasOwn(PLACE_RULE_LABELS, input.rule)) {
    throw new AttendanceError("INVALID_INPUT", "체크 장소 규칙을 골라 주세요.");
  }
  if (!isCalendarDate(input.effectiveFrom)) {
    throw new AttendanceError("INVALID_INPUT", "적용 시작일을 확인해 주세요.");
  }
  if (!(await isHrForEmployee(tx, input.employeeId))) {
    throw new AttendanceError("FORBIDDEN", "해당 사원의 체크 장소 규칙을 배정할 권한이 없습니다.");
  }
  const note = input.note?.trim() ? assertCleanText(input.note, "배정 메모", 1, 200) : null;

  await lockPlaceSettings(tx);
  if (input.rule !== "remote") {
    const settings = await getAttendanceSettings(tx);
    // 저장된 위치 확인이 켜져 있어도 서비스가 제공하지 않으면 확인할 방법이 없다.
    if (
      !settings.ipRestrictionEnabled &&
      !(settings.locationRestrictionEnabled && attendanceLocationEnabled())
    ) {
      throw new AttendanceError(
        "INVALID_INPUT",
        "출근 전용·혼합 규칙을 쓰려면 회사 근태 기본 설정에서 사업장 확인 방법을 먼저 켜 주세요.",
      );
    }
  }
  await lockAttendanceEmployee(tx, input.employeeId);
  const existing = await tx
    .select()
    .from(attendancePlaceAssignments)
    .where(eq(attendancePlaceAssignments.employeeId, input.employeeId))
    .orderBy(attendancePlaceAssignments.effectiveFrom);
  if (existing.some((row) => row.effectiveFrom === input.effectiveFrom)) {
    throw new AttendanceError(
      "CONFLICT",
      `${input.effectiveFrom}에 이미 배정된 체크 장소 규칙이 있습니다.`,
    );
  }
  for (const row of existing) {
    if (
      row.effectiveFrom < input.effectiveFrom &&
      (!row.effectiveTo || row.effectiveTo >= input.effectiveFrom)
    ) {
      await tx
        .update(attendancePlaceAssignments)
        .set({ effectiveTo: dayBefore(input.effectiveFrom) })
        .where(eq(attendancePlaceAssignments.id, row.id));
    }
  }
  const next = existing.find((row) => row.effectiveFrom > input.effectiveFrom);
  const actor = await currentActor(tx);
  const [created] = await tx
    .insert(attendancePlaceAssignments)
    .values({
      employeeId: input.employeeId,
      rule: input.rule,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: next ? dayBefore(next.effectiveFrom) : null,
      note,
      createdBy: actor?.kind === "user" ? actor.userId : null,
    })
    .returning();
  await recordAudit(tx, {
    action: "attendance.place_rule.assign",
    targetType: "attendance_place_assignment",
    targetId: created.id,
    detail: {
      employeeId: input.employeeId,
      rule: input.rule,
      effectiveFrom: created.effectiveFrom,
      effectiveTo: created.effectiveTo,
    },
  });
  return created;
}

export async function listPlaceAssignments(tx: Tx) {
  await requireAttendanceSubscription(tx);
  return tx
    .select({
      id: attendancePlaceAssignments.id,
      empNo: employees.empNo,
      rule: attendancePlaceAssignments.rule,
      effectiveFrom: attendancePlaceAssignments.effectiveFrom,
      effectiveTo: attendancePlaceAssignments.effectiveTo,
      note: attendancePlaceAssignments.note,
    })
    .from(attendancePlaceAssignments)
    .innerJoin(employees, eq(employees.id, attendancePlaceAssignments.employeeId))
    .orderBy(desc(attendancePlaceAssignments.effectiveFrom), employees.empNo)
    .limit(200);
}

// 내가 승인할 수 있는 "확인 필요" 체크. 본인 것은 나오지 않는다.
export async function listPendingPlaceChecks(tx: Tx) {
  await requireAttendanceSubscription(tx);
  const actor = await currentActor(tx);
  if (actor?.kind !== "user") return [];
  return tx
    .select({
      id: attendancePlaceChecks.id,
      empNo: employees.empNo,
      name: employees.name,
      kind: attendancePlaceChecks.kind,
      reason: attendancePlaceChecks.reason,
      workDate: attendanceRecords.workDate,
      clockInAt: attendanceRecords.clockInAt,
      clockOutAt: attendanceRecords.clockOutAt,
    })
    .from(attendancePlaceChecks)
    .innerJoin(attendanceRecords, eq(attendanceRecords.id, attendancePlaceChecks.recordId))
    .innerJoin(employees, eq(employees.id, attendancePlaceChecks.employeeId))
    .where(
      and(
        eq(attendancePlaceChecks.status, "pending"),
        ne(attendancePlaceChecks.requestedBy, actor.userId),
        sql`public.app_attendance_can_approve(${attendancePlaceChecks.employeeId}, ${attendancePlaceChecks.requestedBy})`,
      ),
    )
    .orderBy(attendancePlaceChecks.createdAt)
    .limit(100);
}

export async function decidePlaceCheck(
  tx: Tx,
  input: { checkId: string; decision: "approved" | "rejected"; note?: string | null },
) {
  await requireAttendanceSubscription(tx);
  if (!UUID_RE.test(input.checkId)) {
    throw new AttendanceError("INVALID_INPUT", "처리할 항목을 확인해 주세요.");
  }
  if (input.decision !== "approved" && input.decision !== "rejected") {
    throw new AttendanceError("INVALID_INPUT", "승인 또는 반려만 할 수 있습니다.");
  }
  const actor = await currentActor(tx);
  if (actor?.kind !== "user") {
    throw new AttendanceError("FORBIDDEN", "로그인한 사용자만 처리할 수 있습니다.");
  }
  const note = input.note?.trim() ? assertCleanText(input.note, "처리 메모", 1, 300) : null;
  if (input.decision === "rejected" && !note) {
    throw new AttendanceError("INVALID_INPUT", "반려할 때는 이유를 적어 주세요.");
  }
  const [found] = await tx
    .select()
    .from(attendancePlaceChecks)
    .where(eq(attendancePlaceChecks.id, input.checkId))
    .limit(1);
  if (!found) throw new AttendanceError("NOT_FOUND", "처리할 항목을 찾을 수 없습니다.");
  if (found.requestedBy === actor.userId) {
    throw new AttendanceError("FORBIDDEN", "본인의 출퇴근 장소 사유는 스스로 처리할 수 없습니다.");
  }
  if (
    !(await isHrForEmployee(tx, found.employeeId)) &&
    !(await isLeaderForEmployee(tx, found.employeeId))
  ) {
    throw new AttendanceError("FORBIDDEN", "소속 리더나 담당 HR만 처리할 수 있습니다.");
  }
  // 동시에 처리하면 상태 조건 때문에 한 건만 바뀐다.
  const [updated] = await tx
    .update(attendancePlaceChecks)
    .set({
      status: input.decision,
      decidedBy: actor.userId,
      decidedAt: new Date(),
      decisionNote: note,
    })
    .where(
      and(eq(attendancePlaceChecks.id, input.checkId), eq(attendancePlaceChecks.status, "pending")),
    )
    .returning();
  if (!updated) throw new AttendanceError("CONFLICT", "이미 처리된 항목입니다.");
  await recordAudit(tx, {
    action:
      input.decision === "approved"
        ? "attendance.place_check.approve"
        : "attendance.place_check.reject",
    targetType: "attendance_place_check",
    targetId: updated.id,
    detail: { employeeId: updated.employeeId, recordId: updated.recordId, kind: updated.kind },
  });
  return updated;
}

const CONSENT_FROM: Record<LocationConsentAction, Array<LocationConsentAction | null>> = {
  agreed: [null, "declined", "paused", "withdrawn"],
  declined: [null],
  paused: ["agreed"],
  withdrawn: ["agreed", "paused"],
};

export async function setLocationConsent(tx: Tx, action: LocationConsentAction) {
  await requireAttendanceSubscription(tx);
  const employeeId = await currentSelfEmployeeId(tx);
  const actor = await currentActor(tx);
  if (!employeeId || actor?.kind !== "user") {
    throw new AttendanceError("FORBIDDEN", "사원 정보와 연결된 계정만 동의를 바꿀 수 있습니다.");
  }
  if (!Object.hasOwn(CONSENT_FROM, action)) {
    throw new AttendanceError("INVALID_INPUT", "동의 처리 종류를 확인해 주세요.");
  }
  // 멈춤·철회는 위치 확인 제공 여부와 관계없이 언제나 된다.
  if (action === "agreed" && !attendanceLocationEnabled()) {
    throw new AttendanceError("INVALID_INPUT", "지금은 위치 확인을 제공하지 않습니다.");
  }
  await lockAttendanceEmployee(tx, employeeId);
  const current = await myLocationConsent(tx, employeeId);
  if (current === action) return action;
  if (!CONSENT_FROM[action].includes(current)) {
    throw new AttendanceError("CONFLICT", "동의 상태가 이미 바뀌었습니다. 새로 고쳐 주세요.");
  }
  await tx.insert(attendanceLocationConsents).values({
    employeeId,
    action,
    noticeVersion: LOCATION_NOTICE_VERSION,
    createdBy: actor.userId,
  });
  if (action === "withdrawn") {
    await tx.execute(sql`select public.app_attendance_erase_my_location()`);
  }
  await recordAudit(tx, {
    action: "attendance.location_consent",
    targetType: "attendance_location_consent",
    // 동의·철회 여부는 본인만 보므로 관리자가 읽는 감사 로그에는 넣지 않는다.
    detail: { noticeVersion: LOCATION_NOTICE_VERSION },
  });
  return action;
}

// 매일 처리(DB 소유자 실행): 위치 이용 기록과 출퇴근 기록에 남은 위치 확인 결과를 6개월 뒤 지운다(L7).
export async function purgeExpiredLocation(db: Pick<Tx, "execute">) {
  await db.execute(
    sql`delete from public.attendance_location_usages where used_at < now() - interval '6 months'`,
  );
  await db.execute(
    sql`update public.attendance_records set location_verified = null, location_label = null where (location_verified is not null or location_label is not null) and coalesce(clock_in_at, clock_out_at) < now() - interval '6 months'`,
  );
}

export async function listMyLocationUsages(tx: Tx) {
  await requireAttendanceSubscription(tx);
  const employeeId = await currentSelfEmployeeId(tx);
  if (!employeeId) return [];
  return tx
    .select({
      id: attendanceLocationUsages.id,
      purpose: attendanceLocationUsages.purpose,
      matched: attendanceLocationUsages.matched,
      usedAt: attendanceLocationUsages.usedAt,
    })
    .from(attendanceLocationUsages)
    .where(eq(attendanceLocationUsages.employeeId, employeeId))
    .orderBy(desc(attendanceLocationUsages.id))
    .limit(400);
}
