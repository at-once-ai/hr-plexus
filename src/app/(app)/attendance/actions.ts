"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getDb } from "@/db/client";
import {
  AttendanceError,
  assignPlaceRule,
  assignWorkType,
  type CheckPlace,
  type ClockStep,
  cancelCorrectionRequest,
  clock,
  createWorkType,
  decideCorrectionRequest,
  decidePlaceCheck,
  editAttendanceRecord,
  type LocationConsentAction,
  localDateTimeToUtc,
  type PlaceRule,
  requestCorrection,
  setLocationConsent,
  toggleWorkType,
  updateAttendanceSettings,
} from "@/modules/attendance";
import { AccessDeniedError, AuthError, withSession } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { requireSession } from "../../session";

export type AttendanceActionState = { ok?: string; error?: string };

function readStr(form: FormData, key: string, max = 500): string {
  const val = form.get(key);
  if (typeof val !== "string" || val.length > max) {
    throw new AttendanceError("INVALID_INPUT", "입력 값을 확인해 주세요.");
  }
  return val;
}

function readOptionalInt(form: FormData, key: string): number | null {
  const raw = form.get(key);
  if (typeof raw !== "string" || !raw.trim()) return null;
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new AttendanceError("INVALID_INPUT", "숫자 입력 형식을 확인해 주세요.");
  }
  return Number(raw.trim());
}

function parseHhmmToMinute(hhmm: string, nextDay = false): number {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) {
    throw new AttendanceError("INVALID_INPUT", "시각은 HH:MM 형식으로 입력해 주세요.");
  }
  const [h, m] = hhmm.split(":").map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) {
    throw new AttendanceError("INVALID_INPUT", "시각 범위가 올바르지 않습니다.");
  }
  return (nextDay ? 1440 : 0) + h * 60 + m;
}

function toUserError(error: unknown): AttendanceActionState {
  if (
    error instanceof AttendanceError ||
    error instanceof AuthError ||
    error instanceof AccessDeniedError
  ) {
    return { error: error.message };
  }
  return { error: "처리하지 못했습니다. 입력 내용과 권한을 확인한 뒤 다시 시도해 주세요." };
}

