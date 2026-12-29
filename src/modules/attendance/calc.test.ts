import { describe, expect, it } from "vitest";
import {
  calculateWorkBreakdown,
  extractTrustedAttendanceIp,
  haversineMeters,
  isValidCidr,
  localDateTimeToUtc,
  matchAllowedLocation,
  matchesAllowedCidrs,
} from "./calc";

describe("2-1a 근태 계산·IP CIDR·위치 반경 순수 로직(A2·A3·A7)", () => {
  it("근로기준법 제54조 법정 휴게(4시간 30분·8시간 60분)와 소정·연장 시간을 정확히 계산한다", () => {
    const nineToSix = calculateWorkBreakdown({
      clockInAt: new Date("2026-12-28T00:00:00Z"), // KST 09:00
      clockOutAt: new Date("2026-12-28T09:00:00Z"), // KST 18:00 (540m)
      workDate: "2026-12-28", // 월요일
      timezone: "Asia/Seoul",
      rule: { workDays: [1, 2, 3, 4, 5], autoBreakStatutory: true, fixedBreakMinutes: 0 },
      manualBreakMinutes: 0,
    });
    expect(nineToSix).toEqual({
      appliedBreakMinutes: 60,
      workedMinutes: 480,
      regularMinutes: 480,
      overtimeMinutes: 0,
      nightMinutes: 0,
      holidayMinutes: 0,
    });

    const nineToEight = calculateWorkBreakdown({
      clockInAt: new Date("2026-12-28T00:00:00Z"), // KST 09:00
      clockOutAt: new Date("2026-12-28T11:00:00Z"), // KST 20:00 (660m)
      workDate: "2026-12-28",
      timezone: "Asia/Seoul",
      rule: { workDays: [1, 2, 3, 4, 5], autoBreakStatutory: true, fixedBreakMinutes: 0 },
      manualBreakMinutes: 0,
    });
    expect(nineToEight).toEqual({
      appliedBreakMinutes: 60,
      workedMinutes: 600,
      regularMinutes: 480,
      overtimeMinutes: 120,
      nightMinutes: 0,
      holidayMinutes: 0,
    });

    const halfDay = calculateWorkBreakdown({
      clockInAt: new Date("2026-12-28T00:00:00Z"), // KST 09:00
      clockOutAt: new Date("2026-12-28T04:30:00Z"), // KST 13:30 (270m)
      workDate: "2026-12-28",
      timezone: "Asia/Seoul",
      rule: { workDays: [1, 2, 3, 4, 5], autoBreakStatutory: true, fixedBreakMinutes: 0 },
      manualBreakMinutes: 0,
    });
    expect(halfDay.appliedBreakMinutes).toBe(30);
    expect(halfDay.workedMinutes).toBe(240);
  });

  it("야간 교대(자정 넘김 22:00~익일 07:00)와 비소정근로일(휴일) 근로를 정확히 분리 집계한다", () => {
    const nightShift = calculateWorkBreakdown({
      clockInAt: new Date("2026-12-28T13:00:00Z"), // KST 22:00
      clockOutAt: new Date("2026-12-28T22:00:00Z"), // KST 익일 07:00 (540m)
      workDate: "2026-12-28",
      timezone: "Asia/Seoul",
      rule: { workDays: [1, 2, 3, 4, 5], autoBreakStatutory: true, fixedBreakMinutes: 0 },
      manualBreakMinutes: 0,
    });
    expect(nightShift.workedMinutes).toBe(480);
    expect(nightShift.nightMinutes).toBe(480); // 22:00~06:00 전체 480분 (workedMinutes 상한)
    expect(nightShift.holidayMinutes).toBe(0);

    const sundayWork = calculateWorkBreakdown({
      clockInAt: new Date("2026-12-27T01:00:00Z"), // KST 10:00 (일요일)
      clockOutAt: new Date("2026-12-27T06:00:00Z"), // KST 15:00 (300m)
      workDate: "2026-12-27", // 일요일
      timezone: "Asia/Seoul",
      rule: { workDays: [1, 2, 3, 4, 5], autoBreakStatutory: true, fixedBreakMinutes: 0 },
      manualBreakMinutes: 0,
    });
    expect(sundayWork).toEqual({
      appliedBreakMinutes: 30,
      workedMinutes: 270,
      regularMinutes: 0,
      overtimeMinutes: 0,
      nightMinutes: 0,
      holidayMinutes: 270,
    });
  });

  it("IPv4·IPv6 CIDR 검증 및 신뢰 프록시 헤더만 허용(X-Forwarded-For 무시)한다", () => {
    expect(isValidCidr("203.0.113.0/24")).toBe(true);
    expect(isValidCidr("2001:db8::/32")).toBe(true);
    expect(isValidCidr("203.0.113.10/33")).toBe(false);
    expect(isValidCidr("not-an-ip")).toBe(false);

    expect(matchesAllowedCidrs("203.0.113.42", ["203.0.113.0/24"])).toBe(true);
    expect(matchesAllowedCidrs("198.51.100.5", ["203.0.113.0/24"])).toBe(false);
    expect(matchesAllowedCidrs("2001:db8:abcd::1", ["2001:db8::/32"])).toBe(true);

    const token = `${"a".repeat(43)}=`;
    const spoofed = new Headers({ "x-forwarded-for": "203.0.113.42" });
    expect(extractTrustedAttendanceIp(spoofed, token)).toBeNull();

    const wrongToken = new Headers({
      "x-attendance-proxy-token": `${"b".repeat(43)}=`,
      "x-attendance-client-ip": "203.0.113.42",
    });
    expect(extractTrustedAttendanceIp(wrongToken, token)).toBeNull();

    const valid = new Headers({
      "x-attendance-proxy-token": token,
      "x-attendance-client-ip": "203.0.113.42",
    });
    expect(extractTrustedAttendanceIp(valid, token)).toBe("203.0.113.42");
  });

  it("Haversine 반경 판정과 고객사 시간대 UTC 변환(익일 포함)이 정확하다", () => {
    const office = [{ id: "1", name: "강남 본사", lat: 37.5012, lng: 127.0396, radiusMeters: 200 }];
    expect(haversineMeters(37.5012, 127.0396, 37.5015, 127.0396)).toBeLessThan(50);
    expect(matchAllowedLocation({ lat: 37.5015, lng: 127.0396 }, office)?.name).toBe("강남 본사");
    expect(matchAllowedLocation({ lat: 37.55, lng: 127.0396 }, office)).toBeNull();

    const kstNine = localDateTimeToUtc("2026-12-28", "09:00", "Asia/Seoul", false);
    expect(kstNine?.toISOString()).toBe("2026-12-28T00:00:00.000Z");
    const kstNextSeven = localDateTimeToUtc("2026-12-28", "07:00", "Asia/Seoul", true);
    expect(kstNextSeven?.toISOString()).toBe("2026-12-28T22:00:00.000Z");
  });
});
