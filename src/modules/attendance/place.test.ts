import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { attendanceLocationEnabled } from "@/config/env";
import { assignRole, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { startSubscription } from "@/modules/subscription";
import { proxy } from "@/proxy";
import { setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { getAttendanceHomeWidget } from "./compliance-service";
import { createLeaveType, decideLeaveRequest, requestLeave } from "./leave-service";
import {
  assignPlaceRule,
  decidePlaceCheck,
  listMyLocationUsages,
  listPendingPlaceChecks,
  listPlaceAssignments,
  purgeExpiredLocation,
  setLocationConsent,
} from "./place-service";
import { punctualityOf, settlementWindow } from "./punctuality";
import { attendanceRecords } from "./schema";
import {
  assignWorkType,
  type ClockContext,
  clock,
  clockIn,
  clockPanelState,
  createWorkType,
  editAttendanceRecord,
  getMyAttendanceOverview,
  type UpdateSettingsInput,
  updateAttendanceSettings,
} from "./service";
import { getTeamAttendanceStatus } from "./weekly-service";

type User = Parameters<Awaited<ReturnType<typeof setupAuthCompany>>["as"]>[0];
let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;

const token = randomBytes(32).toString("base64");
const network = new Headers({
  "x-attendance-proxy-token": token,
  "x-attendance-client-ip": "203.0.113.10",
});
const inside = { lat: 37.5013, lng: 127.0396 };
const outside = { lat: 37.55, lng: 127.0396 };
const both: UpdateSettingsInput = {
  weekStartDay: 1,
  defaultPlaceRule: "office",
  ipRestrictionEnabled: true,
  allowedCidrs: ["203.0.113.0/24"],
  locationRestrictionEnabled: true,
  allowedLocations: [{ name: "강남 본사", lat: 37.5012, lng: 127.0396, radiusMeters: 1000 }],
};
const at = (day: string, time: string) => new Date(`${day}T${time}:00+09:00`);
const check = (who: User, kind: "clock_in" | "clock_out", ctx: ClockContext) =>
  c.as(who, (tx) => clock(tx, kind, { proxyToken: token, ...ctx }));

beforeAll(async () => {
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  other = await setupAuthCompany(t.db);
  for (const company of [c, other]) {
    await withContext(
      t.db,
      company.tenantId,
      { kind: "system" },
      (tx) =>
        startSubscription(tx, { module: "attendance", startDate: "2026-10-01", basis: "place" }),
      { today: "2026-10-01" },
    );
  }
});

afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await t?.client.close();
});

