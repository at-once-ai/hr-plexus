import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addPersonnelAction,
  confirmChange,
  correctEmployee,
  createChange,
  createCode,
  employeeAsOf,
  employeesAsOf,
  orgChartAsOf,
} from "@/modules/core-hr";
import { empFacts, employees, orgFacts } from "@/modules/core-hr/schema";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved, findNode } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import {
  assignRole,
  getTenantSettings,
  listEmployeesForAccounts,
  listUsers,
  myRoles,
  setDirectoryPublic,
  withContext,
  withUser,
} from ".";
import { auditLogs } from "./schema";

// 검증 시나리오 나·다 (docs/phase0-3-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

const denied = { code: "FORBIDDEN" };

describe("나. 역할과 데이터 범위", () => {
  it("구성원은 자기 상세 정보만 볼 수 있고 같은 팀 동료의 상세 정보는 보이지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const me = await c.as("a1", (tx) => employeeAsOf(tx, c.people.a1, TODAY));
    expect(me).toMatchObject({ name: "나영업", grade: { name: "사원" } });
    await expect(c.as("a1", (tx) => employeeAsOf(tx, c.people.a2, TODAY))).rejects.toMatchObject(
      denied,
    );
    expect(await c.as("a1", myRoles)).toEqual(["member"]);
  });

  it('"조직도 전사 공개"가 켜져 있으면 구성원은 조직도에서 모든 재직자의 이름·소속·직위·직책을 볼 수 있지만 직급·입사일·고용형태·휴직 여부는 보이지 않는다', async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.run((tx) =>
      approved(tx, "2026-10-01", (ch) =>
        addPersonnelAction(tx, ch, c.people.m1, { status: "leave" }),
      ),
    );
    const chart = await c.as("a1", (tx) => orgChartAsOf(tx, TODAY));
    const marketing = findNode(chart, "마케팅팀");
    expect(marketing?.members.map((m) => m.name)).toEqual(["마마케", "바마케"]);
    expect(marketing?.members[0]).toEqual({
      employeeId: c.people.m1,
      name: "마마케",
      limited: true,
      status: null,
      duty: null,
      grade: null,
      position: { id: c.codes.manager, name: "매니저" },
    });
    expect(marketing?.headcount).toBe(2);
    expect(marketing?.leaveCount).toBeNull();
    expect(findNode(chart, "영업본부")?.leaders.map((l) => l.name)).toEqual(["강본부"]);
    expect(findNode(chart, "신사업TFT")?.leaders).toEqual([
      { employeeId: c.people.m2, name: "바마케", concurrent: true },
    ]);
    // 본인은 전체 정보
    const self = findNode(chart, "영업1팀")?.members.find((m) => m.name === "나영업");
    expect(self).toMatchObject({ limited: false, grade: { name: "사원" }, status: "active" });
  });

  it('"조직도 전사 공개"가 꺼져 있으면 구성원은 조직도에서 다른 조직 사원의 이름이 보이지 않고, 리더는 자기 조직 범위만 보인다', async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("admin", (tx) => setDirectoryPublic(tx, false));

    const memberView = await c.as("a1", (tx) => orgChartAsOf(tx, TODAY));
    expect(findNode(memberView, "마케팅팀")).toMatchObject({ members: [], headcount: null });
    expect(findNode(memberView, "영업1팀")?.members.map((m) => m.name)).toEqual(["나영업"]);

    const leaderView = await c.as("lead1", (tx) => orgChartAsOf(tx, TODAY));
    expect(findNode(leaderView, "영업1팀")).toMatchObject({
      limited: false,
      headcount: 3,
      leaveCount: 0,
    });
    expect(findNode(leaderView, "영업2팀")).toMatchObject({ members: [], headcount: null });
    expect(leaderView.totalHeadcount).toBeNull();
  });

  it('"조직도 전사 공개" 설정은 시스템 관리자만 바꿀 수 있고, 바꾸면 바로 적용되며 감사 로그에 남는다. 새 고객사의 기본값은 켜짐이다', async () => {
    const c = await setupAuthCompany(testDb.db);
    expect(await c.run(getTenantSettings)).toEqual({ directoryPublic: true });
    await expect(c.as("hrAll", (tx) => setDirectoryPublic(tx, false))).rejects.toMatchObject(
      denied,
    );

    const before = await c.as("a1", (tx) => orgChartAsOf(tx, TODAY));
    expect(findNode(before, "마케팅팀")?.members).toHaveLength(2);
    await c.as("admin", (tx) => setDirectoryPublic(tx, false));
    const after = await c.as("a1", (tx) => orgChartAsOf(tx, TODAY));
    expect(findNode(after, "마케팅팀")?.members).toHaveLength(0);

    const logs = await c.run((tx) => tx.select().from(auditLogs));
    expect(logs.find((l) => l.action === "settings.directory_public")).toMatchObject({
      actorUserId: c.users.admin,
      detail: { before: true, after: false },
    });
  });

  it("영업본부장은 영업본부와 하위 영업1팀·영업2팀 사원의 상세 정보를 볼 수 있고 마케팅팀 사원은 볼 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("divHead", async (tx) => {
      expect((await employeeAsOf(tx, c.people.a1, TODAY))?.grade?.name).toBe("사원");
      expect((await employeeAsOf(tx, c.people.b1, TODAY))?.grade?.name).toBe("사원");
    });
    await expect(
      c.as("divHead", (tx) => employeeAsOf(tx, c.people.m1, TODAY)),
    ).rejects.toMatchObject(denied);
    expect(await c.as("divHead", myRoles)).toEqual(["member", "leader"]);
  });

  it("겸직으로 신사업TFT 팀장을 맡은 사람은 TFT 주 소속 사원의 상세 정보를 볼 수 있다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const t1 = await c.as("m2", (tx) => employeeAsOf(tx, c.people.t1, TODAY));
    expect(t1?.name).toBe("사신사");
    await expect(c.as("m2", (tx) => employeeAsOf(tx, c.people.m1, TODAY))).rejects.toMatchObject(
      denied,
    );
  });

  it("영업1팀장이 마케팅팀으로 전보되면 전보 효력일부터 영업1팀 사원의 상세 정보를 볼 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.run((tx) =>
      approved(tx, "2026-11-01", (ch) =>
        addPersonnelAction(tx, ch, c.people.lead1, { orgId: c.orgs.marketing }),
      ),
    );
    const read = (today: string) =>
      c.as("lead1", (tx) => employeeAsOf(tx, c.people.a1, TODAY), { today });
    expect((await read("2026-10-31"))?.name).toBe("나영업");
    await expect(read("2026-11-01")).rejects.toMatchObject(denied);
  });

  it("영업1팀장이 2025-06-30을 조회하면 그날 영업1팀 구성원이 보이고, 지금 다른 팀인 사람도 포함된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.run((tx) =>
      approved(tx, "2026-01-01", (ch) =>
        addPersonnelAction(tx, ch, c.people.a2, { orgId: c.orgs.team2 }),
      ),
    );
    await c.as("lead1", async (tx) => {
      const past = findNode(await orgChartAsOf(tx, "2025-06-30"), "영업1팀");
      expect(past?.members.map((m) => [m.name, m.limited])).toEqual([
        ["김일팀", false],
        ["나영업", false],
        ["다영업", false],
      ]);
      expect((await employeeAsOf(tx, c.people.a2, "2025-06-30"))?.org?.name).toBe("영업1팀");
    });
    await expect(c.as("lead1", (tx) => employeeAsOf(tx, c.people.a2, TODAY))).rejects.toMatchObject(
      denied,
    );
  });

  it("영업본부를 지정 범위로 받은 HR 담당자는 영업본부 사원만 조회·발령·정정할 수 있고, 마케팅팀 사원 발령은 거부된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("hrSales", async (tx) => {
      const change = await createChange(tx, { kind: "personnel", effectiveDate: "2026-11-01" });
      await addPersonnelAction(tx, change, c.people.a1, { gradeId: c.codes.senior });
      await confirmChange(tx, change);
      await correctEmployee(tx, c.people.b1, { name: "라영업수정" }, { reason: "이름 오타" });
      expect((await employeeAsOf(tx, c.people.a1, "2026-11-01"))?.grade?.name).toBe("대리");
    });
    await expect(
      c.as("hrSales", async (tx) => {
        const change = await createChange(tx, { kind: "personnel", effectiveDate: "2026-11-01" });
        await addPersonnelAction(tx, change, c.people.m1, { gradeId: c.codes.senior });
      }),
    ).rejects.toMatchObject(denied);
    await expect(
      c.as("hrSales", (tx) => employeeAsOf(tx, c.people.m1, TODAY)),
    ).rejects.toMatchObject(denied);
    await expect(
      c.as("hrSales", (tx) => correctEmployee(tx, c.people.m1, { name: "x" }, { reason: "시험" })),
    ).rejects.toMatchObject(denied);
  });

  it("지정 범위 HR 담당자는 조직 변경과 코드표 변경을 할 수 없고, 전사 범위 HR 담당자는 할 수 있다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const newCode = { kind: "grade", code: "G9", name: "수석" } as const;
    await expect(
      c.as("hrSales", (tx) => createChange(tx, { kind: "org", effectiveDate: "2026-11-01" })),
    ).rejects.toMatchObject(denied);
    await expect(c.as("hrSales", (tx) => createCode(tx, newCode))).rejects.toMatchObject(denied);
    await c.as("hrAll", async (tx) => {
      await createChange(tx, { kind: "org", effectiveDate: "2026-11-01" });
      await createCode(tx, newCode);
    });
  });

  it("전사 범위 HR 담당자는 발령을 만들고 확정할 수 있고, 구성원·리더·경영진은 발령을 만들 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("hrAll", async (tx) => {
      const change = await createChange(tx, { kind: "personnel", effectiveDate: "2026-11-01" });
      await addPersonnelAction(tx, change, c.people.m1, { orgId: c.orgs.team2 });
      await confirmChange(tx, change);
      expect((await employeeAsOf(tx, c.people.m1, "2026-11-01"))?.org?.name).toBe("영업2팀");
    });
    for (const user of ["a1", "lead1", "exec"] as const) {
      await expect(
        c.as(user, (tx) => createChange(tx, { kind: "personnel", effectiveDate: "2026-11-01" })),
      ).rejects.toMatchObject(denied);
    }
  });

  it("경영진은 전사 사원의 상세 정보를 볼 수 있다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("exec", async (tx) => {
      expect((await employeeAsOf(tx, c.people.m1, TODAY))?.grade?.name).toBe("사원");
      expect((await employeeAsOf(tx, c.people.a1, TODAY))?.grade?.name).toBe("사원");
      expect(await employeesAsOf(tx, TODAY)).toHaveLength(12);
      const chart = await orgChartAsOf(tx, TODAY);
      expect(chart.totalHeadcount).toBe(12);
    });
  });

  it("시스템 관리자는 계정과 역할을 관리할 수 있지만 사원의 직급·이력은 볼 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("admin", async (tx) => {
      expect(await listUsers(tx)).toHaveLength(9);
      await assignRole(tx, c.users.a1, { role: "interviewer" });
      const picker = await listEmployeesForAccounts(tx);
      expect(picker).toHaveLength(12);
      expect(Object.keys(picker[0]).sort()).toEqual(["empNo", "employeeId", "name", "orgId"]);
      expect(await tx.select().from(empFacts)).toHaveLength(0);
      expect(await tx.select().from(employees)).toHaveLength(0);
    });
    await expect(c.as("admin", (tx) => employeeAsOf(tx, c.people.a1, TODAY))).rejects.toMatchObject(
      denied,
    );
    expect(await c.as("a1", myRoles)).toEqual(["member", "interviewer"]);
  });

  it("리더이면서 마케팅팀을 지정 범위로 받은 HR 담당자는 두 범위를 합친 사원을 볼 수 있다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const names = await c.as("lead2", async (tx) =>
      (await employeesAsOf(tx, TODAY)).map((p) => p.name).sort(),
    );
    expect(names).toEqual(["라영업", "마마케", "바마케", "박이팀"]);
  });
});

