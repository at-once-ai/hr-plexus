import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addPersonnelAction, employeeAsOf } from "@/modules/core-hr";
import { PASSWORD, setupAuthCompany } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { changePassword, createUser, getSession, login, logout, withContext, withSession } from ".";
import { sessions, users } from "./schema";

// 검증 시나리오 가 (docs/phase0-3-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

const at = (iso: string) => new Date(iso);
const minutes = (date: Date, n: number) => new Date(date.getTime() + n * 60_000);

describe("가. 로그인", () => {
  it("올바른 이메일과 비밀번호로 로그인하면 세션이 만들어지고, 로그아웃하면 그 세션은 더 쓸 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const now = at("2026-10-30T09:00:00+09:00");
    const { token, session } = await login(
      testDb.db,
      { email: c.email("a1"), password: PASSWORD },
      { now },
    );
    expect(session.userId).toBe(c.users.a1);
    expect(await getSession(testDb.db, token, { now: minutes(now, 1) })).toMatchObject({
      userId: c.users.a1,
      tenantId: c.tenantId,
    });
    await logout(testDb.db, token, { now: minutes(now, 2) });
    expect(await getSession(testDb.db, token, { now: minutes(now, 3) })).toBeNull();
  });

  it("비밀번호가 틀리면 로그인되지 않고, 5번 연속 틀리면 맞는 비밀번호로도 15분간 로그인되지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const email = c.email("a1");
    const now = at("2026-10-30T09:00:00+09:00");
    for (let i = 0; i < 5; i += 1) {
      await expect(
        login(testDb.db, { email, password: "wrong-pass-1" }, { now }),
      ).rejects.toMatchObject({ code: "LOGIN_FAILED" });
    }
    await expect(
      login(testDb.db, { email, password: PASSWORD }, { now: minutes(now, 14) }),
    ).rejects.toMatchObject({ code: "ACCOUNT_LOCKED" });
    const after = await login(testDb.db, { email, password: PASSWORD }, { now: minutes(now, 16) });
    expect(after.session.userId).toBe(c.users.a1);
  });

  it("DB에는 비밀번호와 세션 토큰의 원문이 저장되지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { token } = await login(testDb.db, { email: c.email("a1"), password: PASSWORD });
    const stored = await withContext(testDb.db, c.tenantId, { kind: "system" }, async (tx) => ({
      users: await tx.select().from(users),
      sessions: await tx.select().from(sessions),
    }));
    for (const u of stored.users) expect(u.passwordHash).not.toContain(PASSWORD);
    expect(stored.sessions).toHaveLength(1);
    expect(stored.sessions[0].tokenHash).not.toBe(token);
    expect(stored.sessions[0].tokenHash).not.toContain(token);
  });

  it("30분 동안 활동이 없거나 로그인 후 12시간이 지나면 세션이 끝난다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const credentials = { email: c.email("a1"), password: PASSWORD };
    const t0 = at("2026-10-30T08:00:00+09:00");

    const idle = await login(testDb.db, credentials, { now: t0 });
    expect(await getSession(testDb.db, idle.token, { now: minutes(t0, 29) })).not.toBeNull();
    expect(await getSession(testDb.db, idle.token, { now: minutes(t0, 29 + 31) })).toBeNull();

    // 20분마다 활동해도 12시간이 지나면 끝난다
    const busy = await login(testDb.db, credentials, { now: t0 });
    let now = t0;
    while (minutes(now, 20) <= minutes(t0, 12 * 60)) {
      now = minutes(now, 20);
      expect(await getSession(testDb.db, busy.token, { now })).not.toBeNull();
    }
    expect(await getSession(testDb.db, busy.token, { now: minutes(t0, 12 * 60 + 1) })).toBeNull();
  });

  it("임시 비밀번호로 처음 로그인하면 비밀번호를 바꾸기 전에는 다른 기능을 쓸 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { temporaryPassword } = await c.run((tx) =>
      createUser(tx, { email: `new@${c.domain}`, employeeId: c.people.m1 }),
    );
    expect(temporaryPassword).toMatch(/^(?=.*[A-Za-z])(?=.*[0-9]).{12}$/);
    const { session } = await login(testDb.db, {
      email: `new@${c.domain}`,
      password: temporaryPassword as string,
    });
    expect(session.mustChangePassword).toBe(true);
    const readSelf = (tx: Parameters<Parameters<typeof withSession>[2]>[0]) =>
      employeeAsOf(tx, c.people.m1, "2026-10-30");
    await expect(withSession(testDb.db, session, readSelf)).rejects.toMatchObject({
      code: "PASSWORD_CHANGE_REQUIRED",
    });

    const changed = await changePassword(testDb.db, session, {
      currentPassword: temporaryPassword as string,
      newPassword: "my-new-pass-77",
    });
    expect((await withSession(testDb.db, changed, readSelf))?.name).toBe("마마케");
    const again = await login(testDb.db, { email: `new@${c.domain}`, password: "my-new-pass-77" });
    expect(again.session.mustChangePassword).toBe(false);
  });

  it("10자 미만이거나 숫자가 없는 비밀번호로는 바꿀 수 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { session } = await login(testDb.db, { email: c.email("a1"), password: PASSWORD });
    for (const newPassword of ["short12", "onlyletterspassword"]) {
      await expect(
        changePassword(testDb.db, session, { currentPassword: PASSWORD, newPassword }),
      ).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    }
    await expect(
      changePassword(testDb.db, session, {
        currentPassword: "wrong-pass-1",
        newPassword: "good-pass-123",
      }),
    ).rejects.toMatchObject({ code: "WRONG_PASSWORD" });
  });

  it("퇴사 발령의 효력일부터 그 사원의 계정은 로그인할 수 없고, 휴직자는 로그인할 수 있다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.run(async (tx) => {
      await approved(tx, "2026-11-01", (ch) =>
        addPersonnelAction(tx, ch, c.people.a2, { status: "terminated" }),
      );
      await approved(tx, "2026-10-01", (ch) =>
        addPersonnelAction(tx, ch, c.people.b1, { status: "leave" }),
      );
      for (const [local, employeeId] of [
        ["a2", c.people.a2],
        ["b1", c.people.b1],
      ]) {
        await createUser(tx, {
          email: c.email(local),
          employeeId,
          password: PASSWORD,
          mustChangePassword: false,
        });
      }
    });
    const retiring = { email: c.email("a2"), password: PASSWORD };
    const lastDay = await login(testDb.db, retiring, { now: at("2026-10-31T23:00:00+09:00") });
    expect(lastDay.session.userId).toBeTruthy();
    await expect(
      login(testDb.db, retiring, { now: at("2026-11-01T00:30:00+09:00") }),
    ).rejects.toMatchObject({ code: "ACCOUNT_RETIRED" });
    // 이미 로그인한 세션도 퇴사 효력일부터 끝난다
    expect(
      await getSession(testDb.db, lastDay.token, { now: at("2026-11-01T00:10:00+09:00") }),
    ).toBeNull();

    const onLeave = await login(
      testDb.db,
      { email: c.email("b1"), password: PASSWORD },
      { now: at("2026-10-30T09:00:00+09:00") },
    );
    expect(onLeave.session.userId).toBeTruthy();
  });

  it("이미 다른 고객사 계정이 쓰는 이메일로는 계정을 만들 수 없다", async () => {
    const a = await setupAuthCompany(testDb.db);
    const b = await setupAuthCompany(testDb.db);
    await expect(
      b.run((tx) => createUser(tx, { email: a.email("a1").toUpperCase() })),
    ).rejects.toMatchObject({ code: "EMAIL_TAKEN" });
  });
});
