import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PASSWORD } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { setupSigning, totp } from "@/test/signing-fixture";
import {
  applyTrustedBrowser,
  changePassword,
  consumeEmailToken,
  disableUser,
  enableUser,
  forgetBrowsers,
  issueEmailToken,
  listUsers,
  rememberBrowser,
  resetPassword,
  resetSecondFactor,
} from ".";
import { auditLogs, secondFactors, sessions, trustedBrowsers, users } from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
const rowOf = async (userId: string) =>
  (await t.db.select().from(secondFactors).where(eq(secondFactors.userId, userId)))[0];

it("비밀번호를 다시 확인해 등록하고, 비밀과 복구코드 원문은 저장하지 않는다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  expect(await hr.run((tx, s) => c.factor.state(tx, s))).toBe("setup");
  await expect(hr.run((tx, s) => c.factor.require(tx, s))).rejects.toMatchObject({
    code: "SECOND_FACTOR_SETUP",
  });
  await expect(hr.run((tx, s) => c.factor.begin(tx, s, "wrong-pass-1"))).rejects.toMatchObject({
    code: "WRONG_PASSWORD",
  });
  const { secret, recoveryCodes } = await c.enroll(hr);
  expect(new Set(recoveryCodes).size).toBe(10);
  expect(recoveryCodes[0]).toMatch(/^([A-HJ-NP-Z2-9]{5}-){3}[A-HJ-NP-Z2-9]{5}$/);
  const stored = JSON.stringify(await rowOf(c.users.hrAll));
  for (const value of [secret, ...recoveryCodes]) expect(stored).not.toContain(value);
  const logs = JSON.stringify(
    await t.db.select().from(auditLogs).where(eq(auditLogs.tenantId, c.tenantId)),
  );
  for (const value of [secret, ...recoveryCodes, PASSWORD]) expect(logs).not.toContain(value);
  expect(await hr.run((tx, s) => c.factor.state(tx, s))).toBe("ready");
  await expect(hr.run((tx, s) => c.factor.begin(tx, s, PASSWORD))).rejects.toMatchObject({
    code: "SECOND_FACTOR_EXISTS",
  });
});

it("로그인마다 따로 인증하고 같은 번호는 다시 쓸 수 없다", async () => {
  const c = await setupSigning(t.db);
  const first = await c.open("hr");
  const { code } = await c.enroll(first);
  const second = await c.open("hr");
  expect(await second.run((tx, s) => c.factor.state(tx, s))).toBe("verify");
  await expect(second.run((tx, s) => c.factor.require(tx, s))).rejects.toMatchObject({
    code: "SECOND_FACTOR_REQUIRED",
  });
  const used = code();
  await second.run((tx, s) => c.factor.verify(tx, s, used));
  await second.run((tx, s) => c.factor.require(tx, s));
  await expect(first.run((tx, s) => c.factor.verify(tx, s, used))).rejects.toMatchObject({
    code: "SECOND_FACTOR_FAILED",
  });
});

it("5번 틀리면 15분 막고, 그동안은 맞는 번호와 복구코드도 거부한다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  const { code, recoveryCodes } = await c.enroll(hr);
  for (let i = 0; i < 5; i++)
    await expect(
      i % 2
        ? hr.run((tx, s) => c.factor.verify(tx, s, "abc"))
        : hr.run((tx, s) => c.factor.release(tx, s, "AAAAA-AAAAA-AAAAA-AAAAA")),
    ).rejects.toMatchObject({
      code: i === 4 ? "SECOND_FACTOR_LOCKED" : "SECOND_FACTOR_FAILED",
    });
  for (const act of [
    () => hr.run((tx, s) => c.factor.verify(tx, s, code())),
    () => hr.run((tx, s) => c.factor.release(tx, s, recoveryCodes[0])),
  ])
    await expect(act()).rejects.toMatchObject({ code: "SECOND_FACTOR_LOCKED" });
  c.advance(15 * 60 + 1);
  await hr.run((tx, s) => c.factor.verify(tx, s, code()));
  expect((await rowOf(c.users.hrAll)).failures).toBe(0);
});

