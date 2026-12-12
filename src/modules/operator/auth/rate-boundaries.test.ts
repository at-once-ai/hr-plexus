import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import { createTestDb } from "@/test/db";
import { operatorAudit, operatorRateLimits, operatorSessions, operatorUsers } from "./schema";
import { tokenHash } from "./secrets";
import { OperatorAuthentication, provisionOperator } from "./service";

let db: Awaited<ReturnType<typeof createTestDb>>["db"];
let client: Awaited<ReturnType<typeof createTestDb>>["client"];
const initial = new Date("2026-12-12T00:00:00Z");
const retention = 48 * 60 * 60_000;
const password = "rate-boundary-test-1234";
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
  const parts = randomBytes(8).toString("hex").match(/.{4}/g)?.join(":");
  const ip = `2001:db8:${parts}::1`;
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": ip,
  });
  const auth = new OperatorAuthentication(db, { keys: () => keys, network, now: () => now });
  const digest = createHmac("sha256", network.rateKey)
    .update(new URL(`http://[${ip}]`).hostname.toLowerCase())
    .digest("hex");
  return {
    auth,
    headers,
    created,
    email,
    now: () => now,
    tick: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    rateKey: () => `${digest}:${Math.floor(now.getTime() / 60_000)}`,
    login: () => auth.login({ email, password: created.temporaryPassword }, headers),
    code: (secret: string) =>
      new TOTP({ secret, digits: 6, period: 30 }).generate({ timestamp: now.getTime() }),
  };
}

async function snapshot(userId: string) {
  return {
    rates: await db.select().from(operatorRateLimits).orderBy(operatorRateLimits.key),
    user: await db.select().from(operatorUsers).where(eq(operatorUsers.id, userId)),
    sessions: await db
      .select()
      .from(operatorSessions)
      .where(eq(operatorSessions.userId, userId))
      .orderBy(operatorSessions.id),
    audits: await db
      .select()
      .from(operatorAudit)
      .where(eq(operatorAudit.actorId, userId))
      .orderBy(operatorAudit.id),
  };
}

const failures = [
  {
    name: "만료 기록 삭제",
    revoke: sql`revoke delete on operator_rate_limits from operator_auth`,
    restore: sql`grant delete on operator_rate_limits to operator_auth`,
  },
  {
    name: "새 제한 기록 저장",
    revoke: sql`revoke insert on operator_rate_limits from operator_auth`,
    restore: sql`grant insert on operator_rate_limits to operator_auth`,
  },
  {
    name: "기존 제한 횟수 갱신",
    revoke: sql`revoke update on operator_rate_limits from operator_auth`,
    restore: sql`grant update on operator_rate_limits to operator_auth`,
  },
  {
    name: "제한표 SELECT 권한",
    revoke: sql`revoke select on operator_rate_limits from operator_auth`,
    restore: sql`grant select on operator_rate_limits to operator_auth`,
  },
];

describe("운영사 P4 제한 기록 정리와 저장소 장애", () => {
  test("제한 기록은 최초 요청부터 48시간 보존하고 횟수 증가로 만료를 연장하지 않는다", async () => {
    const f = await fixture();
    await f.login();
    const [first] = await db
      .select()
      .from(operatorRateLimits)
      .where(eq(operatorRateLimits.key, f.rateKey()));
    expect(first.attempts).toBe(1);
    expect(first.expiresAt.getTime()).toBe(initial.getTime() + retention);
    f.tick(1);
    await f.login();
    const [next] = await db
      .select()
      .from(operatorRateLimits)
      .where(eq(operatorRateLimits.key, f.rateKey()));
    expect(next.attempts).toBe(2);
    expect(next.expiresAt).toEqual(first.expiresAt);
  });

  test("48시간 경계 직전·일치 시 기록을 보존하고 지난 뒤 요청에서 만료 행만 정리한다", async () => {
    const f = await fixture();
    await f.login();
    const oldKey = f.rateKey();
    f.tick(retention - 1);
    await f.login();
    expect(
      await db.select().from(operatorRateLimits).where(eq(operatorRateLimits.key, oldKey)),
    ).toHaveLength(1);
    f.tick(1);
    await f.login();
    expect(
      await db.select().from(operatorRateLimits).where(eq(operatorRateLimits.key, oldKey)),
    ).toHaveLength(1);
    const currentKey = f.rateKey();
    const [current] = await db
      .select()
      .from(operatorRateLimits)
      .where(eq(operatorRateLimits.key, currentKey));
    f.tick(1);
    await f.login();
    expect(
      await db.select().from(operatorRateLimits).where(eq(operatorRateLimits.key, oldKey)),
    ).toHaveLength(0);
    const [remaining] = await db
      .select()
      .from(operatorRateLimits)
      .where(eq(operatorRateLimits.key, currentKey));
    expect(remaining.attempts).toBe(current.attempts + 1);
    expect(remaining.expiresAt).toEqual(current.expiresAt);
  });

  for (const phase of ["비밀번호", "TOTP"] as const) {
    for (const failure of failures) {
      test(`${phase}: ${failure.name} 장애 시 인증과 중간 정리를 되돌리고 복구 후 재시도한다`, async () => {
        const f = await fixture();
        let attempt: () => Promise<{ token: string }> = f.login;
        if (phase === "TOTP") {
          const first = await f.login();
          const setup = await f.auth.beginEnrollment(first.token, password, f.headers);
          await f.auth.finishEnrollment(setup.token, f.code(setup.secret), f.headers);
          f.tick(30_000);
          const challenge = await f.auth.login({ email: f.email, password }, f.headers);
          attempt = () => f.auth.completeLogin(challenge.token, f.code(setup.secret), f.headers);
        }
        // 서비스와 별개의 시험용 메모리 DB에서만 권한 장애를 주입한다.
        const expiredKey = `${randomBytes(32).toString("hex")}:1`;
        await db.insert(operatorRateLimits).values({
          key: expiredKey,
          attempts: 7,
          expiresAt: new Date(f.now().getTime() - 1),
        });
        // 갱신 장애도 실제 기존 행의 충돌 경로에서 검증한다.
        await db
          .insert(operatorRateLimits)
          .values({
            key: f.rateKey(),
            attempts: 1,
            expiresAt: new Date(f.now().getTime() + retention),
          })
          .onConflictDoNothing();
        const before = await snapshot(f.created.userId);
        try {
          await db.execute(failure.revoke);
          await expect(attempt()).rejects.toMatchObject({ cause: { code: "42501" } });
          // 대상 계정/세션/감사와 전체 제한표만 비교한다. 다른 계정 상태는 별도 범위다.
          expect(await snapshot(f.created.userId)).toEqual(before);
        } finally {
          await db.execute(failure.restore);
        }
        const success = await attempt();
        const [issued] = await db
          .select()
          .from(operatorSessions)
          .where(eq(operatorSessions.tokenHash, tokenHash(success.token)));
        expect(issued.userId).toBe(f.created.userId);
        expect(issued.kind).toBe(phase === "TOTP" ? "session" : "enroll");
        expect(
          await db.select().from(operatorRateLimits).where(eq(operatorRateLimits.key, expiredKey)),
        ).toHaveLength(0);
      });
    }
  }
});
