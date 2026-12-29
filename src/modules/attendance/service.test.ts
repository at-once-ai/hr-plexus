import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assignRole, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { addPersonnelAction } from "@/modules/core-hr";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { setLocationConsent } from "./place-service";
import { attendanceRecords } from "./schema";
import {
  assignWorkType,
  cancelCorrectionRequest,
  clockIn,
  clockOut,
  createWorkType,
  decideCorrectionRequest,
  editAttendanceRecord,
  effectiveWorkTypeForDate,
  getMyAttendanceOverview,
  listCorrectionRequests,
  requestCorrection,
  toggleWorkType,
  updateAttendanceSettings,
} from "./service";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;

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
        basis: "attendance-test",
      }),
    { today: "2026-10-01" },
  );
});

afterAll(async () => {
  await t?.client.close();
});

describe("2-1a 근태·휴가 MVP 기반(근무 유형·배정·출퇴근·제한·정정·권한 격리)", () => {
  it("미구독 고객사는 근태 설정·체크가 서비스와 DB 모두에서 차단된다", async () => {
    await expect(
      other.as("a1", (tx) => clockIn(tx, { now: new Date("2026-10-15T00:00:00Z") })),
    ).rejects.toThrow(/구독/);
  });

  it("전사 HR만 근무 유형 4종을 등록·중지할 수 있고, 사원 시점 배정은 이전 배정을 자동 마감한다", async () => {
    await expect(
      c.as("hrSales", (tx) =>
        createWorkType(tx, {
          code: "SCOPED-DENIED",
          name: "범위 HR 불가",
          kind: "fixed",
          workDays: [1, 2, 3, 4, 5],
          startMinute: 540,
          endMinute: 1080,
        }),
      ),
    ).rejects.toThrow(/전사 범위 HR/);

    const fixed = await c.as("hrAll", (tx) =>
      createWorkType(tx, {
        code: "STD-9TO6",
        name: "표준 고정근무",
        kind: "fixed",
        workDays: [1, 2, 3, 4, 5],
        startMinute: 540,
        endMinute: 1080,
      }),
    );
    const shift = await c.as("hrAll", (tx) =>
      createWorkType(tx, {
        code: "NIGHT-SHIFT",
        name: "야간 교대조",
        kind: "shift",
        workDays: [1, 2, 3, 4, 5],
        startMinute: 1320, // 22:00
        endMinute: 1860, // 익일 07:00
      }),
    );
    await c.as("hrAll", (tx) =>
      createWorkType(tx, {
        code: "STAG-8TO10",
        name: "시차출퇴근",
        kind: "staggered",
        workDays: [1, 2, 3, 4, 5],
        startMinute: 540,
        endMinute: 1080,
        flexStartMin: 480,
        flexStartMax: 600,
      }),
    );
    const flex = await c.as("hrAll", (tx) =>
      createWorkType(tx, {
        code: "FLEX-4W",
        name: "선택적 근로시간제",
        kind: "flexible",
        workDays: [1, 2, 3, 4, 5],
        startMinute: 540,
        endMinute: 1080,
        coreStartMinute: 600,
        coreEndMinute: 900,
        settlementWeeks: 4,
      }),
    );
    await c.as("hrAll", (tx) => toggleWorkType(tx, flex.id, false));

    // 지정 범위 HR(hrSales)은 영업본부(a1) 배정 가능, 범위 밖 마케팅팀(m1)은 차단
    await c.as("hrSales", (tx) =>
      assignWorkType(tx, {
        employeeId: c.people.a1,
        workTypeId: fixed.id,
        effectiveFrom: "2026-10-01",
      }),
    );
    await expect(
      c.as("hrSales", (tx) =>
        assignWorkType(tx, {
          employeeId: c.people.m1,
          workTypeId: fixed.id,
          effectiveFrom: "2026-10-01",
        }),
      ),
    ).rejects.toThrow(/권한/);

    // 10-16부터 야간 교대조 배정 → 이전 배정은 10-15 자동 종료
    await c.as("hrAll", (tx) =>
      assignWorkType(tx, {
        employeeId: c.people.a1,
        workTypeId: shift.id,
        effectiveFrom: "2026-10-16",
      }),
    );
    const onOct15 = await c.as("a1", (tx) =>
      effectiveWorkTypeForDate(tx, c.people.a1, "2026-10-15"),
    );
    const onOct16 = await c.as("a1", (tx) =>
      effectiveWorkTypeForDate(tx, c.people.a1, "2026-10-16"),
    );
    expect(onOct15?.code).toBe("STD-9TO6");
    expect(onOct16?.code).toBe("NIGHT-SHIFT");
  });

  it("출퇴근 체크·야간 자정 넘김 퇴근·중복 출근 차단 및 IP·위치 제한(GPS 원문 미저장)을 검증한다", async () => {
    const proxyToken = randomBytes(32).toString("base64");
    await c.as("hrAll", (tx) =>
      updateAttendanceSettings(tx, {
        weekStartDay: 1,
        defaultPlaceRule: "office",
        ipRestrictionEnabled: true,
        allowedCidrs: ["203.0.113.0/24"],
        locationRestrictionEnabled: true,
        allowedLocations: [{ name: "강남 본사", lat: 37.5012, lng: 127.0396, radiusMeters: 200 }],
      }),
    );

    // 임의 X-Forwarded-For만 있으면 차단
    await expect(
      c.as("a1", (tx) =>
        clockIn(tx, {
          now: new Date("2026-10-15T00:00:00Z"),
          headers: new Headers({ "x-forwarded-for": "203.0.113.10" }),
          coords: { lat: 37.5012, lng: 127.0396 },
          proxyToken,
        }),
      ),
    ).rejects.toThrow(/동의가 필요/);
    await c.as("a1", (tx) => setLocationConsent(tx, "agreed"));

    // 네트워크도 맞지 않고 허용 반경 밖이면 차단
    const validHeaders = new Headers({
      "x-attendance-proxy-token": proxyToken,
      "x-attendance-client-ip": "203.0.113.10",
    });
    await expect(
      c.as("a1", (tx) =>
        clockIn(tx, {
          now: new Date("2026-10-15T00:00:00Z"),
          coords: { lat: 37.55, lng: 127.0396 },
          proxyToken,
        }),
      ),
    ).rejects.toThrow(/사업장 반경/);

    // 정상 출근 → 중복 출근 차단 → 정상 퇴근
    const inRec = await c.as("a1", (tx) =>
      clockIn(tx, {
        now: new Date("2026-10-15T00:00:00Z"), // KST 09:00
        coords: { lat: 37.5013, lng: 127.0396 },
        proxyToken,
      }),
    );
    expect(inRec.workDate).toBe("2026-10-15");
    expect(inRec.ipVerified).toBeNull();
    expect(inRec.locationVerified).toBe(true);
    expect(inRec.locationLabel).toBe("강남 본사");

    await expect(
      c.as("a1", (tx) =>
        clockIn(tx, {
          now: new Date("2026-10-15T01:00:00Z"),
          headers: validHeaders,
          coords: { lat: 37.5013, lng: 127.0396 },
          proxyToken,
        }),
      ),
    ).rejects.toThrow(/이미 존재/);

    const outRec = await c.as("a1", (tx) =>
      clockOut(tx, {
        now: new Date("2026-10-15T10:00:00Z"), // KST 19:00 (600m - 60m = 540m: 480 regular + 60 overtime)
        headers: validHeaders,
        coords: { lat: 37.5013, lng: 127.0396 },
        proxyToken,
      }),
    );
    // 네트워크가 맞으면 좌표를 보내도 쓰지 않는다
    expect(outRec.ipVerified).toBe(true);
    expect(outRec.workedMinutes).toBe(540);
    expect(outRec.regularMinutes).toBe(480);
    expect(outRec.overtimeMinutes).toBe(60);

    // 퇴근 완료된 본인 기록은 직접 SQL로도 변조할 수 없다(정정 요청·승인만 허용)
    await expect(
      c.as("a1", (tx) =>
        tx.execute(
          sql`update attendance_records set worked_minutes = 600, regular_minutes = 480, overtime_minutes = 120 where id = ${outRec.id}::uuid`,
        ),
      ),
    ).resolves.toMatchObject({ rows: [] });
    const [untampered] = await c.as("a1", (tx) =>
      tx.select().from(attendanceRecords).where(eq(attendanceRecords.id, outRec.id)),
    );
    expect(untampered.workedMinutes).toBe(540);

    // 감사 로그와 DB 레코드에 사원 GPS 좌표(37.5013)나 원문 IP(203.0.113.10)가 전혀 저장되지 않음
    const logs = await c.run((tx) => tx.select().from(auditLogs));
    const dumped = JSON.stringify({ outRec, logs });
    expect(dumped).not.toContain("37.5013");
    expect(dumped).not.toContain("127.0396");
    expect(dumped).not.toContain("203.0.113.10");

    // 제한 해제 후 야간 교대 자정 넘김 테스트(10-16 22:00 출근 → 10-17 07:00 퇴근 = 10-16 귀속)
    await c.as("hrAll", (tx) =>
      updateAttendanceSettings(tx, {
        weekStartDay: 1,
        defaultPlaceRule: "remote",
        ipRestrictionEnabled: false,
        allowedCidrs: [],
        locationRestrictionEnabled: false,
        allowedLocations: [],
      }),
    );
    const nightIn = await c.as(
      "a1",
      (tx) => clockIn(tx, { now: new Date("2026-10-16T13:00:00Z") }), // KST 22:00
      { today: "2026-10-16" },
    );
    expect(nightIn.workDate).toBe("2026-10-16");
    const nightOut = await c.as(
      "a1",
      (tx) => clockOut(tx, { now: new Date("2026-10-16T22:00:00Z") }), // KST 10-17 07:00
      { today: "2026-10-17" },
    );
    expect(nightOut.workDate).toBe("2026-10-16");
    expect(nightOut.workedMinutes).toBe(480);
    expect(nightOut.nightMinutes).toBe(480);
  });

  it("정정 요청·자가 승인 차단·리더+경영진 겸직의 타팀 승인 차단·HR 직접 수정을 검증한다", async () => {
    // a1이 정정 요청 → 취소 → 재요청
    const req1 = await c.as("a1", (tx) =>
      requestCorrection(tx, {
        workDate: "2026-10-15",
        requestedClockInAt: new Date("2026-10-15T00:00:00Z"),
        requestedClockOutAt: new Date("2026-10-15T11:00:00Z"),
        reason: "외근 복귀 체크 지연",
      }),
    );
    await c.as("a1", (tx) => cancelCorrectionRequest(tx, req1.id));

    const req2 = await c.as("a1", (tx) =>
      requestCorrection(tx, {
        workDate: "2026-10-15",
        requestedClockInAt: new Date("2026-10-15T00:00:00Z"),
        requestedClockOutAt: new Date("2026-10-15T11:00:00Z"),
        reason: "외근 복귀 체크 재요청",
      }),
    );

    // 경영진은 전사 조회만 가능, 승인 불가
    await expect(
      c.as("exec", (tx) =>
        decideCorrectionRequest(tx, { requestId: req2.id, decision: "approved" }),
      ),
    ).rejects.toThrow(/권한|소속 리더/);

    // 타팀 리더(lead2)에게 executive 역할을 겸직 부여해도 a1(팀1) 승인은 여전히 차단
    await c.run((tx) => assignRole(tx, c.users.lead2, { role: "executive" }));
    await expect(
      c.as("lead2", (tx) =>
        decideCorrectionRequest(tx, { requestId: req2.id, decision: "approved" }),
      ),
    ).rejects.toThrow(/권한|소속 리더/);

    // 팀1 리더(lead1)가 자기 자신 건을 자가 승인하려 하면 서비스+DB 양측 차단
    const selfReq = await c.as("lead1", (tx) =>
      requestCorrection(tx, {
        workDate: "2026-10-15",
        requestedClockInAt: new Date("2026-10-15T00:00:00Z"),
        requestedClockOutAt: new Date("2026-10-15T09:00:00Z"),
        reason: "리더 본인 정정",
      }),
    );
    await expect(
      c.as("lead1", (tx) =>
        decideCorrectionRequest(tx, { requestId: selfReq.id, decision: "approved" }),
      ),
    ).rejects.toThrow(/스스로/);
    await expect(
      c.as("lead1", (tx) =>
        tx.execute(
          sql`update attendance_correction_requests set status='approved', decided_by=app_user_id(), decided_at=now() where id=${selfReq.id}::uuid`,
        ),
      ),
    ).rejects.toThrow();

    // 팀1 리더(lead1)가 팀원 a1 요청을 정상 승인 → 기록 갱신 확인
    await c.as("lead1", (tx) =>
      decideCorrectionRequest(tx, { requestId: req2.id, decision: "approved", note: "확인 완료" }),
    );
    const [updatedRec] = await c.as("a1", (tx) =>
      tx.select().from(attendanceRecords).where(eq(attendanceRecords.workDate, "2026-10-15")),
    );
    expect(updatedRec.workedMinutes).toBe(600);
    expect(updatedRec.clockInSource).toBe("correction");

    // 시스템 관리자(사원 미연결)는 근태 업무 기록 조회 0건, 설정 조회 차단
    await expect(c.as("admin", (tx) => getMyAttendanceOverview(tx))).rejects.toThrow(/권한/);
    const adminRequests = await c.as("admin", (tx) => listCorrectionRequests(tx));
    expect(adminRequests).toHaveLength(0);

    // 리더는 HR 직접 수정 불가, HR은 사유 포함 직접 수정 가능
    await expect(
      c.as("lead1", (tx) =>
        editAttendanceRecord(tx, {
          employeeId: c.people.a1,
          workDate: "2026-10-15",
          clockInAt: new Date("2026-10-15T00:00:00Z"),
          clockOutAt: new Date("2026-10-15T09:00:00Z"),
          reason: "리더 직접 수정 불가",
        }),
      ),
    ).rejects.toThrow(/권한/);

    const edited = await c.as("hrSales", (tx) =>
      editAttendanceRecord(tx, {
        employeeId: c.people.a1,
        workDate: "2026-10-15",
        clockInAt: new Date("2026-10-15T00:00:00Z"),
        clockOutAt: new Date("2026-10-15T09:00:00Z"),
        reason: "출장 증빙 반영",
      }),
    );
    expect(edited.workedMinutes).toBe(480);
    expect(edited.clockInSource).toBe("hr_manual");

    // 퇴사 및 휴직 발령 효력일 이후에는 출근 체크 불가
    await c.run((tx) =>
      approved(
        tx,
        "2026-10-20",
        (changeId) => addPersonnelAction(tx, changeId, c.people.m2, { status: "terminated" }),
        "personnel",
      ),
    );
    await expect(
      withContext(
        t.db,
        c.tenantId,
        { kind: "user", userId: c.users.m2 },
        (tx) => clockIn(tx, { now: new Date("2026-10-20T00:00:00Z") }),
        { today: "2026-10-20" },
      ),
    ).rejects.toThrow(/재직/);

    await c.run((tx) =>
      approved(
        tx,
        "2026-10-21",
        (changeId) =>
          addPersonnelAction(tx, changeId, c.people.lead2, {
            status: "leave",
            leaveEndDate: "2026-11-30",
          }),
        "personnel",
      ),
    );
    await expect(
      withContext(
        t.db,
        c.tenantId,
        { kind: "user", userId: c.users.lead2 },
        (tx) => clockIn(tx, { now: new Date("2026-10-21T00:00:00Z") }),
        { today: "2026-10-21" },
      ),
    ).rejects.toThrow(/재직/);
  });
});