it("등록 확인도 같은 횟수로 막고, 10분이 지나면 처음부터 다시 한다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  const { secret } = await hr.run((tx, s) => c.factor.begin(tx, s, PASSWORD));
  for (let i = 0; i < 5; i++)
    await expect(hr.run((tx, s) => c.factor.finish(tx, s, "abc"))).rejects.toMatchObject({
      code: i === 4 ? "SECOND_FACTOR_LOCKED" : "SECOND_FACTOR_FAILED",
    });
  // 다시 시작해도 막힌 상태가 풀리지 않는다.
  await expect(hr.run((tx, s) => c.factor.begin(tx, s, PASSWORD))).rejects.toMatchObject({
    code: "SECOND_FACTOR_LOCKED",
  });
  c.advance(15 * 60 + 1);
  await expect(
    hr.run((tx, s) => c.factor.finish(tx, s, totp(secret, c.now()))),
  ).rejects.toMatchObject({ code: "SECOND_FACTOR_EXPIRED" });
  await c.enroll(hr);
});

it("복구코드나 지금 번호로 해제하면 모든 로그인에서 다시 등록해야 한다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  const { recoveryCodes } = await c.enroll(hr);
  const other = await c.open("hr");
  // 소문자나 빈칸으로 적어도 같은 코드로 본다.
  await other.run((tx, s) =>
    c.factor.release(tx, s, recoveryCodes[3].toLowerCase().replaceAll("-", " ")),
  );
  for (const user of [hr, other])
    expect(await user.run((tx, s) => c.factor.state(tx, s))).toBe("setup");
  const again = await c.enroll(hr);
  await expect(hr.run((tx, s) => c.factor.release(tx, s, recoveryCodes[4]))).rejects.toMatchObject({
    code: "SECOND_FACTOR_FAILED",
  });
  await hr.run((tx, s) => c.factor.release(tx, s, again.code()));
  expect(await rowOf(c.users.hrAll)).toBeUndefined();
});

it("시스템 관리자만 다른 계정을 초기화하며 그 계정의 로그인을 모두 끝낸다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  const admin = await c.open("admin");
  await c.enroll(hr);
  await c.enroll(admin);
  await expect(c.as("hrAll", (tx) => resetSecondFactor(tx, c.users.admin))).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(c.as("admin", (tx) => resetSecondFactor(tx, c.users.admin))).rejects.toMatchObject({
    code: "SELF_PROTECTED",
  });
  await expect(c.as("admin", (tx) => resetSecondFactor(tx, c.users.a1))).rejects.toMatchObject({
    code: "SECOND_FACTOR_NONE",
  });
  const listed = async () =>
    (await c.as("admin", (tx) => listUsers(tx))).find((u) => u.id === c.users.hrAll)?.secondFactor;
  expect(await listed()).toBe(true);
  await c.as("admin", (tx) => resetSecondFactor(tx, c.users.hrAll));
  expect(await listed()).toBe(false);
  await expect(hr.run(async () => 1)).rejects.toMatchObject({ code: "LOGIN_FAILED" });
  expect(await rowOf(c.users.admin)).toBeDefined();
});

it("서명 때 틀린 비밀번호는 로그인 실패와 함께 세어 계정을 잠근다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  for (let i = 0; i < 3; i++)
    await expect(hr.run((tx, s) => c.factor.begin(tx, s, "wrong-pass-1"))).rejects.toThrow();
  await expect(c.open("hr").then((s) => s.session.userId)).resolves.toBe(c.users.hrAll);
  for (let i = 0; i < 5; i++)
    await expect(hr.run((tx, s) => c.factor.begin(tx, s, "wrong-pass-1"))).rejects.toMatchObject({
      code: i === 4 ? "ACCOUNT_LOCKED" : "WRONG_PASSWORD",
    });
  await expect(c.open("hr")).rejects.toMatchObject({ code: "ACCOUNT_LOCKED" });
  await expect(hr.run((tx, s) => c.factor.begin(tx, s, PASSWORD))).rejects.toMatchObject({
    code: "ACCOUNT_LOCKED",
  });
  const [user] = await t.db.select().from(users).where(eq(users.id, c.users.hrAll));
  expect(user.lockedUntil?.getTime()).toBeGreaterThan(c.now().getTime());
});

