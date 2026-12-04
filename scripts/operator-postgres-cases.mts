import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { OperatorAuthentication } from "@/modules/operator";
import {
  operatorRateLimits,
  operatorSessions,
  operatorUsers,
} from "@/modules/operator/auth/schema";
import { administerOperator, provisionOperator } from "@/modules/operator/commands";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function operatorPostgresCases(db: Db, blockedRace: Race) {
  const keys = operatorKeys({
    OPERATOR_ACTIVE_KEY_VERSION: "pg",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ pg: randomBytes(32).toString("base64") }),
  });
  const network = operatorNetworkConfig({
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  });
  const headers = () =>
    new Headers({
      "x-operator-proxy-token": network.proxyToken,
      "x-operator-client-ip": `2001:db8:${randomBytes(8).toString("hex").match(/.{4}/g)?.join(":")}::1`,
    });
  let now = new Date("2026-12-05T00:00:00Z");
  const options = { keys: () => keys, network, now: () => now };
  const auth = new OperatorAuthentication(db, options);
  const email = `${randomUUID()}@operator-pg.test`;
  const user = await provisionOperator(db, email, now);
  const h = headers();
  const password = "operator-pg-test-1234";
  const login = await auth.login({ email, password: user.temporaryPassword }, h);
  const setup = await auth.beginEnrollment(login.token, password, h);
  const secret = setup.secret;
  const code = () => new TOTP({ secret }).generate({ timestamp: now.getTime() });
  const enrolled = await auth.finishEnrollment(setup.token, code(), h);
  const onlyOne = (results: PromiseSettledResult<unknown>[]) => {
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  };

  // 같은 코드·서로 다른 도전의 경쟁: 사용자 행 잠금으로 구간을 한 번만 소비한다.
  const first = await auth.login({ email, password }, h);
  const second = await auth.login({ email, password }, h);
  now = new Date(now.getTime() + 30_000);
  onlyOne(
    await Promise.allSettled([
      auth.completeLogin(first.token, code(), h),
      auth.completeLogin(second.token, code(), h),
    ]),
  );

  // 보호된 업무 세션의 사용자 잠금을 잡고 복구코드 경쟁의 실제 대기를 확인한다.
  const recoveryA = await auth.login({ email, password }, h);
  const recoveryB = await auth.login({ email, password }, h);
  const observed = (mark: (tx: Tx) => Promise<void>) =>
    ({
      transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
        db.transaction(async (tx) => {
          await mark(tx);
          return fn(tx);
        }),
    }) as Db;
  const recovery = await blockedRace(
    async (ready, gate) =>
      auth.withSession(enrolled.token, async () => {
        ready();
        await gate;
      }),
    (mark) =>
      new OperatorAuthentication(observed(mark), options).recover(
        recoveryA.token,
        enrolled.recoveryCodes[0],
        h,
      ),
  );
  assert.ok(recovery.every((r) => r.status === "fulfilled"));
  await assert.rejects(auth.recover(recoveryB.token, enrolled.recoveryCodes[0], h));
  await assert.rejects(auth.withSession(enrolled.token, async () => true));

  // 복구 직후 중지/등록 완료가 경쟁하면 사용자 잠금 뒤 현재 상태를 다시 확인한다.
  const recoveryResult = recovery[1];
  assert.equal(recoveryResult.status, "fulfilled");
  if (recoveryResult.status !== "fulfilled") throw new Error("복구 시험 실패");
  const pendingToken = (recoveryResult.value as { token: string }).token;
  const pending = await auth.beginEnrollment(pendingToken, null, h);
  const pendingCode = new TOTP({ secret: pending.secret }).generate({ timestamp: now.getTime() });
  const disableRace = await blockedRace(
    (ready, gate) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_auth`);
        await tx
          .select()
          .from(operatorUsers)
          .where(eq(operatorUsers.id, user.userId))
          .for("update");
        await tx
          .update(operatorUsers)
          .set({ disabledAt: now, generation: sql`${operatorUsers.generation} + 1` })
          .where(eq(operatorUsers.id, user.userId));
        await tx.delete(operatorSessions).where(eq(operatorSessions.userId, user.userId));
        ready();
        await gate;
      }),
    (mark) =>
      new OperatorAuthentication(observed(mark), options).finishEnrollment(
        pendingToken,
        pendingCode,
        h,
      ),
  );
  assert.equal(disableRace[0].status, "fulfilled");
  assert.equal(disableRace[1].status, "rejected");
  await assert.rejects(administerOperator(db, user.userId, "recover", now));

  // 같은 IP의 서로 다른 계정 요청20개 한도를 병렬 트랜잭션에서 보장한다.
  const many = await provisionOperator(db, `${randomUUID()}@operator-pg.test`, now);
  const [manyUser] = await db.select().from(operatorUsers).where(eq(operatorUsers.id, many.userId));
  const shared = headers();
  const requests = await Promise.allSettled(
    Array.from({ length: 21 }, () =>
      auth.login({ email: manyUser.email, password: many.temporaryPassword }, shared),
    ),
  );
  assert.equal(requests.filter((r) => r.status === "fulfilled").length, 20);
  assert.equal(requests.filter((r) => r.status === "rejected").length, 1);
  const rates = await db.select().from(operatorRateLimits);
  assert.ok(rates.some((r) => r.attempts === 21));

  // 고객용 역할과 운영사 인증 역할이 서로의 데이터에 직접 접근하지 못한다.
  for (const query of [
    sql`select * from operator_users`,
    sql`select * from operator_sessions`,
    sql`select * from operator_audit`,
    sql`select * from operator_recovery_codes`,
  ]) {
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role app_user`);
        await tx.execute(query);
      }),
      (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
    );
  }
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_auth`);
      await tx.execute(sql`select * from employees`);
    }),
    (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
  );
  // 잠금 대기 도중 미활동/절대/재인증 기한을 넘으면 새 업무를 허용하지 않는다.
  for (const lockTarget of ["user", "session"] as const) {
    for (const boundary of ["idle", "absolute", "reauth"] as const) {
      const accountEmail = `${randomUUID()}@operator-pg.test`;
      const person = await provisionOperator(db, accountEmail, now);
      const requestHeaders = headers();
      const stage = await auth.login(
        { email: accountEmail, password: person.temporaryPassword },
        requestHeaders,
      );
      const registration = await auth.beginEnrollment(stage.token, password, requestHeaders);
      const generate = () =>
        new TOTP({ secret: registration.secret }).generate({ timestamp: now.getTime() });
      let session = await auth.finishEnrollment(registration.token, generate(), requestHeaders);
      if (boundary === "reauth") {
        now = new Date(now.getTime() + 30_000);
        const renewed = await auth.reauthenticate(
          session.token,
          password,
          generate(),
          requestHeaders,
        );
        session = { ...session, token: renewed.token };
      }
      const start = now;
      if (boundary === "absolute") {
        // 절대 기한을 단독으로 시험하도록 마지막 활동은 충분히 최근으로 둔다.
        now = new Date(start.getTime() + 8 * 60 * 60_000 - 30_000);
        await db
          .update(operatorSessions)
          .set({ lastSeenAt: now })
          .where(eq(operatorSessions.userId, person.userId));
      }
      let executed = false;
      const advance = () => {
        now = new Date(
          start.getTime() +
            (boundary === "idle"
              ? 15 * 60_000
              : boundary === "absolute"
                ? 8 * 60 * 60_000
                : 5 * 60_000),
        );
      };
      const race = await blockedRace(
        (ready, gate) =>
          lockTarget === "user"
            ? auth.withSession(session.token, async () => {
                ready();
                await gate;
                advance();
              })
            : db.transaction(async (tx) => {
                await tx.execute(sql`set local role operator_auth`);
                await tx
                  .select()
                  .from(operatorSessions)
                  .where(eq(operatorSessions.userId, person.userId))
                  .for("update");
                ready();
                await gate;
                advance();
              }),
        (mark) =>
          new OperatorAuthentication(observed(mark), options).withSession(
            session.token,
            async () => {
              executed = true;
            },
            boundary === "reauth",
          ),
      );
      assert.equal(race[0].status, "fulfilled");
      assert.equal(race[1].status, "rejected");
      assert.equal(executed, false);
    }
  }
  console.log(
    "실제 PostgreSQL 운영사 인증11종 통과(TOTP 중복·복구/중지 잠금·IP 병렬 제한·역할 격리·사용자/세션 각각 잠금 대기 후 미활동/절대/재인증 만료)",
  );
}
