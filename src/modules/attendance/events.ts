// 2-1c 근태·휴가 Core HR 이벤트 연동(PRD 5.3 A5, 14.4-11·14):
// - subscription(effective, attendance): 기본 휴가 유형 4종 멱등 시드
// - hire(effective): 신규 입사자 연차 자동 부여 동기화
// - terminate(effective): 퇴사 효력일 이후 예정·승인 휴가 자동 취소
// - leave(effective): 휴직 효력일 이후 승인 대기 휴가 자동 취소
import { and, eq, gte, inArray } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { recordAudit } from "@/modules/auth";
import { type EventMessage, registerSubscriber } from "@/modules/events";
import { ensureDefaultLeaveTypes, syncEmployeeAnnualLeave } from "./leave-service";
import { attendanceLeaveRequests } from "./schema";
import { lockAttendanceEmployee } from "./service";

export const ATTENDANCE_SUBSCRIBER = "attendance";

export async function handleAttendanceEvent(tx: Tx, event: EventMessage): Promise<void> {
  if (event.kind === "subscription" && event.phase === "effective") {
    if (event.payload?.module !== "attendance") return;
    await ensureDefaultLeaveTypes(tx);
    await recordAudit(tx, {
      action: "attendance.leave.event_sync",
      targetType: "attendance_leave_type",
      detail: { eventId: event.id, kind: event.kind, phase: event.phase },
    });
    return;
  }

  if (event.subjectType !== "employee") return;
  const employeeId = event.subjectId;

  if (event.kind === "hire" && event.phase === "effective") {
    const res = await syncEmployeeAnnualLeave(tx, employeeId, event.effectiveDate);
    await recordAudit(tx, {
      action: "attendance.leave.event_sync",
      targetType: "attendance_leave_grant",
      detail: {
        eventId: event.id,
        kind: event.kind,
        employeeId,
        effectiveDate: event.effectiveDate,
        insertedCount: res.insertedCount,
      },
    });
    return;
  }

  if ((event.kind === "terminate" || event.kind === "leave") && event.phase === "effective") {
    await lockAttendanceEmployee(tx, employeeId);
    const targetStatuses: Array<"pending" | "approved"> =
      event.kind === "terminate" ? ["pending", "approved"] : ["pending"];
    const note =
      event.kind === "terminate" ? "퇴사 효력 발생으로 자동 취소" : "휴직 효력 발생으로 자동 취소";

    const cancelled = await tx
      .update(attendanceLeaveRequests)
      .set({
        status: "cancelled",
        decidedBy: null,
        decidedAt: null,
        decisionNote: note,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(attendanceLeaveRequests.employeeId, employeeId),
          inArray(attendanceLeaveRequests.status, targetStatuses),
          gte(attendanceLeaveRequests.endDate, event.effectiveDate),
        ),
      )
      .returning({ id: attendanceLeaveRequests.id });

    if (cancelled.length > 0) {
      await recordAudit(tx, {
        action: "attendance.leave.event_sync",
        targetType: "attendance_leave_request",
        targetId: cancelled[0].id,
        detail: {
          eventId: event.id,
          kind: event.kind,
          employeeId,
          effectiveDate: event.effectiveDate,
          cancelledCount: cancelled.length,
        },
      });
    }
  }
}

export function registerAttendanceEventSubscriber() {
  registerSubscriber(ATTENDANCE_SUBSCRIBER, handleAttendanceEvent, { module: "attendance" });
}
