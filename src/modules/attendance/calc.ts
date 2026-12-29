import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { AllowedLocation } from "./schema";

export {
  formatDurationMinutes,
  formatMinuteOfDay,
  WEEKDAY_LABELS,
  WORK_TYPE_KIND_LABELS,
  type WorkTypeKind,
} from "./labels";

export type WorkTypeRule = {
  workDays: number[];
  autoBreakStatutory: boolean;
  fixedBreakMinutes: number;
};

export type WorkBreakdown = {
  appliedBreakMinutes: number;
  workedMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  nightMinutes: number;
  holidayMinutes: number;
};

// 지정 시간대 기준 YYYY-MM-DD 날짜 계산
export function localDateInTimezone(at: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function formatTimeInTimezone(at: Date | null | undefined, timezone: string): string {
  if (!at) return "—";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

// 현지 날짜(YYYY-MM-DD)와 시각(HH:MM)을 고객사 시간대 기준 UTC Date로 변환한다.
export function localDateTimeToUtc(
  ymd: string,
  hhmm: string,
  timezone: string,
  nextDay = false,
): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [y, m, d] = ymd.split("-").map(Number);
  const [h, min] = hhmm.split(":").map(Number);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  const targetUtc = Date.UTC(y, m - 1, d + (nextDay ? 1 : 0), h, min, 0, 0);
  const readOffsetMs = (instantMs: number) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(instantMs));
    const num = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
    const asUtc = Date.UTC(
      num("year"),
      num("month") - 1,
      num("day"),
      num("hour") % 24,
      num("minute"),
      num("second"),
      0,
    );
    return asUtc - instantMs;
  };
  const firstGuess = targetUtc - readOffsetMs(targetUtc);
  const refined = targetUtc - readOffsetMs(firstGuess);
  return new Date(refined);
}

// YYYY-MM-DD의 요일 (0=일 ~ 6=토)
export function dayOfWeekUtcDate(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// 근로기준법 제54조 기본 휴게(4시간 이상 30분, 8시간 이상 60분) 및 연장·야간(22:00~06:00)·휴일 분 단위 계산
export function calculateWorkBreakdown(input: {
  clockInAt: Date | null;
  clockOutAt: Date | null;
  workDate: string;
  timezone: string;
  rule: WorkTypeRule | null;
  manualBreakMinutes: number;
}): WorkBreakdown {
  if (!input.clockInAt || !input.clockOutAt) {
    return {
      appliedBreakMinutes: Math.max(0, Math.min(480, Math.floor(input.manualBreakMinutes))),
      workedMinutes: 0,
      regularMinutes: 0,
      overtimeMinutes: 0,
      nightMinutes: 0,
      holidayMinutes: 0,
    };
  }
  const grossMinutes = Math.floor(
    (input.clockOutAt.getTime() - input.clockInAt.getTime()) / 60_000,
  );
  if (grossMinutes <= 0 || grossMinutes > 1440) {
    return {
      appliedBreakMinutes: 0,
      workedMinutes: 0,
      regularMinutes: 0,
      overtimeMinutes: 0,
      nightMinutes: 0,
      holidayMinutes: 0,
    };
  }
  const autoBreak = input.rule ? input.rule.autoBreakStatutory : true;
  const fixedBreak = input.rule ? input.rule.fixedBreakMinutes : 0;
  const statutoryBreak = autoBreak ? (grossMinutes >= 480 ? 60 : grossMinutes >= 240 ? 30 : 0) : 0;
  const manualBreak = Math.max(0, Math.min(480, Math.floor(input.manualBreakMinutes)));
  const appliedBreakMinutes = Math.min(
    grossMinutes,
    Math.max(manualBreak, statutoryBreak, fixedBreak),
  );
  const workedMinutes = Math.max(0, grossMinutes - appliedBreakMinutes);

  // 야간 근로(현지 시각 22:00~06:00) 분 단위 정확 합산(최대 workedMinutes, 포매터 1회 생성)
  const hourFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: input.timezone,
    hour: "2-digit",
    hourCycle: "h23",
  });
  let rawNight = 0;
  const startMs = input.clockInAt.getTime();
  for (let i = 0; i < grossMinutes; i++) {
    const hour = Number(hourFmt.format(new Date(startMs + i * 60_000))) % 24;
    if (hour >= 22 || hour < 6) rawNight++;
  }
  const nightMinutes = Math.min(workedMinutes, rawNight);

  const workDays = input.rule?.workDays ?? [1, 2, 3, 4, 5];
  const dow = dayOfWeekUtcDate(input.workDate);
  const isHolidayWork = !workDays.includes(dow);

  if (isHolidayWork) {
    return {
      appliedBreakMinutes,
      workedMinutes,
      regularMinutes: 0,
      overtimeMinutes: 0,
      nightMinutes,
      holidayMinutes: workedMinutes,
    };
  }
  const regularMinutes = Math.min(workedMinutes, 480);
  const overtimeMinutes = Math.max(0, workedMinutes - 480);
  return {
    appliedBreakMinutes,
    workedMinutes,
    regularMinutes,
    overtimeMinutes,
    nightMinutes,
    holidayMinutes: 0,
  };
}

