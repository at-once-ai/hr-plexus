import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addPersonnelAction,
  cancelChange,
  confirmChange,
  correctEmployee,
  createChange,
  createSampleCompany,
  employeeAsOf,
  flattenOrgChart,
  orgChartAsOf,
  rejectChange,
  SAMPLE_PASSWORD,
} from "@/modules/core-hr";
import { PASSWORD, setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  assignRole,
  createUser,
  listAuditLogs,
  login,
  myRoles,
  removeRole,
  withContext,
  withSession,
} from ".";
import { auditLogs } from "./schema";

// 검증 시나리오 라·마 (docs/phase0-3-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

type Company = Awaited<ReturnType<typeof setupAuthCompany>>;
const logsOf = (c: Company) => c.run((tx) => tx.select().from(auditLogs));

describe("라. 감사 로그", () => {
  it("HR 담당자가 사원 상세 정보를 보면 누가·언제·누구를·어떤 기준일로 봤는지 기록되고, 본인 정보 조회는 기록되지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("hrAll", (tx) => employeeAsOf(tx, c.people.a1, "2026-06-30"));
    await c.as("a1", (tx) => employeeAsOf(tx, c.people.a1, TODAY));
    const views = (await logsOf(c)).filter((l) => l.action === "view.employee");
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      actorUserId: c.users.hrAll,
      targetType: "employee",
      targetId: c.people.a1,
      asOf: "2026-06-30",
    });
    expect(views[0].at).toBeInstanceOf(Date);
  });

  it("조직도 조회는 1건으로 기록되고 조회 조건과 결과 인원 수가 남는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("lead1", (tx) => orgChartAsOf(tx, "2026-06-30"));
    const views = (await logsOf(c)).filter((l) => l.action === "view.org_chart");
    expect(views).toHaveLength(1);
    // 조직도 전사 공개가 켜져 있어 재직자 12명이 모두 나온다(영업1팀만 상세)
    expect(views[0]).toMatchObject({
      actorUserId: c.users.lead1,
      asOf: "2026-06-30",
      detail: { memberCount: 12 },
    });
  });

  it("발령 작성·확정·반려·취소와 정정은 작성자·확정자와 변경 전후 값이 함께 기록된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const ids = await c.as("hrAll", async (tx) => {
      const confirmed = await createChange(tx, { kind: "personnel", effectiveDate: "2026-12-01" });
      await addPersonnelAction(tx, confirmed, c.people.a1, { gradeId: c.codes.senior });
      await confirmChange(tx, confirmed);
      const rejected = await createChange(tx, { kind: "personnel", effectiveDate: "2026-12-01" });
      await addPersonnelAction(tx, rejected, c.people.b1, { gradeId: c.codes.senior });
      await rejectChange(tx, rejected);
      await cancelChange(tx, confirmed);
      await correctEmployee(tx, c.people.m1, { name: "마마케수정" }, { reason: "이름 오타" });
      return { confirmed, rejected };
    });
    const logs = await logsOf(c);
    const find = (action: string, targetId?: string) =>
      logs.find((l) => l.action === action && (!targetId || l.targetId === targetId));
    const hr = c.users.hrAll;
    expect(find("change.create", ids.confirmed)).toMatchObject({
      actorUserId: hr,
      detail: { createdBy: hr, kind: "personnel" },
    });
    expect(find("change.confirm", ids.confirmed)).toMatchObject({
      actorUserId: hr,
      detail: { before: "pending", after: "confirmed", createdBy: hr, decidedBy: hr },
    });
    expect(find("change.reject", ids.rejected)).toMatchObject({
      detail: { before: "pending", after: "rejected", decidedBy: hr },
    });
    expect(find("change.cancel", ids.confirmed)).toMatchObject({
      detail: { before: "confirmed", after: "cancelled" },
    });
    expect(find("correction", c.people.m1)).toMatchObject({
      actorUserId: hr,
      detail: { field: "name", before: "마마케", after: "마마케수정", reason: "이름 오타" },
    });
  });

  it("로그인 성공·실패·잠금과 계정·역할·범위 변경이 기록된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const email = c.email("a1");
    const now = new Date("2026-10-30T09:00:00+09:00");
    await login(testDb.db, { email, password: PASSWORD }, { now });
    for (let i = 0; i < 5; i += 1) {
      await login(testDb.db, { email, password: "wrong-pass-1" }, { now }).catch(() => null);
    }
    await c.as("admin", async (tx) => {
      const { userId } = await createUser(tx, { email: `x@${c.domain}`, employeeId: c.people.m1 });
      await assignRole(tx, userId, { role: "hr", scope: "orgs", orgIds: [c.orgs.marketing] });
      await assignRole(tx, userId, { role: "hr", scope: "all" });
      await removeRole(tx, userId, "hr");
    });
    const actions = (await logsOf(c)).map((l) => l.action);
    expect(actions.filter((a) => a === "login.success")).toHaveLength(1);
    expect(actions.filter((a) => a === "login.fail")).toHaveLength(5);
    expect(actions.filter((a) => a === "login.lock")).toHaveLength(1);
    expect(actions.filter((a) => a === "role.assign").length).toBeGreaterThanOrEqual(2);
    expect(actions).toContain("account.create");
    expect(actions).toContain("role.remove");
    const scopeChange = (await logsOf(c)).find(
      (l) =>
        l.action === "role.assign" &&
        l.actorUserId === c.users.admin &&
        (l.detail as { scope?: string }).scope === "orgs",
    );
    expect(scopeChange).toMatchObject({
      actorUserId: c.users.admin,
      detail: { role: "hr", orgIds: [c.orgs.marketing] },
    });
  });

  it("권한 밖 사원을 조회하려다 거부되면 그 시도가 기록된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await expect(c.as("a1", (tx) => employeeAsOf(tx, c.people.m1, TODAY))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const denied = (await logsOf(c)).filter((l) => l.action === "access.denied");
    expect(denied).toEqual([
      expect.objectContaining({
        actorUserId: c.users.a1,
        targetType: "employee",
        targetId: c.people.m1,
        asOf: TODAY,
        detail: expect.objectContaining({ attempted: "view.employee" }),
      }),
    ]);
  });

  it("앱 역할로는 감사 로그를 고치거나 지울 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const system = { kind: "system" } as const;
    await expect(
      withContext(testDb.db, c.tenantId, system, (tx) =>
        tx.update(auditLogs).set({ action: "changed" }),
      ),
    ).rejects.toThrow();
    await expect(
      withContext(testDb.db, c.tenantId, system, (tx) => tx.delete(auditLogs)),
    ).rejects.toThrow();
    expect((await logsOf(c)).some((l) => l.action === "changed")).toBe(false);
  });

  it("감사 로그는 시스템 관리자만 조회할 수 있고, 감사 로그 조회도 기록된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await expect(c.as("hrAll", (tx) => listAuditLogs(tx))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      c.as("hrAll", async (tx) => {
        const { auditLogs: table } = await import("./schema");
        return tx.select().from(table);
      }),
    ).resolves.toHaveLength(0);
    const rows = await c.as("admin", (tx) => listAuditLogs(tx, { action: "account.create" }));
    expect(rows).toHaveLength(9);
    expect((await logsOf(c)).find((l) => l.action === "audit.view")).toMatchObject({
      actorUserId: c.users.admin,
      detail: { count: 9 },
    });
  });
});

