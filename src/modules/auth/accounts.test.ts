import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orgChartAsOf } from "@/modules/core-hr";
import {
  changeEndDate,
  listPeriods,
  startSubscription,
  subscribedModules,
} from "@/modules/subscription";
import { PASSWORD, setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  AccessDeniedError,
  AUDIT_PAGE_SIZE,
  assignRole,
  createUser,
  disableUser,
  enableUser,
  getSession,
  listUsers,
  login,
  MAX_FAILED_ATTEMPTS,
  removeRole,
  resetPassword,
  searchAuditLogs,
  setDirectoryPublic,
  unlockUser,
  withContext,
} from ".";

// 검증 시나리오 (docs/phase1-1-plan.md). 기능 단위 시험. 화면은 별도로 확인한다.

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

type Company = Awaited<ReturnType<typeof setupAuthCompany>>;
const SYSTEM = { kind: "system" } as const;
const system = <T>(c: Company, fn: Parameters<typeof withContext<T>>[3]) =>
  withContext(testDb.db, c.tenantId, SYSTEM, fn, { today: TODAY });

describe("2. 메뉴에 보이는 모듈은 오늘 구독 중인 것만", () => {
  it("HRIS만 구독하면 HRIS만, 종료일 다음 날에는 없음", async () => {
    const c = await setupAuthCompany(testDb.db);
    await system(c, async (tx) => {
      await startSubscription(tx, { module: "hris", startDate: TODAY, basis: "계약" });
      const [p] = await listPeriods(tx);
      await changeEndDate(tx, { subscriptionId: p.id, endDate: TODAY, reason: "시험" });
    });
    expect(await c.as("a1", subscribedModules)).toEqual(["hris"]);
    expect(await c.as("a1", subscribedModules, { today: "2026-10-31" })).toEqual([]);
  });
});

describe("4~6. 계정 만들기·역할", () => {
  it("만든 계정은 임시 비밀번호로 시작하고, 같은 이메일·이미 계정 있는 사원은 거부", async () => {
    const c = await setupAuthCompany(testDb.db);
    const made = await c.as("admin", (tx) =>
      createUser(tx, { email: c.email("new"), employeeId: c.people.m1 }),
    );
    expect(made.temporaryPassword).toMatch(/^[A-Za-z0-9]{12}$/);
    const listed = (await c.as("admin", listUsers)).find((u) => u.id === made.userId);
    expect(listed?.mustChangePassword).toBe(true);
    await expect(
      c.as("admin", (tx) => createUser(tx, { email: c.email("new").toUpperCase() })),
    ).rejects.toMatchObject({ code: "EMAIL_TAKEN" });
    await expect(
      c.as("admin", (tx) => createUser(tx, { email: c.email("other"), employeeId: c.people.m1 })),
    ).rejects.toMatchObject({ code: "EMPLOYEE_HAS_ACCOUNT" });
  });

  it("사원 연결 없는 계정에 HR 주기는 거부, 역할을 빼면 다음 요청부터 권한 없음", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { userId } = await c.as("admin", (tx) => createUser(tx, { email: c.email("plain") }));
    await expect(
      c.as("admin", (tx) => assignRole(tx, userId, { role: "hr" })),
    ).rejects.toMatchObject({ code: "EMPLOYEE_REQUIRED" });

    await c.as("admin", (tx) => removeRole(tx, c.users.hrAll, "hr"));
    const chart = await c.as("hrAll", (tx) => orgChartAsOf(tx, TODAY));
    // 전사 HR이 아니게 되어 마케팅팀(범위 밖) 인원이 숨겨진다
    const marketing = chart.children.find((o) => o.name === "마케팅팀");
    expect(marketing?.limited).toBe(true);
  });

  it("시스템 관리자가 아니면 계정 관리 기능을 쓸 수 없고 거부가 기록된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    type Tx = Parameters<typeof unlockUser>[0];
    const attempts: ((tx: Tx) => Promise<unknown>)[] = [
      (tx) => unlockUser(tx, c.users.a1),
      (tx) => resetPassword(tx, c.users.a1),
      (tx) => disableUser(tx, c.users.a1),
      (tx) => searchAuditLogs(tx),
    ];
    for (const fn of attempts) {
      await expect(c.as("hrAll", fn)).rejects.toBeInstanceOf(AccessDeniedError);
    }
    const denied = await c.as("admin", (tx) => searchAuditLogs(tx, { group: "login" }));
    expect(denied.rows.filter((r) => r.action === "access.denied")).toHaveLength(4);
  });
});

