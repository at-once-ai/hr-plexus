"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import {
  AttendanceError,
  adjustAnnualLeave,
  cancelLeaveRequest,
  createLeaveType,
  decideLeaveRequest,
  ensureDefaultLeaveTypes,
  type LeaveUnit,
  requestLeave,
  syncAllAnnualLeave,
  toggleLeaveType,
} from "@/modules/attendance";
import { withSession } from "@/modules/auth";
import { requireSession } from "../../../session";

export type LeaveActionState = { ok: boolean; message?: string; error?: string };

function mapError(error: unknown): LeaveActionState {
  if (error instanceof AttendanceError) {
    return { ok: false, error: error.message };
  }
  return { ok: false, error: "요청 처리 중 오류가 발생했습니다. 입력값과 권한을 확인해 주세요." };
}

function revalidateLeave() {
  revalidatePath("/attendance/leave");
  revalidatePath("/attendance");
}

export async function requestLeaveAction(
  _prev: LeaveActionState,
  formData: FormData,
): Promise<LeaveActionState> {
  try {
    const session = await requireSession();
    const leaveTypeId = String(formData.get("leaveTypeId") ?? "").trim();
    const startDate = String(formData.get("startDate") ?? "").trim();
    const endDate = String(formData.get("endDate") ?? "").trim() || startDate;
    const rawUnit = String(formData.get("unit") ?? "day").trim();
    const unit: LeaveUnit = rawUnit === "half_am" || rawUnit === "half_pm" ? rawUnit : "day";
    const reason = String(formData.get("reason") ?? "");

    await withSession(getDb(), session, (tx) =>
      requestLeave(tx, { leaveTypeId, startDate, endDate, unit, reason }),
    );
    revalidateLeave();
    return { ok: true, message: "휴가 신청이 접수되었습니다." };
  } catch (error) {
    return mapError(error);
  }
}

export async function cancelLeaveAction(
  _prev: LeaveActionState,
  formData: FormData,
): Promise<LeaveActionState> {
  try {
    const session = await requireSession();
    const requestId = String(formData.get("requestId") ?? "").trim();
    await withSession(getDb(), session, (tx) => cancelLeaveRequest(tx, requestId));
    revalidateLeave();
    return { ok: true, message: "휴가 신청을 취소했습니다." };
  } catch (error) {
    return mapError(error);
  }
}

export async function decideLeaveAction(
  _prev: LeaveActionState,
  formData: FormData,
): Promise<LeaveActionState> {
  try {
    const session = await requireSession();
    const requestId = String(formData.get("requestId") ?? "").trim();
    const rawDecision = String(formData.get("decision") ?? "").trim();
    if (rawDecision !== "approved" && rawDecision !== "rejected") {
      throw new AttendanceError("INVALID_INPUT", "승인 또는 반려 선택값이 올바르지 않습니다.");
    }
    const decision = rawDecision;
    const note = String(formData.get("note") ?? "").trim() || null;

    await withSession(getDb(), session, (tx) =>
      decideLeaveRequest(tx, { requestId, decision, note }),
    );
    revalidateLeave();
    return {
      ok: true,
      message: decision === "approved" ? "휴가 신청을 승인했습니다." : "휴가 신청을 반려했습니다.",
    };
  } catch (error) {
    return mapError(error);
  }
}

export async function seedDefaultLeaveTypesAction(
  _prev: LeaveActionState,
): Promise<LeaveActionState> {
  try {
    const session = await requireSession();
    await withSession(getDb(), session, (tx) => ensureDefaultLeaveTypes(tx));
    revalidateLeave();
    return { ok: true, message: "기본 휴가 유형 4종(연차·병가·경조사·공가)을 준비했습니다." };
  } catch (error) {
    return mapError(error);
  }
}

export async function createLeaveTypeAction(
  _prev: LeaveActionState,
  formData: FormData,
): Promise<LeaveActionState> {
  try {
    const session = await requireSession();
    const code = String(formData.get("code") ?? "");
    const name = String(formData.get("name") ?? "");
    const isAnnual = formData.get("isAnnual") === "on";
    const paid = formData.get("paid") === "on";
    const allowHalfDay = formData.get("allowHalfDay") === "on";
    const maxRaw = String(formData.get("maxDaysPerRequest") ?? "").trim();
    const maxDaysPerRequest = maxRaw ? Number(maxRaw) : null;

    await withSession(getDb(), session, (tx) =>
      createLeaveType(tx, { code, name, isAnnual, paid, allowHalfDay, maxDaysPerRequest }),
    );
    revalidateLeave();
    return { ok: true, message: "휴가 유형을 등록했습니다." };
  } catch (error) {
    return mapError(error);
  }
}

export async function toggleLeaveTypeAction(
  _prev: LeaveActionState,
  formData: FormData,
): Promise<LeaveActionState> {
  try {
    const session = await requireSession();
    const leaveTypeId = String(formData.get("leaveTypeId") ?? "").trim();
    const active = String(formData.get("active") ?? "") === "true";
    await withSession(getDb(), session, (tx) => toggleLeaveType(tx, leaveTypeId, active));
    revalidateLeave();
    return {
      ok: true,
      message: active ? "휴가 유형을 사용 중으로 전환했습니다." : "휴가 유형을 중지했습니다.",
    };
  } catch (error) {
    return mapError(error);
  }
}

export async function syncAllAnnualLeaveAction(_prev: LeaveActionState): Promise<LeaveActionState> {
  try {
    const session = await requireSession();
    const res = await withSession(getDb(), session, (tx) => syncAllAnnualLeave(tx));
    revalidateLeave();
    return {
      ok: true,
      message: `전사 ${res.scannedEmployees}명 점검 완료 (${res.employeesUpdated}명, ${res.totalInserted}건 신규 부여).`,
    };
  } catch (error) {
    return mapError(error);
  }
}

export async function adjustAnnualLeaveAction(
  _prev: LeaveActionState,
  formData: FormData,
): Promise<LeaveActionState> {
  try {
    const session = await requireSession();
    const employeeId = String(formData.get("employeeId") ?? "").trim();
    const daysNum = Number(formData.get("days") ?? "0");
    const deltaTenths = Math.round(daysNum * 10);
    const effectiveFrom = String(formData.get("effectiveFrom") ?? "").trim();
    const expiresOn = String(formData.get("expiresOn") ?? "").trim();
    const note = String(formData.get("note") ?? "");

    await withSession(getDb(), session, (tx) =>
      adjustAnnualLeave(tx, { employeeId, deltaTenths, effectiveFrom, expiresOn, note }),
    );
    revalidateLeave();
    return { ok: true, message: "연차 조정 내역을 반영했습니다." };
  } catch (error) {
    return mapError(error);
  }
}
