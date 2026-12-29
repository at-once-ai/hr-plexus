import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assignRole, createUser, withContext, withUser } from "@/modules/auth";
import { addPersonnelAction } from "@/modules/core-hr";
import { startSubscription } from "@/modules/subscription";
import { PASSWORD, setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import {
  assignWorkType,
  clockIn,
  createWorkType,
  editAttendanceRecord,
  updateAttendanceSettings,
} from "./service";
import { getMyWeeklySummary, getTeamAttendanceStatus } from "./weekly-service";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;

// KST(UTC+9) 기준 시각 생성 보조
function kst(ymd: string, hhmm: string): Date {
  return new Date(`${ymd}T${hhmm}:00+09:00`);
}

beforeAll(async () => {
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  other = await setupAuthCompany(t.db);
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    (tx) =>
      startSubscription(tx, {
        module: "attendance",
        startDate: "2026-10-01",
        basis: "attendance-2-1b-test",
      }),
    { today: "2026-10-01" },
  );
});

afterAll(async () => {
  await t?.client.close();
});

describe("2-1b 주 52시간 관리·팀 근태 현황(A1·A4)", () => {
  it("미구독 고객사는 본인 주간 요약과 팀 현황이 모두 차단된다", async () => {
    await expect(other.as("a1", (tx) => getMyWeeklySummary(tx))).rejects.toThrow(/구독/);
    await expect(other.as("lead1", (tx) => getTeamAttendanceStatus(tx))).rejects.toThrow(/구독/);
  });

  it("본인 주간 집계는 근무 중 실시간 시간과 45/48/52시간 단계, 주 시작 요일, 선택적 근로시간제 표시를 정확히 반영한다", async () => {
    const flexType = await c.as("hrAll", (tx) =>
      createWorkType(tx, {
        code: "FLEX-2W",
        name: "선택적 2주",
        kind: "flexible",
        workDays: [1, 2, 3, 4, 5],
        startMinute: 540,
        endMinute: 1080,
        coreStartMinute: 600,
        coreEndMinute: 900,
        settlementWeeks: 2,
      }),
    );
    await c.as("hrAll", (tx) =>
      assignWorkType(tx, {
        employeeId: c.people.a1,
        workTypeId: flexType.id,
        effectiveFrom: "2026-10-01",
      }),
    );

    // 2026-10-26(월)~10-29(목) 매일 09:00~21:00 (총 12h - 법정휴게 1h = 11h = 660분 × 4일 = 2640분 = 44h)
    for (const day of ["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29"]) {
      await c.as("hrAll", (tx) =>
        editAttendanceRecord(tx, {
          employeeId: c.people.a1,
          workDate: day,
          clockInAt: kst(day, "09:00"),
          clockOutAt: kst(day, "21:00"),
          reason: "주 52시간 테스트 기록",
        }),
      );
    }

    // 10-30(금) 09:00 출근 → 14:00 기준(5h - 법정휴게 30분 = 270분 = 4h30m) → 누적 48h30m (warning)
    await c.as("a1", (tx) => clockIn(tx, { now: kst("2026-10-30", "09:00") }));
    const liveWarning = await c.as("a1", (tx) =>
      getMyWeeklySummary(tx, { now: kst("2026-10-30", "14:00") }),
    );
    expect(liveWarning.week).toMatchObject({
      start: "2026-10-26",
      end: "2026-11-01",
      isCurrent: true,
    });
    expect(liveWarning.flexible).toBe(true);
    expect(liveWarning.summary?.workingNow).toBe(true);
    expect(liveWarning.summary?.liveMinutes).toBe(270);
    expect(liveWarning.summary?.workedMinutes).toBe(2910);
    expect(liveWarning.summary?.over40Minutes).toBe(510);
    expect(liveWarning.summary?.remainingTo52Minutes).toBe(210);
    expect(liveWarning.summary?.level).toBe("warning");

    // 10-30 18:00 기준(9h - 법정휴게 1h = 480분 = 8h) → 누적 52h (critical)
    const liveCritical = await c.as("a1", (tx) =>
      getMyWeeklySummary(tx, { now: kst("2026-10-30", "18:00") }),
    );
    expect(liveCritical.summary?.workedMinutes).toBe(3120);
    expect(liveCritical.summary?.remainingTo52Minutes).toBe(0);
    expect(liveCritical.summary?.level).toBe("critical");

    // 주 시작 요일을 일요일(0)로 바꾸면 주간 범위가 10-25~10-31로 이동한다
    const baseSettings = {
      defaultPlaceRule: "remote" as const,
      ipRestrictionEnabled: false,
      allowedCidrs: [],
      locationRestrictionEnabled: false,
      allowedLocations: [],
    };
    await c.as("hrAll", (tx) => updateAttendanceSettings(tx, { ...baseSettings, weekStartDay: 0 }));
    const sunWeek = await c.as("a1", (tx) =>
      getMyWeeklySummary(tx, { now: kst("2026-10-30", "14:00") }),
    );
    expect(sunWeek.week).toMatchObject({ start: "2026-10-25", end: "2026-10-31" });
    await c.as("hrAll", (tx) => updateAttendanceSettings(tx, { ...baseSettings, weekStartDay: 1 }));
  });

  it("권한별 팀 현황 격리: 일반 구성원·시스템관리자 차단, 리더 하위 조직, 지정 범위 HR, 경영진 요약 전용(개인 식별 정보 비노출)", async () => {
    // 영업1팀 a2: 45시간(notice), 영업2팀 b1: 48시간(warning), 마케팅팀 m1: 40시간(ok)
    const seedHours = async (employeeId: string, days: [string, string, string][]) => {
      for (const [d, start, end] of days) {
        await c.as("hrAll", (tx) =>
          editAttendanceRecord(tx, {
            employeeId,
            workDate: d,
            clockInAt: kst(d, start),
            clockOutAt: kst(d, end),
            reason: "팀 현황 시드",
          }),
        );
      }
    };
    await seedHours(c.people.a2, [
      ["2026-10-26", "09:00", "19:00"], // 9h
      ["2026-10-27", "09:00", "19:00"], // 9h
      ["2026-10-28", "09:00", "19:00"], // 9h
      ["2026-10-29", "09:00", "19:00"], // 9h
      ["2026-10-30", "09:00", "19:00"], // 9h => 45h (notice)
    ]);
    await seedHours(c.people.b1, [
      ["2026-10-26", "09:00", "21:00"], // 11h
      ["2026-10-27", "09:00", "21:00"], // 11h
      ["2026-10-28", "09:00", "21:00"], // 11h
      ["2026-10-29", "09:00", "21:00"], // 11h
      ["2026-10-30", "09:00", "13:30"], // 4h => 48h (warning)
    ]);
    await seedHours(c.people.m1, [
      ["2026-10-26", "09:00", "18:00"],
      ["2026-10-27", "09:00", "18:00"],
      ["2026-10-28", "09:00", "18:00"],
      ["2026-10-29", "09:00", "18:00"],
      ["2026-10-30", "09:00", "18:00"], // 40h (ok)
    ]);

    const now = kst("2026-10-30", "18:00");

    // 1) 일반 구성원(a1) · 시스템관리자(admin): 팀 현황 비공개
    const memberView = await c.as("a1", (tx) => getTeamAttendanceStatus(tx, { now }));
    expect(memberView.access).toBe("none");
    const adminView = await c.as("admin", (tx) => getTeamAttendanceStatus(tx, { now }));
    expect(adminView.access).toBe("none");

    // 2) 영업1팀 리더(lead1): 영업1팀 팀원(a1, a2)만 보이고 본인(lead1)·영업2팀(b1)·마케팅팀(m1)은 제외
    const lead1View = await c.as("lead1", (tx) => getTeamAttendanceStatus(tx, { now }));
    expect(lead1View.access).toBe("detail");
    if (lead1View.access !== "detail") throw new Error("expected detail");
    const lead1Ids = lead1View.members.map((m) => m.employeeId);
    expect(lead1Ids).toContain(c.people.a1);
    expect(lead1Ids).toContain(c.people.a2);
    expect(lead1Ids).not.toContain(c.people.lead1);
    expect(lead1Ids).not.toContain(c.people.b1);
    expect(lead1Ids).not.toContain(c.people.m1);
    expect(lead1View.alertCounts).toEqual({ notice: 1, warning: 0, critical: 1 });
    // 위험도 내림차순 정렬: a1(critical)이 a2(notice)보다 먼저
    expect(lead1View.members[0]?.employeeId).toBe(c.people.a1);

    // 3) 지정 범위 HR(hrSales): 영업본부 하위(divHead, lead1, a1, a2, lead2, b1)만 보이고 마케팅팀(m1)은 제외
    const hrSalesView = await c.as("hrSales", (tx) => getTeamAttendanceStatus(tx, { now }));
    expect(hrSalesView.access).toBe("detail");
    if (hrSalesView.access !== "detail") throw new Error("expected detail");
    const hrSalesIds = hrSalesView.members.map((m) => m.employeeId);
    expect(hrSalesIds).toContain(c.people.a1);
    expect(hrSalesIds).toContain(c.people.b1);
    expect(hrSalesIds).not.toContain(c.people.m1);
    expect(hrSalesView.companyWide).toBe(false);
    expect(hrSalesView.alertCounts).toEqual({ notice: 1, warning: 1, critical: 1 });

    // 4) 경영진(exec): 전사 조직별 요약만 반환, 개인 식별 목록(members)은 항상 빈 배열
    const execView = await c.as("exec", (tx) => getTeamAttendanceStatus(tx, { now }));
    expect(execView.access).toBe("summary");
    if (execView.access !== "summary") throw new Error("expected summary");
    expect(execView.companyWide).toBe(true);
    expect(execView.members).toEqual([]);
    expect(execView.orgSummary.length).toBeGreaterThanOrEqual(3);
    expect(execView.alertCounts).toEqual({ notice: 1, warning: 1, critical: 1 });

    // 5) 전사 HR(hrAll): 전사 조직 요약 + 상세 목록 모두 조회 가능
    const hrAllView = await c.as("hrAll", (tx) => getTeamAttendanceStatus(tx, { now }));
    expect(hrAllView.access).toBe("detail");
    if (hrAllView.access !== "detail") throw new Error("expected detail");
    expect(hrAllView.companyWide).toBe(true);
    expect(hrAllView.members.map((m) => m.employeeId)).toContain(c.people.m1);

    // 6) 이전 주 이동(refDate)은 비어 있고 잘못된 날짜 형식은 거부한다
    const prevView = await c.as("lead1", (tx) =>
      getTeamAttendanceStatus(tx, { now, refDate: "2026-10-19" }),
    );
    expect(prevView.access).toBe("detail");
    if (prevView.access !== "detail") throw new Error("expected detail");
    expect(prevView.week).toMatchObject({
      start: "2026-10-19",
      end: "2026-10-25",
      isCurrent: false,
    });
    expect(prevView.alertCounts).toEqual({ notice: 0, warning: 0, critical: 0 });
    await expect(
      c.as("lead1", (tx) => getTeamAttendanceStatus(tx, { now, refDate: "2026-99-99" })),
    ).rejects.toThrow(/YYYY-MM-DD/);
    await expect(
      c.as("lead1", (tx) => getTeamAttendanceStatus(tx, { now, refDate: "0001-01-01" })),
    ).rejects.toThrow(/1970-01-01/);
    await expect(
      c.as("lead1", (tx) => getTeamAttendanceStatus(tx, { now, refDate: "9999-12-28" })),
    ).rejects.toThrow(/2100-12-31/);
  });

  it("겸직·미연결 계정·휴직/퇴사자 경계: lead2(리더+범위HR), 리더+경영진 겸직, 사원 미연결 계정, 휴직 포함·퇴사 제외", async () => {
    const now = kst("2026-10-30", "18:00");

    // 1) 지정 범위 HR + 리더 겸직(lead2: 영업2팀 리더 + 마케팅팀 지정 범위 HR)
    const lead2View = await c.as("lead2", (tx) => getTeamAttendanceStatus(tx, { now }));
    expect(lead2View.access).toBe("detail");
    if (lead2View.access !== "detail") throw new Error("expected detail");
    const lead2Ids = lead2View.members.map((m) => m.employeeId);
    expect(lead2Ids).toContain(c.people.b1);
    expect(lead2Ids).toContain(c.people.m1);
    expect(lead2Ids).toContain(c.people.m2);
    expect(lead2Ids).not.toContain(c.people.lead2);
    expect(lead2Ids).not.toContain(c.people.a1);
    expect(lead2View.companyWide).toBe(false);

    // 2) 리더 + 경영진 겸직(lead1에 executive 추가): 상세는 영업1팀만, orgSummary와 alertCounts는 전사 일치
    await c.as("admin", (tx) => assignRole(tx, c.users.lead1, { role: "executive" }));
    const dualView = await c.as("lead1", (tx) => getTeamAttendanceStatus(tx, { now }));
    expect(dualView.access).toBe("detail");
    if (dualView.access !== "detail") throw new Error("expected detail");
    expect(dualView.companyWide).toBe(true);
    const dualMemberIds = dualView.members.map((m) => m.employeeId);
    expect(dualMemberIds).toContain(c.people.a1);
    expect(dualMemberIds).not.toContain(c.people.b1);
    expect(dualMemberIds).not.toContain(c.people.m1);
    // 상단 alertCounts가 전사 orgSummary 합계와 일치한다(영업2팀 b1 warning 포함)
    const orgWarningSum = dualView.orgSummary.reduce((acc, o) => acc + o.warning, 0);
    const orgCriticalSum = dualView.orgSummary.reduce((acc, o) => acc + o.critical, 0);
    expect(dualView.alertCounts.warning).toBe(orgWarningSum);
    expect(dualView.alertCounts.critical).toBe(orgCriticalSum);
    expect(dualView.alertCounts.warning).toBeGreaterThanOrEqual(1);

    // 3) 사원 미연결 계정(sysadmin 및 역할 없는 미연결 계정): 근태 설정·주간 요약·팀 현황 모두 비공개
    await expect(c.as("admin", (tx) => getMyWeeklySummary(tx, { now }))).rejects.toThrow(/권한/);
    const unlinkedUserId = await c.as("admin", async (tx) => {
      const { userId } = await createUser(tx, {
        email: `unlinked-user@${c.domain}`,
        password: PASSWORD,
        mustChangePassword: false,
      });
      return userId;
    });
    await expect(
      withUser(
        t.db,
        { tenantId: c.tenantId, userId: unlinkedUserId },
        (tx) => getMyWeeklySummary(tx, { now }),
        { today: TODAY },
      ),
    ).rejects.toThrow(/권한/);
    const unlinkedTeam = await withUser(
      t.db,
      { tenantId: c.tenantId, userId: unlinkedUserId },
      (tx) => getTeamAttendanceStatus(tx, { now }),
      { today: TODAY },
    );
    expect(unlinkedTeam.access).toBe("none");

    // 4) 휴직자(m2) 포함, 퇴사자(t1) 제외
    await c.run(async (tx) => {
      await approved(
        tx,
        "2026-10-05",
        async (changeId) => {
          await addPersonnelAction(tx, changeId, c.people.m2, {
            status: "leave",
            leaveEndDate: "2026-11-30",
          });
          await addPersonnelAction(tx, changeId, c.people.t1, {
            status: "terminated",
          });
        },
        "personnel",
      );
    });
    const afterStatusView = await c.as("hrAll", (tx) => getTeamAttendanceStatus(tx, { now }));
    expect(afterStatusView.access).toBe("detail");
    if (afterStatusView.access !== "detail") throw new Error("expected detail");
    const hrAllIds = afterStatusView.members.map((m) => m.employeeId);
    expect(hrAllIds).toContain(c.people.m2);
    expect(hrAllIds).not.toContain(c.people.t1);
  });
});