describe("7~9. 잠금 해제·재발급·사용 중지", () => {
  it("7. 잠긴 계정을 풀면 바로 로그인", async () => {
    const c = await setupAuthCompany(testDb.db);
    const email = c.email("a1");
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
      await login(testDb.db, { email, password: "wrong-pass-1" }).catch(() => undefined);
    }
    await expect(login(testDb.db, { email, password: PASSWORD })).rejects.toMatchObject({
      code: "ACCOUNT_LOCKED",
    });
    await c.as("admin", (tx) => unlockUser(tx, c.users.a1));
    await expect(login(testDb.db, { email, password: PASSWORD })).resolves.toBeDefined();
    const logs = await c.as("admin", (tx) => searchAuditLogs(tx, { group: "account" }));
    expect(logs.rows.map((r) => r.action)).toContain("account.unlock");
  });

  it("8. 재발급하면 기존 세션이 끝나고 옛 비밀번호는 안 되며 다음 로그인 때 변경 요구", async () => {
    const c = await setupAuthCompany(testDb.db);
    const email = c.email("a1");
    const before = await login(testDb.db, { email, password: PASSWORD });
    expect(await getSession(testDb.db, before.token)).not.toBeNull();
    const { temporaryPassword } = await c.as("admin", (tx) => resetPassword(tx, c.users.a1));
    expect(await getSession(testDb.db, before.token)).toBeNull();
    await expect(login(testDb.db, { email, password: PASSWORD })).rejects.toMatchObject({
      code: "LOGIN_FAILED",
    });
    const after = await login(testDb.db, { email, password: temporaryPassword });
    expect(after.session.mustChangePassword).toBe(true);
    const logs = await c.as("admin", (tx) => searchAuditLogs(tx, { group: "account" }));
    const reset = logs.rows.find((r) => r.action === "account.reset_password");
    expect(JSON.stringify(reset)).not.toContain(temporaryPassword);
  });

  it("9. 사용 중지하면 로그인 불가·세션 종료, 다시 사용하면 로그인 가능", async () => {
    const c = await setupAuthCompany(testDb.db);
    const email = c.email("a1");
    const before = await login(testDb.db, { email, password: PASSWORD });
    await c.as("admin", (tx) => disableUser(tx, c.users.a1));
    expect(await getSession(testDb.db, before.token)).toBeNull();
    await expect(login(testDb.db, { email, password: PASSWORD })).rejects.toMatchObject({
      code: "ACCOUNT_DISABLED",
    });
    // 틀린 비밀번호에는 사용 중지 여부를 드러내지 않는다
    await expect(login(testDb.db, { email, password: "wrong-pass-1" })).rejects.toMatchObject({
      code: "LOGIN_FAILED",
    });
    await expect(c.as("admin", (tx) => disableUser(tx, c.users.a1))).rejects.toMatchObject({
      code: "ALREADY_DISABLED",
    });
    await c.as("admin", (tx) => enableUser(tx, c.users.a1));
    await expect(login(testDb.db, { email, password: PASSWORD })).resolves.toBeDefined();
    const actions = (
      await c.as("admin", (tx) => searchAuditLogs(tx, { group: "account" }))
    ).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["account.disable", "account.enable"]));
  });
});

