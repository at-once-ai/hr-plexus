import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { operatorKeys, operatorNetworkConfig, operatorOrigin } from "@/config/env";
import * as schema from "@/db/schema";
import { tenants } from "@/db/tenants";
import { moduleSubscriptions } from "@/modules/subscription/schema";
import { createTestDb } from "@/test/db";
import {
  operatorAudit,
  operatorRateLimits,
  operatorRecoveryCodes,
  operatorSessions,
  operatorUsers,
} from "./schema";
import {
  acceptedCounter,
  newTotpSecret,
  opaqueToken,
  protectSecret,
  revealSecret,
  tokenHash,
} from "./secrets";
import {
  administerOperator,
  OperatorAuthentication,
  provisionOperator,
  verifyOperatorKeys,
} from "./service";

let db: Awaited<ReturnType<typeof createTestDb>>["db"];
let client: Awaited<ReturnType<typeof createTestDb>>["client"];
const initial = new Date("2026-12-05T00:00:00Z");
const password = "operator-test-1234";
const keys = operatorKeys({
  OPERATOR_ACTIVE_KEY_VERSION: "test",
  OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ test: randomBytes(32).toString("base64") }),
});
const network = operatorNetworkConfig({
  OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
  OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
});

beforeAll(async () => {
  ({ db, client } = await createTestDb());
});
afterAll(async () => {
  await client?.close();
});

async function fixture() {
  let now = new Date(initial);
  const email = `${randomUUID()}@operator.test`;
  const created = await provisionOperator(db, email, now);
  // 합성 IP를 달리해 각 시험의 제한 상태를 분리한다.
  const part = randomBytes(8).toString("hex").match(/.{4}/g)?.join(":");
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": `2001:db8:${part}::1`,
  });
  const auth = new OperatorAuthentication(db, { keys: () => keys, network, now: () => now });
  const code = (secret: string) =>
    new TOTP({ secret, digits: 6, period: 30 }).generate({ timestamp: now.getTime() });
  async function enroll() {
    const login = await auth.login({ email, password: created.temporaryPassword }, headers);
    expect(login.stage).toBe("enroll");
    const setup = await auth.beginEnrollment(login.token, password, headers);
    const complete = await auth.finishEnrollment(setup.token, code(setup.secret), headers);
    return { ...complete, secret: setup.secret };
  }
  return {
    auth,
    headers,
    email,
    created,
    code,
    enroll,
    tick: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    now: () => now,
  };
}