function parseIpv4(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function parseIpv6(ip: string): bigint | null {
  const lower = ip.toLowerCase();
  const halves = lower.split("::");
  if (halves.length > 2) return null;
  const expandSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (const token of tokens) {
      if (token.includes(".")) {
        const v4 = parseIpv4(token);
        if (v4 === null) return null;
        out.push(Number((v4 >> 16n) & 0xffffn), Number(v4 & 0xffffn));
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };
  const left = expandSide(halves[0]);
  const right = halves.length === 2 ? expandSide(halves[1]) : [];
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;
  const groups = [...left, ...Array(Math.max(0, missing)).fill(0), ...right];
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const g of groups) value = (value << 16n) | BigInt(g);
  return value;
}

export function isValidCidr(raw: string): boolean {
  const trimmed = raw.trim();
  const slash = trimmed.indexOf("/");
  const ip = slash === -1 ? trimmed : trimmed.slice(0, slash);
  const ver = isIP(ip);
  if (ver === 0) return false;
  if (slash === -1) return true;
  const prefixText = trimmed.slice(slash + 1);
  if (!/^\d{1,3}$/.test(prefixText)) return false;
  const prefix = Number(prefixText);
  return ver === 4 ? prefix >= 0 && prefix <= 32 : prefix >= 0 && prefix <= 128;
}

export function matchesAllowedCidrs(clientIp: string, allowedCidrs: string[]): boolean {
  const ver = isIP(clientIp);
  if (ver === 0) return false;
  const ipVal = ver === 4 ? parseIpv4(clientIp) : parseIpv6(clientIp);
  if (ipVal === null) return false;
  const bits = ver === 4 ? 32n : 128n;

  for (const raw of allowedCidrs) {
    const trimmed = raw.trim();
    const slash = trimmed.indexOf("/");
    const netIp = slash === -1 ? trimmed : trimmed.slice(0, slash);
    if (isIP(netIp) !== ver) continue;
    const prefix = slash === -1 ? Number(bits) : Number(trimmed.slice(slash + 1));
    if (!Number.isInteger(prefix) || prefix < 0 || BigInt(prefix) > bits) continue;
    const netVal = ver === 4 ? parseIpv4(netIp) : parseIpv6(netIp);
    if (netVal === null) continue;
    const shift = bits - BigInt(prefix);
    if (shift === bits || ipVal >> shift === netVal >> shift) return true;
  }
  return false;
}

export function extractTrustedAttendanceIp(
  headers: Headers | null | undefined,
  expectedProxyToken: string | null,
): string | null {
  if (!headers || !expectedProxyToken) return null;
  const received = Buffer.from(headers.get("x-attendance-proxy-token") ?? "");
  const expected = Buffer.from(expectedProxyToken);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  const ip = (headers.get("x-attendance-client-ip") ?? "").trim();
  return isIP(ip) ? ip : null;
}

// Haversine 거리(m) 계산. 사원 좌표는 메모리에서 판정 후 즉시 폐기하고 DB에 저장하지 않는다.
export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function matchAllowedLocation(
  coords: { lat: number; lng: number } | null | undefined,
  locations: AllowedLocation[],
): AllowedLocation | null {
  if (!coords) return null;
  if (
    !Number.isFinite(coords.lat) ||
    !Number.isFinite(coords.lng) ||
    coords.lat < -90 ||
    coords.lat > 90 ||
    coords.lng < -180 ||
    coords.lng > 180
  ) {
    return null;
  }
  for (const loc of locations) {
    if (haversineMeters(coords.lat, coords.lng, loc.lat, loc.lng) <= loc.radiusMeters) {
      return loc;
    }
  }
  return null;
}