describe("다. DB 단계 차단", () => {
  it("권한 검사를 거치지 않고 DB에 직접 조회해도 권한 밖 사원의 직급·이력은 나오지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("a1", async (tx) => {
      const facts = await tx.select().from(empFacts);
      expect(facts.length).toBeGreaterThan(0);
      expect(new Set(facts.map((f) => f.employeeId))).toEqual(new Set([c.people.a1]));
      expect((await tx.select().from(employees)).map((e) => e.name)).toEqual(["나영업"]);
    });
  });

  it("로그인 사용자 정보 없이 조회하면 아무것도 나오지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await withContext(testDb.db, c.tenantId, null, async (tx) => {
      expect(await tx.select().from(employees)).toHaveLength(0);
      expect(await tx.select().from(empFacts)).toHaveLength(0);
      expect(await tx.select().from(orgFacts)).toHaveLength(0);
    });
  });

  it("A사 사용자로 로그인하면 B사 데이터는 여전히 보이지 않는다", async () => {
    const a = await setupAuthCompany(testDb.db);
    const b = await setupAuthCompany(testDb.db);
    await a.as("hrAll", async (tx) => {
      const rows = await tx.select().from(employees);
      expect(rows).toHaveLength(12);
      expect(rows.every((e) => e.tenantId === a.tenantId)).toBe(true);
    });
    // A사 사용자 ID로 B사를 지정해도 아무것도 보이지 않는다
    await withUser(testDb.db, { tenantId: b.tenantId, userId: a.users.hrAll }, async (tx) => {
      expect(await tx.select().from(employees)).toHaveLength(0);
      expect(await tx.select().from(empFacts)).toHaveLength(0);
      expect(await tx.select().from(orgFacts)).toHaveLength(0);
    });
  });
});