function parseOptionalCoords(form: FormData): { lat: number; lng: number } | null {
  const latRaw = form.get("lat");
  const lngRaw = form.get("lng");
  if (
    typeof latRaw !== "string" ||
    typeof lngRaw !== "string" ||
    !latRaw.trim() ||
    !lngRaw.trim()
  ) {
    return null;
  }
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

export type ClockActionState = AttendanceActionState & { step?: ClockStep; message?: string };

function readOptional(form: FormData, key: string, max: number): string | null {
  return form.has(key) ? readStr(form, key, max) : null;
}

export async function clockAction(form: FormData): Promise<ClockActionState> {
  const session = await requireSession();
  try {
    const kind = readStr(form, "kind", 16);
    if (kind !== "clock_in" && kind !== "clock_out") {
      throw new AttendanceError("INVALID_INPUT", "유효하지 않은 체크 요청입니다.");
    }
    const consent = readOptional(form, "consent", 16);
    if (consent !== null) {
      if (consent !== "agreed" && consent !== "declined") {
        throw new AttendanceError("INVALID_INPUT", "동의 여부를 확인해 주세요.");
      }
      await withSession(getDb(), session, (tx) => setLocationConsent(tx, consent));
    }
    const ctx = {
      source: form.get("source") === "mobile" ? ("mobile" as const) : ("web" as const),
      headers: await headers(),
      coords: parseOptionalCoords(form),
      place: readOptional(form, "place", 16) as CheckPlace | null,
      reason: readOptional(form, "reason", 320),
      manualBreakMinutes: readOptionalInt(form, "manualBreakMinutes") ?? 0,
    };
    const outcome = await withSession(getDb(), session, (tx) => clock(tx, kind, ctx));
    if (!outcome.record) return { step: outcome.step, message: outcome.message };
    revalidatePath("/attendance", "layout");
    revalidatePath("/");
    const done = kind === "clock_in" ? "출근을 기록했습니다." : "퇴근을 기록했습니다.";
    return { ok: outcome.needsApproval ? `${done} 장소 사유는 승인을 기다립니다.` : done };
  } catch (error) {
    return toUserError(error);
  }
}

export async function locationConsentAction(
  _: AttendanceActionState,
  form: FormData,
): Promise<AttendanceActionState> {
  const session = await requireSession();
  try {
    const action = readStr(form, "action", 16) as LocationConsentAction;
    await withSession(getDb(), session, (tx) => setLocationConsent(tx, action));
    revalidatePath("/attendance", "layout");
    return {
      ok:
        action === "agreed"
          ? "위치 확인에 동의했습니다."
          : action === "paused"
            ? "위치 확인을 잠시 멈췄습니다."
            : action === "declined"
              ? "위치 확인에 동의하지 않았습니다."
              : "동의를 철회하고 위치 확인 기록을 지웠습니다.",
    };
  } catch (error) {
    return toUserError(error);
  }
}

export async function correctionAction(
  _: AttendanceActionState,
  form: FormData,
): Promise<AttendanceActionState> {
  const session = await requireSession();
  try {
    const op = readStr(form, "op", 24);
    await withSession(getDb(), session, async (tx) => {
      const tenant = await getTenant(tx);
      if (op === "request") {
        const workDate = readStr(form, "workDate", 12);
        const inTime = readStr(form, "clockInTime", 8);
        const outTime = readStr(form, "clockOutTime", 8).trim();
        const outNextDay = form.get("clockOutNextDay") === "on";
        const breakMinutes = readOptionalInt(form, "breakMinutes") ?? 0;
        const reason = readStr(form, "reason", 320);
        const clockInAt = localDateTimeToUtc(workDate, inTime, tenant.timezone, false);
        if (!clockInAt) throw new AttendanceError("INVALID_INPUT", "출근 시각을 확인해 주세요.");
        const clockOutAt = outTime
          ? localDateTimeToUtc(workDate, outTime, tenant.timezone, outNextDay)
          : null;
        if (outTime && !clockOutAt) {
          throw new AttendanceError("INVALID_INPUT", "퇴근 시각을 확인해 주세요.");
        }
        await requestCorrection(tx, {
          workDate,
          requestedClockInAt: clockInAt,
          requestedClockOutAt: clockOutAt,
          requestedBreakMinutes: breakMinutes,
          reason,
        });
      } else if (op === "cancel") {
        await cancelCorrectionRequest(tx, readStr(form, "requestId", 40));
      } else if (op === "approve" || op === "reject") {
        const noteVal = form.get("note");
        await decideCorrectionRequest(tx, {
          requestId: readStr(form, "requestId", 40),
          decision: op === "approve" ? "approved" : "rejected",
          note: typeof noteVal === "string" ? noteVal : null,
        });
      } else if (op === "place_approve" || op === "place_reject") {
        await decidePlaceCheck(tx, {
          checkId: readStr(form, "checkId", 40),
          decision: op === "place_approve" ? "approved" : "rejected",
          note: readOptional(form, "note", 320),
        });
      } else if (op === "hr_edit") {
        const employeeId = readStr(form, "employeeId", 40);
        const workDate = readStr(form, "workDate", 12);
        const inTime = readStr(form, "clockInTime", 8);
        const outTime = readStr(form, "clockOutTime", 8).trim();
        const outNextDay = form.get("clockOutNextDay") === "on";
        const breakMinutes = readOptionalInt(form, "breakMinutes") ?? 0;
        const reason = readStr(form, "reason", 320);
        const clockInAt = localDateTimeToUtc(workDate, inTime, tenant.timezone, false);
        if (!clockInAt) throw new AttendanceError("INVALID_INPUT", "출근 시각을 확인해 주세요.");
        const clockOutAt = outTime
          ? localDateTimeToUtc(workDate, outTime, tenant.timezone, outNextDay)
          : null;
        if (outTime && !clockOutAt) {
          throw new AttendanceError("INVALID_INPUT", "퇴근 시각을 확인해 주세요.");
        }
        await editAttendanceRecord(tx, {
          employeeId,
          workDate,
          clockInAt,
          clockOutAt,
          manualBreakMinutes: breakMinutes,
          reason,
        });
      } else {
        throw new AttendanceError("INVALID_INPUT", "처리 종류를 확인해 주세요.");
      }
    });
    revalidatePath("/attendance", "layout");
    return { ok: "요청을 처리했습니다." };
  } catch (error) {
    return toUserError(error);
  }
}

export async function settingsAction(
  _: AttendanceActionState,
  form: FormData,
): Promise<AttendanceActionState> {
  const session = await requireSession();
  try {
    const op = readStr(form, "op", 32);
    await withSession(getDb(), session, async (tx) => {
      if (op === "create_work_type") {
        const kind = readStr(form, "kind", 20) as "fixed" | "staggered" | "flexible" | "shift";
        const workDays = form
          .getAll("workDays")
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n));
        const startMinute = parseHhmmToMinute(readStr(form, "startTime", 8), false);
        const endMinute = parseHhmmToMinute(
          readStr(form, "endTime", 8),
          form.get("endNextDay") === "on",
        );
        const flexMinRaw = (form.get("flexStartMin") as string | null)?.trim() ?? "";
        const flexMaxRaw = (form.get("flexStartMax") as string | null)?.trim() ?? "";
        const coreStartRaw = (form.get("coreStartTime") as string | null)?.trim() ?? "";
        const coreEndRaw = (form.get("coreEndTime") as string | null)?.trim() ?? "";

        await createWorkType(tx, {
          code: readStr(form, "code", 40),
          name: readStr(form, "name", 80),
          kind,
          workDays,
          startMinute,
          endMinute,
          flexStartMin: flexMinRaw ? parseHhmmToMinute(flexMinRaw) : null,
          flexStartMax: flexMaxRaw ? parseHhmmToMinute(flexMaxRaw) : null,
          coreStartMinute: coreStartRaw ? parseHhmmToMinute(coreStartRaw) : null,
          coreEndMinute: coreEndRaw ? parseHhmmToMinute(coreEndRaw) : null,
          settlementWeeks: readOptionalInt(form, "settlementWeeks"),
          autoBreakStatutory: form.get("autoBreakStatutory") === "on",
          fixedBreakMinutes: readOptionalInt(form, "fixedBreakMinutes") ?? 0,
        });
      } else if (op === "toggle_work_type") {
        await toggleWorkType(tx, readStr(form, "workTypeId", 40), form.get("active") === "true");
      } else if (op === "assign_work_type") {
        const noteVal = form.get("note");
        await assignWorkType(tx, {
          employeeId: readStr(form, "employeeId", 40),
          workTypeId: readStr(form, "workTypeId", 40),
          effectiveFrom: readStr(form, "effectiveFrom", 12),
          startMinute: form.has("startTime")
            ? parseHhmmToMinute(readStr(form, "startTime", 8))
            : null,
          note: typeof noteVal === "string" ? noteVal : null,
        });
      } else if (op === "assign_place_rule") {
        await assignPlaceRule(tx, {
          employeeId: readStr(form, "employeeId", 40),
          rule: readStr(form, "rule", 16) as PlaceRule,
          effectiveFrom: readStr(form, "effectiveFrom", 12),
          note: readOptional(form, "note", 220),
        });
      } else if (op === "update_settings") {
        const weekStartDay = readOptionalInt(form, "weekStartDay") ?? 1;
        const ipRestrictionEnabled = form.get("ipRestrictionEnabled") === "on";
        const cidrsRaw = readStr(form, "allowedCidrs", 2000);
        const allowedCidrs = cidrsRaw
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const locationRestrictionEnabled = form.get("locationRestrictionEnabled") === "on";
        const locationsRaw = readStr(form, "allowedLocationsJson", 8000).trim();
        let allowedLocations: Array<{
          id?: string;
          name: string;
          lat: number;
          lng: number;
          radiusMeters: number;
        }> = [];
        if (locationsRaw) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(locationsRaw);
          } catch {
            throw new AttendanceError("INVALID_INPUT", "사업장 위치 JSON 형식을 확인해 주세요.");
          }
          if (!Array.isArray(parsed)) {
            throw new AttendanceError(
              "INVALID_INPUT",
              "사업장 위치 목록은 배열 형식이어야 합니다.",
            );
          }
          allowedLocations = parsed;
        }
        const annualLeaveBasis =
          form.get("annualLeaveBasis") === "fiscal_year" ? "fiscal_year" : "hire_date";

        await updateAttendanceSettings(tx, {
          weekStartDay,
          ipRestrictionEnabled,
          allowedCidrs,
          locationRestrictionEnabled,
          allowedLocations,
          annualLeaveBasis,
          defaultPlaceRule: readStr(form, "defaultPlaceRule", 16) as PlaceRule,
        });
      } else {
        throw new AttendanceError("INVALID_INPUT", "설정 작업 종류를 확인해 주세요.");
      }
    });
    revalidatePath("/attendance", "layout");
    return { ok: "설정을 저장했습니다." };
  } catch (error) {
    return toUserError(error);
  }
}
