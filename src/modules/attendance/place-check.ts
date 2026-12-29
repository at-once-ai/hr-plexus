// 2-1e 출퇴근 체크 때의 장소 판정(PRD 5.3 L2~L4, L6, L7).
import { and, desc, eq, gte, isNull, lte, or } from "drizzle-orm";
import { attendanceLocationEnabled, attendanceProxyConfig } from "@/config/env";
import type { Tx } from "@/db/client";
import { extractTrustedAttendanceIp, matchAllowedLocation, matchesAllowedCidrs } from "./calc";
import { assertCleanText } from "./common";
import { AttendanceError } from "./errors";
import { CHECK_PLACE_LABELS } from "./labels";
import {
  type AllowedLocation,
  attendanceLocationConsents,
  attendanceLocationUsages,
  attendancePlaceAssignments,
  type CheckPlace,
  type LocationConsentAction,
  type PlaceRule,
} from "./schema";

export type ClockContext = {
  now?: Date;
  source?: "web" | "mobile";
  headers?: Headers | null;
  coords?: { lat: number; lng: number } | null;
  proxyToken?: string | null;
  manualBreakMinutes?: number;
  // 혼합 규칙에서 고른 장소
  place?: CheckPlace | null;
  // 사업장 확인이 안 될 때 적은 사유
  reason?: string | null;
};

// 화면이 이어서 할 일: 위치 한 번 확인, 위치 동의 묻기, 사유 받기
export type ClockStep = "location" | "consent" | "reason";

export type PlaceResult = {
  rule: PlaceRule;
  place: CheckPlace | null;
  verified: boolean;
  ipVerified: boolean | null;
  locationVerified: boolean | null;
  locationLabel: string | null;
  reason: string | null;
};

type PlaceSettings = {
  ipRestrictionEnabled: boolean;
  allowedCidrs: string[];
  locationRestrictionEnabled: boolean;
  allowedLocations: AllowedLocation[];
  defaultPlaceRule: PlaceRule;
};

export async function effectivePlaceRule(
  tx: Tx,
  employeeId: string,
  workDate: string,
  settings: Pick<PlaceSettings, "defaultPlaceRule">,
): Promise<PlaceRule> {
  const [row] = await tx
    .select({ rule: attendancePlaceAssignments.rule })
    .from(attendancePlaceAssignments)
    .where(
      and(
        eq(attendancePlaceAssignments.employeeId, employeeId),
        lte(attendancePlaceAssignments.effectiveFrom, workDate),
        or(
          isNull(attendancePlaceAssignments.effectiveTo),
          gte(attendancePlaceAssignments.effectiveTo, workDate),
        ),
      ),
    )
    .orderBy(desc(attendancePlaceAssignments.effectiveFrom))
    .limit(1);
  return row?.rule ?? settings.defaultPlaceRule;
}

export async function myLocationConsent(
  tx: Tx,
  employeeId: string,
): Promise<LocationConsentAction | null> {
  const [row] = await tx
    .select({ action: attendanceLocationConsents.action })
    .from(attendanceLocationConsents)
    .where(eq(attendanceLocationConsents.employeeId, employeeId))
    .orderBy(desc(attendanceLocationConsents.id))
    .limit(1);
  return row?.action ?? null;
}

export async function evaluatePlace(
  tx: Tx,
  kind: "clock_in" | "clock_out",
  input: { employeeId: string; workDate: string; settings: PlaceSettings; ctx: ClockContext },
): Promise<PlaceResult | { step: ClockStep; message: string }> {
  const { employeeId, settings, ctx } = input;
  const rule = await effectivePlaceRule(tx, employeeId, input.workDate, settings);
  let place: CheckPlace | null = null;
  if (rule === "office") place = "office";
  else if (rule === "hybrid") {
    if (!ctx.place || !Object.hasOwn(CHECK_PLACE_LABELS, ctx.place)) {
      throw new AttendanceError("INVALID_INPUT", "사무실·재택·외근 중 일하는 곳을 골라 주세요.");
    }
    place = ctx.place;
  }
  const base: PlaceResult = {
    rule,
    place,
    verified: false,
    ipVerified: null,
    locationVerified: null,
    locationLabel: null,
    reason: null,
  };
  if (place !== "office") return base;

  // 네트워크가 맞으면 위치는 묻지도 쓰지도 않는다(L3).
  if (settings.ipRestrictionEnabled) {
    const token =
      ctx.proxyToken !== undefined ? ctx.proxyToken : (attendanceProxyConfig()?.proxyToken ?? null);
    const ip = extractTrustedAttendanceIp(ctx.headers, token);
    if (ip && matchesAllowedCidrs(ip, settings.allowedCidrs)) {
      return { ...base, verified: true, ipVerified: true };
    }
  }

  const locationOn = settings.locationRestrictionEnabled && attendanceLocationEnabled();
  const consent = locationOn ? await myLocationConsent(tx, employeeId) : null;
  let checkedLocation = false;
  if (locationOn && consent === "agreed" && ctx.coords) {
    const matched = matchAllowedLocation(ctx.coords, settings.allowedLocations);
    await tx
      .insert(attendanceLocationUsages)
      .values({ employeeId, purpose: kind, matched: matched !== null });
    if (matched) {
      return { ...base, verified: true, locationVerified: true, locationLabel: matched.name };
    }
    checkedLocation = true;
  }

  if (ctx.reason?.trim()) {
    return { ...base, reason: assertCleanText(ctx.reason, "사유", 2, 300) };
  }
  if (locationOn && !checkedLocation) {
    if (consent === "agreed")
      return { step: "location", message: "사업장 반경 안인지 현재 위치를 확인합니다." };
    if (consent === null)
      return { step: "consent", message: "사업장 확인에 위치를 쓰려면 먼저 동의가 필요합니다." };
  }
  return {
    step: "reason",
    message: checkedLocation
      ? "등록된 사업장 반경 밖입니다. 사유를 적으면 지금 시각으로 기록하고 승인을 요청합니다."
      : "사업장에서 체크하는지 확인하지 못했습니다. 사유를 적으면 지금 시각으로 기록하고 승인을 요청합니다.",
  };
}