describe("마. 샘플·성능", () => {
  it("샘플 회사를 만들면 역할별 시험 계정(구성원, 리더, HR 담당자 전사·지정, 경영진, 시스템 관리자)이 함께 만들어진다", async () => {
    const company = await createSampleCompany(testDb.db, { emailDomain: "sample-50.test" });
    expect(company.accounts.map((a) => a.email.split("@")[0])).toEqual([
      "admin",
      "exec",
      "hr",
      "hr-sales",
      "leader",
      "member",
    ]);
    const roles: Record<string, string[]> = {};
    for (const a of company.accounts) {
      const { session } = await login(testDb.db, { email: a.email, password: SAMPLE_PASSWORD });
      roles[a.email.split("@")[0]] = await withSession(testDb.db, session, myRoles);
    }
    expect(roles).toEqual({
      admin: ["sysadmin"],
      exec: ["member", "leader", "executive"],
      hr: ["member", "hr"],
      "hr-sales": ["member", "hr"],
      leader: ["member", "leader"],
      member: ["member"],
    });
  });

  it("1,000명 회사에서 리더 범위로 조직도를 조회하는 시간을 측정한다(PRD 9장 목표 2초, 참고 측정)", async () => {
    const company = await createSampleCompany(testDb.db, {
      employees: 1000,
      emailDomain: "sample-1000.test",
    });
    const leader = company.accounts.find((a) => a.email.startsWith("leader@"));
    const { session } = await login(testDb.db, {
      email: leader?.email as string,
      password: SAMPLE_PASSWORD,
    });
    const started = performance.now();
    const chart = await withSession(testDb.db, session, (tx) => orgChartAsOf(tx, "2026-10-30"));
    const elapsed = Math.round(performance.now() - started);
    console.log(`1,000명 리더 범위 조직도 조회: ${elapsed}ms`);
    // 조직도 전사 공개가 켜져 있어 인원은 모두 보이고, 범위 밖 조직은 상세를 숨긴다
    expect(chart.totalHeadcount).toBe(1000);
    const nodes = flattenOrgChart(chart);
    expect(nodes.find((n) => n.name === "영업1팀")?.limited).toBe(false);
    expect(nodes.find((n) => n.name === "인사팀")).toMatchObject({
      limited: true,
      leaveCount: null,
    });
  });
});