it("비밀번호 변경에서 틀린 횟수도 함께 세고, 잠긴 동안은 맞는 비밀번호로도 바꿀 수 없다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  const change = (currentPassword: string) =>
    changePassword(
      t.db,
      hr.session,
      { currentPassword, newPassword: "new-pass-5678" },
      { now: c.now() },
    );
  // 다른 화면에서 틀린 횟수와 이어진다.
  for (let i = 0; i < 2; i++)
    await expect(hr.run((tx, s) => c.factor.begin(tx, s, "wrong-pass-1"))).rejects.toThrow();
  for (const code of ["WRONG_PASSWORD", "WRONG_PASSWORD", "ACCOUNT_LOCKED"])
    await expect(change("wrong-pass-1")).rejects.toMatchObject({ code });
  await expect(change(PASSWORD)).rejects.toMatchObject({ code: "ACCOUNT_LOCKED" });
  await expect(c.open("hr")).rejects.toMatchObject({ code: "ACCOUNT_LOCKED" });
  const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, c.users.hrAll));
  const count = (action: string) => logs.filter((l) => l.action === action).length;
  // 잠긴 동안의 시도(비밀번호 변경 1번, 로그인 1번)도 남는다.
  expect([count("password.change_fail"), count("login.locked")]).toEqual([3, 2]);
  c.advance(15 * 60 + 1);
  await change(PASSWORD);
  const [user] = await t.db.select().from(users).where(eq(users.id, c.users.hrAll));
  expect([user.failedAttempts, user.lockedUntil]).toEqual([0, null]);
  await expect(c.open("hr")).rejects.toMatchObject({ code: "LOGIN_FAILED" });
});

it("기억한 브라우저는 14일 동안 다시 묻지 않지만 번호를 넣은 것으로 치지는 않는다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  await c.enroll(hr);
  expect(await hr.run((tx, s) => c.factor.recentUntil(tx, s))).not.toBeNull();
  const token = await hr.run((tx, s) => rememberBrowser(tx, s, c.now()));
  const rows = await t.db
    .select()
    .from(trustedBrowsers)
    .where(eq(trustedBrowsers.userId, c.users.hrAll));
  expect(JSON.stringify(rows)).not.toContain(token);
  const login = async (local: string, value: string | null) => {
    const user = await c.open(local);
    const applied = await applyTrustedBrowser(t.db, user.session, value, { now: c.now() });
    return [applied, await user.run((tx, s) => c.factor.state(tx, s))];
  };
  expect(await login("hr", token)).toEqual([true, "ready"]);
  const again = await c.open("hr");
  await applyTrustedBrowser(t.db, again.session, token, { now: c.now() });
  expect(await again.run((tx, s) => c.factor.recentUntil(tx, s))).toBeNull();
  // 다른 로그인에서 번호를 5번 틀려 막히면 앞 로그인도 이어서 서명할 수 없다.
  for (let i = 0; i < 5; i++)
    await expect(again.run((tx, s) => c.factor.verify(tx, s, "abc"))).rejects.toThrow();
  expect(await hr.run((tx, s) => c.factor.recentUntil(tx, s))).toBeNull();
  for (const value of [null, "", "x", `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`])
    expect(await login("hr", value)).toEqual([false, "verify"]);
  // 다른 계정은 같은 쿠키를 써도 인정되지 않는다.
  const exec = await c.open("exec");
  await c.enroll(exec);
  expect(await login("exec", token)).toEqual([false, "verify"]);
  c.advance(14 * 86400);
  expect(await login("hr", token)).toEqual([false, "verify"]);
});

it("비밀번호 변경·등록 해제·초기화·계정 중지·직접 지우기로 기억한 브라우저가 사라진다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  let codes = await c.enroll(hr);
  const count = async () =>
    (await t.db.select().from(trustedBrowsers).where(eq(trustedBrowsers.userId, c.users.hrAll)))
      .length;
  const remember = async () => {
    const user = await c.open("hr");
    await user.run((tx, s) => rememberBrowser(tx, s, c.now()));
    expect(await count()).toBeGreaterThan(0);
    return user;
  };
  let user = await remember();
  await user.run((tx, s) => forgetBrowsers(tx, s.userId));
  expect(await count()).toBe(0);
  user = await remember();
  await user.run((tx, s) => c.factor.release(tx, s, codes.recoveryCodes[0]));
  expect(await count()).toBe(0);
  codes = await c.enroll(user);
  await remember();
  await c.as("admin", (tx) => disableUser(tx, c.users.hrAll));
  expect(await count()).toBe(0);
  await c.as("admin", (tx) => enableUser(tx, c.users.hrAll));
  await remember();
  await c.as("admin", (tx) => resetSecondFactor(tx, c.users.hrAll));
  expect(await count()).toBe(0);
  await remember();
  await c.as("admin", (tx) => resetPassword(tx, c.users.hrAll));
  expect(await count()).toBe(0);
  const { token } = await c.run((tx) => issueEmailToken(tx, c.users.hrAll, "reset", c.now()));
  await c.run((tx) =>
    tx.insert(trustedBrowsers).values({
      userId: c.users.hrAll,
      tokenHash: "1".repeat(64),
      createdAt: c.now(),
      expiresAt: new Date(c.now().getTime() + 1000),
    }),
  );
  await consumeEmailToken(t.db, { token, purpose: "reset", password: PASSWORD }, { now: c.now() });
  expect(await count()).toBe(0);
  user = await remember();
  await changePassword(
    t.db,
    user.session,
    { currentPassword: PASSWORD, newPassword: "new-pass-5678" },
    { now: c.now() },
  );
  expect(await count()).toBe(0);
});