describe("운영사 전용 인증 경계", () => {
  test("고객용 역할은 모든 운영사 전역 표를 읽거나 수정하지 못한다", async () => {
    for (const query of [
      sql`select * from operator_users`,
      sql`select * from operator_sessions`,
      sql`select * from operator_recovery_codes`,
      sql`select * from operator_rate_limits`,
      sql`select * from operator_audit`,
      sql`delete from operator_users`,
      sql`insert into operator_audit(action, created_at) values ('fake', now())`,
    ])
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(sql`set local role app_user`);
          await tx.execute(query);
        }),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_auth`);
        await tx.execute(sql`select * from users`);
      }),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role app_user`);
        await tx.execute(sql`select * from operator_list_tenants('', 'all', 0, 50)`);
      }),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_auth`);
        await tx.execute(sql`select * from tenants`);
      }),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    for (const query of [
      sql`select * from public.module_subscriptions`,
      sql`select basis from public.module_subscriptions`,
      sql`select * from public.employees`,
      sql`select employee_id from public.emp_facts`,
      sql`select * from public.users`,
      sql`select credits from public.credit_usages`,
      sql`select directory_public from public.tenants`,
    ])
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(sql`set local role operator_tenant_reader`);
          await tx.execute(query);
        }),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_auth`);
        await tx.execute(sql`select * from operator_list_tenants('', 'all', 0, 51)`);
      }),
    ).rejects.toThrow();
  });

  test("운영사 목록은 페이지 제한된 고객사 설정·상태만 반환하고 검색/상태 필터를 적용한다", async () => {
    const f = await fixture();
    const session = await f.enroll();
    const { rows } = await db.execute(
      sql`select (now() at time zone 'Asia/Seoul')::date::text as today`,
    );
    const today = (rows[0] as { today: string }).today;
    const ids = Array.from({ length: 52 }, () => randomUUID());
    await db.insert(tenants).values(
      ids.map((id, index) => ({
        id,
        name: index === 0 ? "합성 고객사 조회 대상" : `합성 목록 ${String(index).padStart(2, "0")}`,
        timezone: "Asia/Seoul",
        createdAt: new Date("2025-01-01T00:00:00Z"),
      })),
    );
    await db.insert(moduleSubscriptions).values([
      {
        tenantId: ids[0],
        module: "hris",
        startDate: "2000-01-01",
        endDate: null,
        basis: "합성 시험",
      },
      {
        tenantId: ids[0],
        module: "attendance",
        startDate: today,
        endDate: null,
        basis: "합성 시험",
      },
    ]);
    const first = await f.auth.listTenants(session.token);
    expect(first.pageSize).toBe(50);
    expect(first.items).toHaveLength(50);
    expect(first.total).toBeGreaterThanOrEqual(52);
    const second = await f.auth.listTenants(session.token, { page: 2 });
    expect(second.items.length).toBe(first.total - 50);
    const beyond = await f.auth.listTenants(session.token, { page: 3 });
    expect(beyond.items).toHaveLength(0);
    expect(beyond.total).toBe(first.total);
    const found = await f.auth.listTenants(session.token, {
      search: "조회 대상",
      status: "active",
    });
    expect(found.items).toHaveLength(1);
    expect(found.items[0]).toMatchObject({
      tenantId: ids[0],
      name: "합성 고객사 조회 대상",
      timezone: "Asia/Seoul",
      today,
      status: "active",
      modules: ["근태·휴가", "HRIS"],
      headcount: 0,
      accounts: 0,
      creditsThisMonth: 0,
    });
    expect(JSON.stringify(found)).not.toMatch(/email|empNo|employeeId|usage|audit|basis|password/i);
    await expect(f.auth.listTenants(session.token, { page: 0 })).rejects.toThrow();
    await expect(f.auth.listTenants(session.token, { search: "x".repeat(101) })).rejects.toThrow();
  });

  test("최초 비밀번호 변경과 인증 앱 등록 전에는 업무 세션이 없다", async () => {
    const f = await fixture();
    const login = await f.auth.login(
      { email: f.email, password: f.created.temporaryPassword },
      f.headers,
    );
    await expect(f.auth.withSession(login.token, async () => true)).rejects.toThrow();
    await expect(f.auth.beginEnrollment(login.token, null, f.headers)).rejects.toThrow();
    await expect(
      f.auth.beginEnrollment(login.token, f.created.temporaryPassword, f.headers),
    ).rejects.toThrow();
    const setup = await f.auth.beginEnrollment(login.token, password, f.headers);
    expect(setup.token).not.toBe(login.token);
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    await expect(f.auth.withSession(login.token, async () => true)).rejects.toThrow();
    await expect(f.auth.beginEnrollment(login.token, null, f.headers)).rejects.toThrow();
    await expect(
      f.auth.finishEnrollment(login.token, f.code(setup.secret), f.headers),
    ).rejects.toThrow();
    const complete = await f.auth.finishEnrollment(setup.token, f.code(setup.secret), f.headers);
    expect(complete.recoveryCodes).toHaveLength(10);
    expect(new Set(complete.recoveryCodes).size).toBe(10);
    await expect(
      f.auth.finishEnrollment(setup.token, f.code(setup.secret), f.headers),
    ).rejects.toThrow();
    await expect(f.auth.withSession(complete.token, async (_tx, actor) => actor)).resolves.toBe(
      f.created.userId,
    );
    const [stored] = await db
      .select()
      .from(operatorUsers)
      .where(eq(operatorUsers.id, f.created.userId));
    expect(JSON.stringify(stored)).not.toContain(setup.secret);
    const codes = await db
      .select()
      .from(operatorRecoveryCodes)
      .where(eq(operatorRecoveryCodes.userId, f.created.userId));
    expect(codes.map((c) => c.hash).sort()).toEqual(complete.recoveryCodes.map(tokenHash).sort());
  });

  test("비밀번호 단계와 고객사/임의 토큰은 정식 세션을 대신하지 못한다", async () => {
    const f = await fixture();
    const enrolled = await f.enroll();
    const login = await f.auth.login({ email: f.email, password }, f.headers);
    expect(login.stage).toBe("login");
    for (const token of [login.token, opaqueToken(), "customer-session"])
      await expect(f.auth.withSession(token, async () => true)).rejects.toThrow();
    f.tick(30_000);
    const done = await f.auth.completeLogin(login.token, f.code(enrolled.secret), f.headers);
    expect(done.token).not.toBe(login.token);
    await expect(
      f.auth.completeLogin(login.token, f.code(enrolled.secret), f.headers),
    ).rejects.toThrow();
    await expect(f.auth.withSession(done.token, async () => true)).resolves.toBe(true);
  });

  test("TOTP 허용 구간과 마지막 성공 구간 이후 조건을 정확히 적용한다", () => {
    const secret = newTotpSecret();
    const totp = new TOTP({ secret });
    const current = Math.floor(initial.getTime() / 30_000);
    for (const delta of [-1, 0, 1]) {
      const token = totp.generate({ timestamp: initial.getTime() + delta * 30_000 });
      expect(acceptedCounter(secret, token, initial, null)).toBe(current + delta);
      expect(acceptedCounter(secret, token, initial, current + delta)).toBeNull();
    }
    expect(
      acceptedCounter(
        secret,
        totp.generate({ timestamp: initial.getTime() + 60_000 }),
        initial,
        null,
      ),
    ).toBeNull();
    expect(acceptedCounter(secret, "1234567", initial, null)).toBeNull();
  });

  test("같은 TOTP로 다른 로그인 도전을 완료할 수 없다", async () => {
    const f = await fixture();
    const { secret } = await f.enroll();
    const one = await f.auth.login({ email: f.email, password }, f.headers);
    const two = await f.auth.login({ email: f.email, password }, f.headers);
    f.tick(30_000);
    await f.auth.completeLogin(one.token, f.code(secret), f.headers);
    await expect(f.auth.completeLogin(two.token, f.code(secret), f.headers)).rejects.toThrow();
    const [user] = await db
      .select()
      .from(operatorUsers)
      .where(eq(operatorUsers.id, f.created.userId));
    expect(user.failures).toBe(1);
  });

  test("실패5회 잠금은 롤백되지 않으며 비밀번호 성공만으로 초기화되지 않는다", async () => {
    const f = await fixture();
    const { secret } = await f.enroll();
    for (let i = 0; i < 4; i++)
      await expect(
        f.auth.login({ email: f.email, password: "wrong-password" }, f.headers),
      ).rejects.toThrow();
    const challenge = await f.auth.login({ email: f.email, password }, f.headers);
    // 잘못된 형식도 코드 시도 횟수에 포함한다.
    await expect(f.auth.completeLogin(challenge.token, "wrong", f.headers)).rejects.toThrow();
    const [user] = await db
      .select()
      .from(operatorUsers)
      .where(eq(operatorUsers.id, f.created.userId));
    expect(user.lockedUntil?.getTime()).toBe(f.now().getTime() + 15 * 60_000);
    await expect(f.auth.login({ email: f.email, password }, f.headers)).rejects.toThrow();
    f.tick(15 * 60_000);
    const retry = await f.auth.login({ email: f.email, password }, f.headers);
    await expect(
      f.auth.completeLogin(retry.token, f.code(secret), f.headers),
    ).resolves.toHaveProperty("token");
  });

  test("미활동15분과 절대8시간, 도전5분 경계를 지킨다", async () => {
    const f = await fixture();
    const a = await f.enroll();
    f.tick(15 * 60_000);
    await expect(f.auth.withSession(a.token, async () => true)).rejects.toThrow();
    const challenge = await f.auth.login({ email: f.email, password }, f.headers);
    f.tick(5 * 60_000);
    await expect(
      f.auth.completeLogin(challenge.token, f.code(a.secret), f.headers),
    ).rejects.toThrow();
    const next = await f.auth.login({ email: f.email, password }, f.headers);
    const complete = await f.auth.completeLogin(next.token, f.code(a.secret), f.headers);
    for (let i = 0; i < 47; i++) {
      f.tick(10 * 60_000);
      await f.auth.withSession(complete.token, async () => true);
    }
    f.tick(10 * 60_000);
    await expect(f.auth.withSession(complete.token, async () => true)).rejects.toThrow();
  });

  test("중요 작업은 새 TOTP 재인증5분 이내이고 세션 절대기한을 연장하지 않는다", async () => {
    const f = await fixture();
    const a = await f.enroll();
    await expect(f.auth.withSession(a.token, async () => true, true)).rejects.toThrow();
    f.tick(30_000);
    const reauth = await f.auth.reauthenticate(a.token, password, f.code(a.secret), f.headers);
    expect(reauth.token).not.toBe(a.token);
    await expect(f.auth.withSession(a.token, async () => true)).rejects.toThrow();
    await expect(f.auth.withSession(reauth.token, async () => true, true)).resolves.toBe(true);
    const [session] = await db
      .select()
      .from(operatorSessions)
      .where(eq(operatorSessions.tokenHash, tokenHash(reauth.token)));
    expect(session.expiresAt.getTime()).toBe(initial.getTime() + 8 * 60 * 60_000);
    f.tick(5 * 60_000);
    await expect(f.auth.withSession(reauth.token, async () => true, true)).rejects.toThrow();
  });

  test("잠금 전후 시각이 달라지면 새 시각으로 미활동 만료를 판단한다", async () => {
    const f = await fixture();
    const a = await f.enroll();
    let reads = 0;
    const auth = new OperatorAuthentication(db, {
      keys: () => keys,
      network,
      now: () => new Date(initial.getTime() + (reads++ === 0 ? 0 : 15 * 60_000)),
    });
    let executed = false;
    await expect(
      auth.withSession(a.token, async () => {
        executed = true;
      }),
    ).rejects.toThrow();
    expect(executed).toBe(false);
  });

  test("잠금 뒤 재인증5분이 지나면 중요 업무를 실행하지 않는다", async () => {
    const f = await fixture();
    const a = await f.enroll();
    f.tick(30_000);
    const reauth = await f.auth.reauthenticate(a.token, password, f.code(a.secret), f.headers);
    let reads = 0;
    const auth = new OperatorAuthentication(db, {
      keys: () => keys,
      network,
      now: () => new Date(f.now().getTime() + (reads++ === 0 ? 0 : 5 * 60_000)),
    });
    let executed = false;
    await expect(
      auth.withSession(
        reauth.token,
        async () => {
          executed = true;
        },
        true,
      ),
    ).rejects.toThrow();
    expect(executed).toBe(false);
  });

  test("복구코드 형식 오류도 인증 실패5회와 도전 폐기에 반영한다", async () => {
    const f = await fixture();
    await f.enroll();
    const challenge = await f.auth.login({ email: f.email, password }, f.headers);
    for (let i = 0; i < 5; i++)
      await expect(f.auth.recover(challenge.token, "bad", f.headers)).rejects.toThrow();
    const [user] = await db
      .select()
      .from(operatorUsers)
      .where(eq(operatorUsers.id, f.created.userId));
    expect(user.lockedUntil?.getTime()).toBe(f.now().getTime() + 15 * 60_000);
    expect(
      await db
        .select()
        .from(operatorSessions)
        .where(eq(operatorSessions.tokenHash, tokenHash(challenge.token))),
    ).toHaveLength(0);
  });

  test("복구코드는 한 번 소비되고 기존 전 세션과 코드를 폐기하며 재등록을 요구한다", async () => {
    const f = await fixture();
    const a = await f.enroll();
    const challenge = await f.auth.login({ email: f.email, password }, f.headers);
    const recovered = await f.auth.recover(challenge.token, a.recoveryCodes[0], f.headers);
    expect(recovered.stage).toBe("enroll");
    await expect(f.auth.withSession(a.token, async () => true)).rejects.toThrow();
    await expect(f.auth.withSession(recovered.token, async () => true)).rejects.toThrow();
    await expect(f.auth.recover(challenge.token, a.recoveryCodes[0], f.headers)).rejects.toThrow();
    expect(
      await db
        .select()
        .from(operatorRecoveryCodes)
        .where(eq(operatorRecoveryCodes.userId, f.created.userId)),
    ).toHaveLength(0);
    const setup = await f.auth.beginEnrollment(recovered.token, null, f.headers);
    expect(setup.secret).not.toBe(a.secret);
    await expect(
      f.auth.finishEnrollment(recovered.token, f.code(setup.secret), f.headers),
    ).resolves.toHaveProperty("token");
  });

  test("서버 복구도 비밀번호 변경과 재등록을 우회하지 못하고 중지는 재활성화하지 않는다", async () => {
    const f = await fixture();
    const a = await f.enroll();
    const recovered = await administerOperator(db, f.created.userId, "recover", f.now());
    await expect(f.auth.withSession(a.token, async () => true)).rejects.toThrow();
    const challenge = await f.auth.login(
      { email: f.email, password: recovered.temporaryPassword as string },
      f.headers,
    );
    expect(challenge.stage).toBe("enroll");
    await expect(f.auth.beginEnrollment(challenge.token, null, f.headers)).rejects.toThrow();
    await administerOperator(db, f.created.userId, "disable", f.now());
    await expect(
      f.auth.beginEnrollment(challenge.token, "changed-pass-1234", f.headers),
    ).rejects.toThrow();
    await expect(administerOperator(db, f.created.userId, "recover", f.now())).rejects.toThrow();
  });

  test("위조 프록시/빈 증명/변형 IP를 거부하고 IP 원문을 남기지 않는다", async () => {
    const f = await fixture();
    await expect(f.auth.login({ email: f.email, password }, new Headers())).rejects.toThrow();
    for (const ip of ["x", "127.0.0.1, 10.0.0.1", ""]) {
      const headers = new Headers(f.headers);
      headers.set("x-operator-client-ip", ip);
      await expect(f.auth.login({ email: f.email, password }, headers)).rejects.toThrow();
    }
    const wrong = new Headers(f.headers);
    wrong.set("x-operator-proxy-token", "x".repeat(network.proxyToken.length));
    await expect(f.auth.login({ email: f.email, password }, wrong)).rejects.toThrow();
    await f.auth.login({ email: f.email, password: f.created.temporaryPassword }, f.headers);
    const rows = await db.select().from(operatorRateLimits);
    expect(JSON.stringify(rows)).not.toContain(f.headers.get("x-operator-client-ip"));
    expect(rows.every((r) => /^[0-9a-f]{64}:\d+$/.test(r.key))).toBe(true);
  });

  test("공유 IP 분당20회 제한이 서로 다른 서비스 인스턴스에서도 유지된다", async () => {
    const f = await fixture();
    const second = new OperatorAuthentication(db, { keys: () => keys, network, now: f.now });
    for (let i = 0; i < 20; i++)
      await expect(
        (i % 2 ? f.auth : second).login({ email: "missing@operator.test", password }, f.headers),
      ).rejects.toThrow();
    await expect(
      second.login({ email: f.email, password: f.created.temporaryPassword }, f.headers),
    ).rejects.toThrow();
    f.tick(60_000);
    await expect(
      second.login({ email: f.email, password: f.created.temporaryPassword }, f.headers),
    ).resolves.toHaveProperty("token");
  });

  test("운영사 감사에 비밀번호/비밀/복구 원문을 복제하지 않는다", async () => {
    const f = await fixture();
    const a = await f.enroll();
    const rows = await db
      .select()
      .from(operatorAudit)
      .where(eq(operatorAudit.actorId, f.created.userId));
    const data = JSON.stringify(rows);
    for (const secret of [password, a.secret, a.token, ...a.recoveryCodes])
      expect(data).not.toContain(secret);
    await expect(
      db
        .update(operatorAudit)
        .set({ action: "modified" })
        .where(eq(operatorAudit.actorId, f.created.userId)),
    ).rejects.toMatchObject({ cause: { message: "operator audit is append only" } });
    await expect(
      db.delete(operatorAudit).where(eq(operatorAudit.actorId, f.created.userId)),
    ).rejects.toMatchObject({ cause: { message: "operator audit is append only" } });
  });

  test("업무 콜백 실패는 변경과 세션 갱신을 함께 되돌린다", async () => {
    const f = await fixture();
    const a = await f.enroll();
    f.tick(60_000);
    await expect(
      f.auth.withSession(a.token, async (tx, actorId, now) => {
        await tx.insert(operatorAudit).values({ action: "must.rollback", actorId, createdAt: now });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    const [session] = await db
      .select()
      .from(operatorSessions)
      .where(eq(operatorSessions.tokenHash, tokenHash(a.token)));
    expect(session.lastSeenAt.getTime()).toBe(initial.getTime());
    expect(
      await db.select().from(operatorAudit).where(eq(operatorAudit.action, "must.rollback")),
    ).toHaveLength(0);
  });

  test("암호문/태그/계정/목적/키 누락과 변경은 평문 대체 없이 거부한다", () => {
    const user = randomUUID(),
      binding = randomUUID();
    const secret = newTotpSecret();
    const sealed = protectSecret(secret, user, "pending", binding, keys);
    expect(revealSecret(sealed, user, "pending", binding, keys)).toBe(secret);
    expect(() => revealSecret(sealed, randomUUID(), "pending", binding, keys)).toThrow();
    expect(() => revealSecret(sealed, user, "totp", binding, keys)).toThrow();
    expect(() =>
      revealSecret(
        { ...sealed, tag: randomBytes(16).toString("base64") },
        user,
        "pending",
        binding,
        keys,
      ),
    ).toThrow();
    expect(() =>
      revealSecret({ ...sealed, ciphertext: "garbage" }, user, "pending", binding, keys),
    ).toThrow();
    expect(() =>
      revealSecret(sealed, user, "pending", binding, { active: "missing", keys: new Map() }),
    ).toThrow();
  });

  test("진행 중 등록과 활성 TOTP 키교체 후 옛 키 제거 및 별도 복구가 가능하다", async () => {
    const f = await fixture();
    const a = await f.enroll();
    const other = await fixture();
    const challenge = await other.auth.login(
      { email: other.email, password: other.created.temporaryPassword },
      other.headers,
    );
    const pending = await other.auth.beginEnrollment(challenge.token, password, other.headers);
    const next = { active: "next", keys: new Map([...keys.keys, ["next", randomBytes(32)]]) };
    await verifyOperatorKeys(db, next, true);
    await verifyOperatorKeys(db, next, true);
    const onlyNew = { active: "next", keys: new Map([["next", next.keys.get("next") as Buffer]]) };
    expect((await verifyOperatorKeys(db, onlyNew)).checked).toBeGreaterThanOrEqual(2);
    const dump = await client.dumpDataDir("none");
    const restored = new PGlite({ loadDataDir: dump });
    await restored.waitReady;
    try {
      const restoredDb = drizzle(restored, { schema });
      expect((await verifyOperatorKeys(restoredDb, onlyNew)).checked).toBeGreaterThanOrEqual(2);
      const auth = new OperatorAuthentication(restoredDb, {
        keys: () => onlyNew,
        network,
        now: () => new Date(initial.getTime() + 30_000),
      });
      const login = await auth.login({ email: f.email, password }, f.headers);
      await expect(
        auth.completeLogin(
          login.token,
          new TOTP({ secret: a.secret }).generate({ timestamp: initial.getTime() + 30_000 }),
          f.headers,
        ),
      ).resolves.toHaveProperty("token");
      const resumed = await new OperatorAuthentication(restoredDb, {
        keys: () => onlyNew,
        network,
        now: other.now,
      }).beginEnrollment(pending.token, null, other.headers);
      expect(resumed.secret).toBe(pending.secret);
    } finally {
      await restored.close();
    }
    // 다른 시험은 기존 키를 사용하므로 메모리 전용 시험DB를 원래 키로 돌린다.
    await verifyOperatorKeys(db, { active: keys.active, keys: next.keys }, true);
  });

  test("환경 키와 운영 전용 origin은 빠지거나 잘못되면 실패한다", () => {
    expect(() => operatorKeys({})).toThrow();
    expect(() => operatorNetworkConfig({})).toThrow();
    expect(() => operatorOrigin({ NODE_ENV: "production" })).toThrow();
    expect(() => operatorOrigin({ OPERATOR_ORIGIN: "http://operator.example.test" })).toThrow();
    expect(operatorOrigin({ OPERATOR_ORIGIN: "https://operator.example.test" })).toBe(
      "https://operator.example.test",
    );
    expect(operatorOrigin({})).toBeNull();
  });
});