describe("2-1e 근무 형태별 출퇴근 체크", () => {
  it("확인 방법 없이 출근 전용·혼합을 쓸 수 없고, 배정 권한은 담당 HR에게만 있다", async () => {
    const none = {
      ...both,
      ipRestrictionEnabled: false,
      locationRestrictionEnabled: false,
    };
    await expect(c.as("hrAll", (tx) => updateAttendanceSettings(tx, none))).rejects.toThrow(
      /하나 이상 켜야/,
    );
    const rule = { employeeId: c.people.a1, effectiveFrom: "2026-10-01" };
    await expect(
      c.as("hrAll", (tx) => assignPlaceRule(tx, { ...rule, rule: "office" })),
    ).rejects.toThrow(/먼저 켜/);
    await c.as("hrAll", (tx) => updateAttendanceSettings(tx, both));
    for (const who of ["a1", "lead1", "admin", "exec"] as const) {
      await expect(
        c.as(who, (tx) => assignPlaceRule(tx, { ...rule, rule: "remote" })),
      ).rejects.toThrow(/권한이 없습니다/);
    }
    // 화면을 거치지 않은 직접 쓰기도 DB가 막는다
    await expect(
      c.as("a1", (tx) =>
        tx.execute(
          sql`insert into attendance_place_assignments (employee_id, rule, effective_from) values (${c.people.a1}::uuid, 'remote', '2026-10-01')`,
        ),
      ),
    ).rejects.toThrow();
    await c.as("hrAll", (tx) => assignPlaceRule(tx, { ...rule, rule: "hybrid" }));
    await c.as("hrAll", (tx) =>
      assignPlaceRule(tx, { ...rule, rule: "office", effectiveFrom: "2026-10-20" }),
    );
    const rows = await c.as("a1", (tx) => listPlaceAssignments(tx));
    expect(rows.map((r) => [r.rule, r.effectiveFrom, r.effectiveTo])).toEqual([
      ["office", "2026-10-20", null],
      ["hybrid", "2026-10-01", "2026-10-19"],
    ]);
    expect(await other.as("hrAll", (tx) => listPlaceAssignments(tx))).toEqual([]);
    await expect(
      c.as("hrAll", (tx) => updateAttendanceSettings(tx, { ...none, defaultPlaceRule: "remote" })),
    ).rejects.toThrow(/모두 끌 수 없습니다/);
  });

  it("혼합: 장소를 골라야 하고 재택은 위치를 묻거나 쓰지 않는다", async () => {
    await expect(check("a1", "clock_in", { now: at("2026-10-14", "09:00") })).rejects.toThrow(
      /골라 주세요/,
    );
    const home = await check("a1", "clock_in", {
      now: at("2026-10-14", "09:00"),
      place: "home",
      coords: inside,
    });
    expect(home).toMatchObject({ needsApproval: false, record: { locationVerified: null } });
    await check("a1", "clock_out", { now: at("2026-10-14", "18:00"), place: "field" });
    expect(await c.as("a1", (tx) => listMyLocationUsages(tx))).toEqual([]);
  });

  it("네트워크 → 동의 → 위치 → 사유 순서로 묻고, 동의 전 좌표는 쓰지 않는다", async () => {
    const now = at("2026-10-15", "09:00");
    const office = { now, place: "office" as const };
    expect(await check("a1", "clock_in", { ...office, coords: inside })).toMatchObject({
      step: "consent",
    });
    await c.as("a1", (tx) => setLocationConsent(tx, "agreed"));
    expect(await check("a1", "clock_in", office)).toMatchObject({ step: "location" });
    expect(await check("a1", "clock_in", { ...office, coords: outside })).toMatchObject({
      step: "reason",
      message: expect.stringMatching(/반경 밖/),
    });
    const ok = await check("a1", "clock_in", { ...office, coords: inside });
    expect(ok.record).toMatchObject({ locationVerified: true, locationLabel: "강남 본사" });
    const out = await check("a1", "clock_out", {
      ...office,
      now: at("2026-10-15", "18:00"),
      headers: network,
      coords: outside,
    });
    expect(out.record).toMatchObject({ ipVerified: true });
    // 기록되지 않은 시도(반경 밖)도 이용 기록에 남고, 네트워크로 통과한 퇴근은 남지 않는다
    const usages = await c.as("a1", (tx) => listMyLocationUsages(tx));
    expect(usages.map((u) => [u.purpose, u.matched])).toEqual([
      ["clock_in", true],
      ["clock_in", false],
    ]);
    // 본인 말고는 전사 HR·리더·관리자도 동의와 이용 기록을 볼 수 없다
    for (const who of ["hrAll", "lead1", "admin"] as const) {
      const seen = await c.as(who, (tx) =>
        tx.execute(
          sql`select 1 from attendance_location_usages union all select 1 from attendance_location_consents`,
        ),
      );
      expect(seen.rows).toHaveLength(0);
    }
  });

  it("멈춤·철회하면 위치를 쓰지 않고, 철회는 시각만 남기고 위치 기록을 지운다", async () => {
    const office = { now: at("2026-10-16", "09:00"), place: "office" as const, coords: inside };
    await c.as("a1", (tx) => setLocationConsent(tx, "paused"));
    expect(await check("a1", "clock_in", office)).toMatchObject({ step: "reason" });
    expect(await c.as("a1", (tx) => listMyLocationUsages(tx))).toHaveLength(2);
    await c.as("a1", (tx) => setLocationConsent(tx, "withdrawn"));
    expect(await c.as("a1", (tx) => listMyLocationUsages(tx))).toEqual([]);
    const overview = await c.as("a1", (tx) =>
      getMyAttendanceOverview(tx, at("2026-10-16", "09:00")),
    );
    const kept = overview.recentRecords.find((r) => r.workDate === "2026-10-15");
    expect(kept).toMatchObject({ locationVerified: null, locationLabel: null, workedMinutes: 480 });
    expect(overview.place?.consent).toBe("withdrawn");
    const logs = JSON.stringify(await c.run((tx) => tx.select().from(auditLogs)));
    for (const secret of [
      "37.5013",
      "127.0396",
      "강남 본사",
      "203.0.113.10",
      "withdrawn",
      "paused",
      '"home"',
    ]) {
      expect(logs).not.toContain(secret);
    }
  });

  it("사유를 적으면 시각을 기록하고 리더·담당 HR만 승인하며 본인은 할 수 없다", async () => {
    const saved = await check("a1", "clock_in", {
      now: at("2026-10-16", "09:00"),
      place: "office",
      reason: "거래처로 바로 출근",
    });
    expect(saved.record).toBeTruthy();
    expect(saved).toMatchObject({ needsApproval: true });
    expect(await c.as("a1", (tx) => listPendingPlaceChecks(tx))).toEqual([]);
    for (const who of ["admin", "exec", "lead2", "m2"] as const) {
      expect(await c.as(who, (tx) => listPendingPlaceChecks(tx))).toEqual([]);
    }
    expect(await other.as("hrAll", (tx) => listPendingPlaceChecks(tx))).toEqual([]);
    const [item] = await c.as("lead1", (tx) => listPendingPlaceChecks(tx));
    expect(item).toMatchObject({ reason: "거래처로 바로 출근", kind: "clock_in" });
    await expect(
      c.as("a1", (tx) => decidePlaceCheck(tx, { checkId: item.id, decision: "approved" })),
    ).rejects.toThrow(/스스로/);
    const forged = await c.as("a1", (tx) =>
      tx.execute(
        sql`update attendance_place_checks set status = 'approved', decided_by = app_user_id(), decided_at = now() where id = ${item.id}::uuid returning id`,
      ),
    );
    expect(forged.rows).toHaveLength(0);
    await expect(
      c.as("lead1", (tx) =>
        tx.execute(
          sql`update attendance_place_checks set reason = '바꾼 사유' where id = ${item.id}::uuid`,
        ),
      ),
    ).rejects.toThrow();
    await expect(
      c.as("lead1", (tx) => decidePlaceCheck(tx, { checkId: item.id, decision: "rejected" })),
    ).rejects.toThrow(/이유/);
    await c.as("lead1", (tx) => decidePlaceCheck(tx, { checkId: item.id, decision: "approved" }));
    await expect(
      c.as("hrAll", (tx) => decidePlaceCheck(tx, { checkId: item.id, decision: "approved" })),
    ).rejects.toThrow(/이미 처리/);
  });

  it("위치 확인을 끈 환경에서는 좌표를 무시하고 사유로만 체크하며 설정도 켤 수 없다", async () => {
    await c.as("m2", (tx) => setLocationConsent(tx, "agreed"));
    vi.stubEnv("ATTENDANCE_LOCATION_MODE", "disabled");
    expect(
      await check("m2", "clock_in", { now: at("2026-10-15", "09:00"), coords: inside }),
    ).toMatchObject({ step: "reason" });
    expect(await c.as("m2", (tx) => listMyLocationUsages(tx))).toEqual([]);
    await expect(c.as("hrAll", (tx) => updateAttendanceSettings(tx, both))).rejects.toThrow(
      /제공하지 않습니다/,
    );
    // 네트워크를 끄고 위치만 켠 회사는 제공하지 않는 동안 출근 전용을 배정할 수 없다
    const setNetwork = (on: boolean) =>
      t.client.query("update attendance_settings set ip_restriction_enabled = $1", [on]);
    await setNetwork(false);
    await expect(
      c.as("hrAll", (tx) =>
        assignPlaceRule(tx, {
          employeeId: c.people.m2,
          rule: "office",
          effectiveFrom: "2026-11-01",
        }),
      ),
    ).rejects.toThrow(/먼저 켜/);
    await setNetwork(true);
    // 꺼져 있어도 철회는 할 수 있다
    await c.as("m2", (tx) => setLocationConsent(tx, "withdrawn"));
    await expect(c.as("m2", (tx) => setLocationConsent(tx, "agreed"))).rejects.toThrow();
  });

  it("운영 기본값은 꺼짐이고, 위치 권한은 켠 환경에서만 우리 사이트에 연다", () => {
    expect(attendanceLocationEnabled({ NODE_ENV: "production" })).toBe(false);
    expect(attendanceLocationEnabled({ NODE_ENV: "development" })).toBe(true);
    expect(() => attendanceLocationEnabled({ ATTENDANCE_LOCATION_MODE: "on" })).toThrow();
    const policy = () =>
      proxy(new NextRequest("http://localhost/")).headers.get("Permissions-Policy");
    vi.stubEnv("ATTENDANCE_LOCATION_MODE", "disabled");
    expect(policy()).toBe("camera=(), microphone=(), geolocation=()");
    vi.stubEnv("ATTENDANCE_LOCATION_MODE", "enabled");
    expect(policy()).toBe("camera=(), microphone=(), geolocation=(self)");
  });

  it("시차 배정 시각으로 지각·조퇴를 계산해 본인과 리더에게만 보인다", async () => {
    const type = await c.as("hrAll", (tx) =>
      createWorkType(tx, {
        code: "STAG",
        name: "시차",
        kind: "staggered",
        workDays: [1, 2, 3, 4, 5],
        startMinute: 540,
        endMinute: 1080,
        flexStartMin: 480,
        flexStartMax: 600,
      }),
    );
    const assign = { employeeId: c.people.a1, workTypeId: type.id, effectiveFrom: "2026-10-19" };
    await expect(
      c.as("hrAll", (tx) => assignWorkType(tx, { ...assign, startMinute: 660 })),
    ).rejects.toThrow(/08:00~10:00/);
    await c.as("hrAll", (tx) => assignWorkType(tx, { ...assign, startMinute: 600 }));
    const day = "2026-10-19";
    await c.as("a1", (tx) => clockIn(tx, { now: at(day, "10:12"), place: "home" }));
    await check("a1", "clock_out", { now: at(day, "18:30"), place: "home" });
    const now = at(day, "19:00");
    const mine = await c.as("a1", (tx) => getMyAttendanceOverview(tx, now));
    expect(mine.recentRecords.find((r) => r.workDate === day)?.punctuality).toEqual({
      lateMinutes: 12,
      earlyMinutes: 30,
    });
    const team = await c.as("lead1", (tx) => getTeamAttendanceStatus(tx, { now }));
    if (team.access === "none") throw new Error("리더는 팀 현황을 볼 수 있어야 한다");
    expect(team.members.find((m) => m.employeeId === c.people.a1)).toMatchObject({
      lateDays: 1,
      earlyDays: 1,
    });
  });

  it("유형·휴가·휴일별 지각 판정과 정산 기간 경계", () => {
    const base = {
      workDate: "2026-10-19",
      clockInAt: at("2026-10-19", "09:30"),
      clockOutAt: at("2026-10-19", "17:00"),
      timezone: "Asia/Seoul",
      workType: {
        kind: "fixed" as "fixed" | "flexible" | "shift",
        workDays: [1, 2, 3, 4, 5],
        startMinute: 540,
        endMinute: 1080,
      },
      assignedStartMinute: null,
      leaveUnits: [] as Array<"day" | "half_am" | "half_pm">,
    };
    expect(punctualityOf(base)).toEqual({ lateMinutes: 30, earlyMinutes: 60 });
    expect(punctualityOf({ ...base, leaveUnits: ["half_am"] })?.lateMinutes).toBe(0);
    expect(punctualityOf({ ...base, leaveUnits: ["half_pm"] })?.earlyMinutes).toBe(0);
    expect(punctualityOf({ ...base, leaveUnits: ["day"] })).toBeNull();
    expect(punctualityOf({ ...base, workDate: "2026-10-18" })).toBeNull();
    expect(punctualityOf({ ...base, workType: { ...base.workType, kind: "flexible" } })).toBeNull();
    // 야간 교대: 22:00~다음 날 07:00
    expect(
      punctualityOf({
        ...base,
        workType: { ...base.workType, kind: "shift", startMinute: 1320, endMinute: 1860 },
        clockInAt: at("2026-10-19", "22:05"),
        clockOutAt: at("2026-10-20", "06:50"),
      }),
    ).toEqual({ lateMinutes: 5, earlyMinutes: 10 });
    // 22시 근무자가 자정을 넘겨 출근하거나 0시 근무자가 전날 출근하면 하루치로 세지 않는다
    const shift = { ...base.workType, kind: "shift" as const };
    expect(
      punctualityOf({
        ...base,
        workType: { ...shift, startMinute: 1320, endMinute: 1860 },
        clockInAt: at("2026-10-19", "00:30"),
        clockOutAt: at("2026-10-19", "07:00"),
      }),
    ).toBeNull();
    expect(
      punctualityOf({
        ...base,
        workType: { ...shift, startMinute: 0, endMinute: 540 },
        clockInAt: at("2026-10-19", "23:50"),
        clockOutAt: at("2026-10-20", "09:00"),
      }),
    ).toBeNull();
    // 수요일에 배정한 2주 정산은 그 주 월요일부터 끊는다
    expect(settlementWindow("2026-10-14", 2, "2026-10-25", 1)).toEqual({
      start: "2026-10-12",
      end: "2026-10-25",
    });
    expect(settlementWindow("2026-10-14", 2, "2026-10-26", 1).start).toBe("2026-10-26");
  });

  it("HR 수정으로 퇴근을 비운 기록은 다시 체크하지 않고 정정으로 안내한다", async () => {
    const day = "2026-10-21";
    for (const [who, employeeId] of [
      ["a1", c.people.a1],
      ["hrAll", c.people.hrAll],
    ] as const) {
      const ctx = { place: "office" as const, headers: network };
      await check(who, "clock_in", { ...ctx, now: at(day, "09:00") });
      await check(who, "clock_out", { ...ctx, now: at(day, "12:00") });
      await c.as("hrAll", (tx) =>
        editAttendanceRecord(tx, {
          employeeId,
          workDate: day,
          clockInAt: at(day, "09:00"),
          clockOutAt: null,
          reason: "퇴근을 잘못 누름",
        }),
      );
      await expect(check(who, "clock_out", { ...ctx, now: at(day, "18:00") })).rejects.toThrow(
        /정정 요청으로/,
      );
    }
    // 퇴근 전에 출근 시각만 고친 기록도 위치를 묻기 전에 막고 단추 대신 안내를 보인다
    const next = "2026-10-22";
    const ctx = { place: "office" as const, headers: network };
    await check("lead1", "clock_in", { ...ctx, now: at(next, "09:00") });
    await c.as("hrAll", (tx) =>
      editAttendanceRecord(tx, {
        employeeId: c.people.lead1,
        workDate: next,
        clockInAt: at(next, "08:30"),
        clockOutAt: null,
        reason: "출근 시각 정정",
      }),
    );
    const late = check("lead1", "clock_out", { ...ctx, now: at(next, "18:00") });
    await expect(late).rejects.toThrow(/정정 요청으로/);
    const seen = await c.as("lead1", (tx) => getMyAttendanceOverview(tx, at(next, "18:00")));
    expect(clockPanelState(seen)).toMatchObject({ canClockOut: false, openWorkDate: next });
    // 다음 날 이른 출근은 막지 않고 어제 퇴근이 없다고 안내한다
    const early = at("2026-10-23", "08:10");
    const morning = await c.as("lead1", (tx) => getMyAttendanceOverview(tx, early));
    expect(clockPanelState(morning)).toMatchObject({ canClockIn: true, missedWorkDate: next });
    expect((await check("lead1", "clock_in", { ...ctx, now: early })).record?.workDate).toBe(
      "2026-10-23",
    );
  });

  it("승인된 반차를 DB에서 읽어 지각·조퇴에서 뺀다", async () => {
    const day = "2026-10-22";
    const type = await c.as("hrAll", (tx) =>
      createLeaveType(tx, {
        code: "PLACE",
        name: "시험 휴가",
        paid: true,
        allowHalfDay: true,
      }),
    );
    await check("a1", "clock_in", { headers: network, now: at(day, "14:00") });
    await check("a1", "clock_out", { headers: network, now: at(day, "19:00") });
    const seen = async () =>
      (await c.as("a1", (tx) => getMyAttendanceOverview(tx, at(day, "20:00")))).recentRecords.find(
        (r) => r.workDate === day,
      )?.punctuality;
    expect(await seen()).toEqual({ lateMinutes: 240, earlyMinutes: 0 });
    const leave = await c.as("a1", (tx) =>
      requestLeave(tx, {
        leaveTypeId: type.id,
        startDate: day,
        endDate: day,
        unit: "half_am",
        reason: "오전 반차",
      }),
    );
    // 승인 전에는 그대로다
    expect(await seen()).toEqual({ lateMinutes: 240, earlyMinutes: 0 });
    await c.as("lead1", (tx) =>
      decideLeaveRequest(tx, { requestId: leave.id, decision: "approved" }),
    );
    expect(await seen()).toEqual({ lateMinutes: 0, earlyMinutes: 0 });
  });

  it("사원과 연결된 관리자는 본인만 체크하고 다른 직원 근태는 보지 못한다", async () => {
    await c.as("admin", (tx) => assignRole(tx, c.users.m2, { role: "sysadmin" }));
    const now = at("2026-10-23", "09:00");
    const outcome = await check("m2", "clock_in", { now, headers: network });
    expect(outcome.record?.employeeId).toBe(c.people.m2);
    expect(await c.as("admin", (tx) => tx.select().from(attendanceRecords))).toEqual([]);
    const widget = await c.as("m2", (tx) => getAttendanceHomeWidget(tx, now));
    expect(widget?.clock?.canClockOut).toBe(true);
  });

  it("6개월이 지난 위치 확인 결과만 다른 고객사까지 지우고 시각은 남긴다", async () => {
    await other.as("hrAll", (tx) => updateAttendanceSettings(tx, both));
    await other.as("a1", (tx) => setLocationConsent(tx, "agreed"));
    for (const day of ["2026-10-14", "2026-10-15"]) {
      const ctx = (time: string) => ({ now: at(day, time), coords: inside });
      await other.as("a1", (tx) => clock(tx, "clock_in", ctx("09:00")));
      await other.as("a1", (tx) => clock(tx, "clock_out", ctx("18:00")));
    }
    // 첫날은 6개월에서 하루 지난 때, 둘째 날은 하루 남은 때로 옮긴다
    const mine = `tenant_id = '${other.tenantId}'`;
    await t.client.exec(`
      update attendance_records set clock_in_at = now() - interval '6 months' - interval '33 hours', clock_out_at = now() - interval '6 months' - interval '24 hours' where ${mine} and work_date = '2026-10-14';
      update attendance_records set clock_in_at = now() - interval '6 months' + interval '15 hours', clock_out_at = now() - interval '6 months' + interval '24 hours' where ${mine} and work_date = '2026-10-15';
      update attendance_location_usages set used_at = now() - interval '6 months' + interval '24 hours' where ${mine};
      update attendance_location_usages set used_at = now() - interval '6 months' - interval '24 hours' where id in (select id from attendance_location_usages where ${mine} order by id limit 2);`);
    await purgeExpiredLocation(t.db);
    const rows = await t.client.query(
      `select location_verified, location_label, worked_minutes from attendance_records where ${mine} order by work_date`,
    );
    expect(rows.rows).toEqual([
      { location_verified: null, location_label: null, worked_minutes: 480 },
      { location_verified: true, location_label: "강남 본사", worked_minutes: 480 },
    ]);
    expect(await other.as("a1", (tx) => listMyLocationUsages(tx))).toHaveLength(2);
  });

  it("0061은 제한을 켠 고객사만 출근 전용으로 옮긴다", async () => {
    const steps = readFileSync("src/db/migrations/0061_attendance_place_rules.sql", "utf8")
      .split("--> statement-breakpoint")
      .slice(0, 3);
    const migrated = async (ip: boolean, location: boolean) => {
      await t.client.exec("begin");
      try {
        await t.client.exec(`
          alter table attendance_settings drop column default_place_rule cascade;
          update attendance_settings set ip_restriction_enabled = ${ip}, location_restriction_enabled = ${location};`);
        for (const step of steps) await t.client.exec(step);
        const rows = await t.client.query<{ default_place_rule: string }>(
          "select distinct default_place_rule from attendance_settings",
        );
        return rows.rows.map((r) => r.default_place_rule);
      } finally {
        await t.client.exec("rollback");
      }
    };
    expect(await migrated(true, false)).toEqual(["office"]);
    expect(await migrated(false, true)).toEqual(["office"]);
    expect(await migrated(false, false)).toEqual(["remote"]);
  });
});