it("기억은 계정마다 10개까지이고 로그인 사용자 문맥에서는 읽거나 만들 수 없다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  const first = await hr.run((tx, s) => rememberBrowser(tx, s, c.now()));
  for (let i = 0; i < 10; i++) {
    c.advance(1);
    await hr.run((tx, s) => rememberBrowser(tx, s, c.now()));
  }
  const rows = await t.db
    .select()
    .from(trustedBrowsers)
    .where(eq(trustedBrowsers.userId, c.users.hrAll));
  expect(rows).toHaveLength(10);
  expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(await c.as("hrAll", (tx) => tx.select().from(trustedBrowsers))).toEqual([]);
  await expect(
    c.as("hrAll", (tx) =>
      tx.insert(trustedBrowsers).values({
        userId: c.users.hrAll,
        tokenHash: "0".repeat(64),
        createdAt: c.now(),
        expiresAt: new Date(c.now().getTime() + 1000),
      }),
    ),
  ).rejects.toThrow();
});

it("키를 바꾸면 다음 인증 때 새 키로 다시 잠그고, 다른 계정의 비밀은 열리지 않는다", async () => {
  const c = await setupSigning(t.db);
  const hr = await c.open("hr");
  const admin = await c.open("admin");
  const { code } = await c.enroll(hr);
  await c.enroll(admin);
  c.accountKeys.keys.set("next", randomBytes(32));
  c.accountKeys.active = "next";
  await hr.run((tx, s) => c.factor.verify(tx, s, code()));
  expect((await rowOf(c.users.hrAll)).secret?.keyVersion).toBe("next");
  c.accountKeys.keys.delete("test");
  c.advance(30);
  await hr.run((tx, s) => c.factor.verify(tx, s, code()));
  await expect(admin.run((tx, s) => c.factor.verify(tx, s, "123456"))).rejects.toMatchObject({
    code: "SECOND_FACTOR_UNAVAILABLE",
  });
  const { secret } = await rowOf(c.users.hrAll);
  await t.db.update(secondFactors).set({ secret }).where(eq(secondFactors.userId, c.users.admin));
  await expect(admin.run((tx, s) => c.factor.verify(tx, s, code()))).rejects.toMatchObject({
    code: "SECOND_FACTOR_UNAVAILABLE",
  });
});

it("로그인 사용자 문맥의 직접 SQL로는 등록 정보를 읽거나 바꿀 수 없다", async () => {
  const c = await setupSigning(t.db);
  const other = await setupSigning(t.db);
  const hr = await c.open("hr");
  await c.enroll(hr);
  for (const user of ["hrAll", "admin"] as const) {
    expect(await c.as(user, (tx) => tx.select().from(secondFactors))).toEqual([]);
    await c.as(user, (tx) => tx.delete(secondFactors));
    await expect(
      c.as(user, (tx) => tx.insert(secondFactors).values({ userId: c.users.a1 })),
    ).rejects.toThrow();
  }
  expect(await other.run((tx) => tx.select().from(secondFactors))).toEqual([]);
  expect(await rowOf(c.users.hrAll)).toBeDefined();
  const { rows } = await t.db.execute(
    sql`select count(*)::int as n from ${sessions} where tenant_id=${c.tenantId} and second_factor_at is not null`,
  );
  expect(rows[0].n).toBe(1);
});