describe("10. 마지막 시스템 관리자 보호", () => {
  it("자기 자신의 관리자 역할 빼기·자기 계정 중지, 마지막 관리자 빼기·중지는 거부", async () => {
    const c = await setupAuthCompany(testDb.db);
    await expect(
      c.as("admin", (tx) => removeRole(tx, c.users.admin, "sysadmin")),
    ).rejects.toMatchObject({ code: "SELF_PROTECTED" });
    await expect(c.as("admin", (tx) => disableUser(tx, c.users.admin))).rejects.toMatchObject({
      code: "SELF_PROTECTED",
    });
    // 운영사(시스템 처리)라도 마지막 관리자는 뺄 수 없다
    await expect(
      system(c, (tx) => removeRole(tx, c.users.admin, "sysadmin")),
    ).rejects.toMatchObject({
      code: "LAST_ADMIN",
    });
    await expect(system(c, (tx) => disableUser(tx, c.users.admin))).rejects.toMatchObject({
      code: "LAST_ADMIN",
    });

    // 관리자를 한 명 더 두면 서로 뺄 수 있고, 남은 한 명은 다시 보호된다
    await c.as("admin", (tx) => assignRole(tx, c.users.exec, { role: "sysadmin" }));
    await c.as("admin", (tx) => disableUser(tx, c.users.exec));
    // 사용 중지된 관리자는 세지 않는다
    await expect(
      system(c, (tx) => removeRole(tx, c.users.admin, "sysadmin")),
    ).rejects.toMatchObject({
      code: "LAST_ADMIN",
    });
    await c.as("admin", (tx) => enableUser(tx, c.users.exec));
    await c.as("admin", (tx) => removeRole(tx, c.users.exec, "sysadmin"));
    // 관리자 아닌 계정의 사용 중지는 보호와 무관
    await c.as("admin", (tx) => disableUser(tx, c.users.a1));
  });
});

describe("11·12. 회사 설정·감사 로그 조회", () => {
  it("11. 조직도 전사 공개 끄기는 바로 적용되고 기록된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const visible = async () => {
      const chart = await c.as("a1", (tx) => orgChartAsOf(tx, TODAY));
      return chart.children.find((o) => o.name === "마케팅팀")?.headcount;
    };
    expect(await visible()).not.toBeNull();
    await c.as("admin", (tx) => setDirectoryPublic(tx, false));
    expect(await visible()).toBeNull();
    const logs = await c.as("admin", (tx) => searchAuditLogs(tx, { group: "settings" }));
    expect(logs.rows.map((r) => r.action)).toEqual(["settings.directory_public"]);
  });

  it("12. 기간·종류·처리자로 거르고 100건씩 넘기며, 조회도 기록된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    // 로그인 기록 120건(오늘)
    const email = c.email("lead1");
    for (let i = 0; i < 120; i += 1) await login(testDb.db, { email, password: PASSWORD });
    // 고객사 시간대(Asia/Seoul) 기준 오늘
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
    const first = await c.as("admin", (tx) =>
      searchAuditLogs(tx, { group: "login", actorUserId: c.users.lead1, from: today, to: today }),
    );
    expect(first.rows).toHaveLength(AUDIT_PAGE_SIZE);
    expect(first.hasMore).toBe(true);
    expect(first.rows.every((r) => r.actorEmail === email)).toBe(true);
    const second = await c.as("admin", (tx) =>
      searchAuditLogs(tx, {
        group: "login",
        actorUserId: c.users.lead1,
        from: today,
        to: today,
        page: 2,
      }),
    );
    expect(second.rows).toHaveLength(20);
    expect(second.hasMore).toBe(false);
    // 지난 기간에는 없음
    const old = await c.as("admin", (tx) =>
      searchAuditLogs(tx, { group: "login", from: "2000-01-01", to: "2000-01-31" }),
    );
    expect(old.rows).toHaveLength(0);
    const views = await c.as("admin", (tx) => searchAuditLogs(tx, { group: "audit" }));
    expect(views.rows.filter((r) => r.action === "audit.view").length).toBeGreaterThanOrEqual(3);
  });
});
