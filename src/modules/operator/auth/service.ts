import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import bcrypt from "bcryptjs";
import { and, eq, lt, sql } from "drizzle-orm";
import { loadEnv, operatorKeys, type operatorNetworkConfig, type RecordKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { passwordProblem } from "@/modules/auth";
import { type ModuleCode, moduleLabel } from "@/modules/subscription";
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
  OperatorAuthError,
  opaqueToken,
  protectSecret,
  revealSecret,
  tokenHash,
} from "./secrets";

type User = typeof operatorUsers.$inferSelect;
type Session = typeof operatorSessions.$inferSelect;
type Network = ReturnType<typeof operatorNetworkConfig>;
type Options = { keys: () => RecordKeys; network: Network; now?: () => Date };
const MINUTE = 60_000;
const fail = () => new OperatorAuthError();
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
let dummyHash: Promise<string> | undefined;

export type OperatorTenantStatus = "active" | "scheduled" | "inactive" | "preparing";
export type OperatorTenantListFilter = {
  search?: string;
  status?: OperatorTenantStatus;
  page?: number;
};
export type OperatorTenantListItem = {
  tenantId: string;
  name: string;
  openedOn: string;
  timezone: string;
  today: string;
  status: OperatorTenantStatus;
  modules: string[];
  headcount: number;
  accounts: number;
  creditsThisMonth: number;
};
export type OperatorTenantList = {
  items: OperatorTenantListItem[];
  page: number;
  pageSize: 50;
  total: number;
};

// 웹 경로는 아직 연결하지 않는다. 인증 경계의 합성 검증을 마친 뒤 제한된 콘솔 작업만 연결한다.
export class OperatorAuthentication {
  constructor(
    private readonly db: Db,
    private readonly options: Options,
  ) {}

  private now() {
    return new Date((this.options.now?.() ?? new Date()).getTime());
  }

  // 실패 횟수·도전 폐기·잠금은 인증 실패와 별개로 커밋해야 한다.
  private async atomic<T>(fn: (tx: Tx, now: Date) => Promise<T | OperatorAuthError>): Promise<T> {
    const result = await this.db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_auth`);
      return fn(tx, this.now());
    });
    if (result instanceof OperatorAuthError) throw result;
    return result;
  }

  private audit(tx: Tx, action: string, now: Date, actorId?: string) {
    return tx.insert(operatorAudit).values({ action, createdAt: now, actorId, targetId: actorId });
  }

  private ipKey(headers: Headers) {
    const proof = headers.get("x-operator-proxy-token") ?? "";
    const expected = this.options.network.proxyToken;
    const ip = headers.get("x-operator-client-ip") ?? "";
    if (
      !expected ||
      Buffer.byteLength(proof) !== Buffer.byteLength(expected) ||
      !isIP(ip) ||
      !timingSafeEqual(Buffer.from(proof), Buffer.from(expected))
    )
      throw fail();
    // IPv6의 서로 다른 문자열 표기를 정규화한다. 원문은 DB/감사에 전달하지 않는다.
    const normalized = isIP(ip) === 6 ? new URL(`http://[${ip}]`).hostname.toLowerCase() : ip;
    return createHmac("sha256", this.options.network.rateKey).update(normalized).digest("hex");
  }

  private async rate(tx: Tx, ipKey: string, now: Date): Promise<boolean> {
    await tx.delete(operatorRateLimits).where(lt(operatorRateLimits.expiresAt, now));
    const key = `${ipKey}:${Math.floor(now.getTime() / MINUTE)}`;
    const [row] = await tx
      .insert(operatorRateLimits)
      .values({ key, attempts: 1, expiresAt: new Date(now.getTime() + 48 * 60 * MINUTE) })
      .onConflictDoUpdate({
        target: operatorRateLimits.key,
        set: { attempts: sql`least(${operatorRateLimits.attempts} + 1, 21)` },
      })
      .returning();
    const current = this.now();
    if (Math.floor(current.getTime() / MINUTE) !== Math.floor(now.getTime() / MINUTE))
      return this.rate(tx, ipKey, current);
    return row.attempts <= 20;
  }

  private async createSession(tx: Tx, user: User, kind: Session["kind"], now: Date) {
    await tx
      .delete(operatorSessions)
      .where(and(eq(operatorSessions.userId, user.id), lt(operatorSessions.expiresAt, now)));
    const token = opaqueToken();
    const [session] = await tx
      .insert(operatorSessions)
      .values({
        tokenHash: tokenHash(token),
        userId: user.id,
        generation: user.generation,
        kind,
        createdAt: now,
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + (kind === "session" ? 8 * 60 : 5) * MINUTE),
      })
      .returning();
    return { token, session };
  }

  private async resolve(tx: Tx, token: string, kind: Session["kind"], now: Date) {
    if (!tokenFormat.test(token)) return null;
    const [found] = await tx
      .select({ userId: operatorSessions.userId })
      .from(operatorSessions)
      .where(eq(operatorSessions.tokenHash, tokenHash(token)));
    if (!found) return null;
    // 모든 인증/복구/중지는 사용자→세션 순으로 잠근다.
    const [user] = await tx
      .select()
      .from(operatorUsers)
      .where(eq(operatorUsers.id, found.userId))
      .for("update");
    const [session] = await tx
      .select()
      .from(operatorSessions)
      .where(eq(operatorSessions.tokenHash, tokenHash(token)))
      .for("update");
    // 두 잠금이 모두 끝난 뒤 현재시각을 읽는다.
    now = this.now();
    if (!user || !session) return null;
    const expired =
      session.expiresAt <= now ||
      session.lastSeenAt > now ||
      session.createdAt > now ||
      (session.kind === "session" && now.getTime() - session.lastSeenAt.getTime() >= 15 * MINUTE);
    if (expired || user.disabledAt || user.generation !== session.generation) {
      await tx.delete(operatorSessions).where(eq(operatorSessions.id, session.id));
      return null;
    }
    if (session.kind !== kind || (kind === "session" && (user.mustChangePassword || !user.secret)))
      return null;
    return { user, session, now };
  }

  private async wrong(tx: Tx, user: User, now: Date, session?: Session) {
    const lock = user.failures + 1 >= 5;
    await tx
      .update(operatorUsers)
      .set({
        failures: lock ? 0 : user.failures + 1,
        lockedUntil: lock ? new Date(now.getTime() + 15 * MINUTE) : user.lockedUntil,
      })
      .where(eq(operatorUsers.id, user.id));
    if (session) {
      if (lock || session.failures + 1 >= 5)
        await tx.delete(operatorSessions).where(eq(operatorSessions.id, session.id));
      else
        await tx
          .update(operatorSessions)
          .set({ failures: session.failures + 1 })
          .where(eq(operatorSessions.id, session.id));
    }
    await this.audit(tx, lock ? "operator.auth.locked" : "operator.auth.failed", now, user.id);
    return fail();
  }

  async login(input: { email: string; password: string }, headers: Headers) {
    const ip = this.ipKey(headers);
    if (input.email.length > 254 || Buffer.byteLength(input.password) > 72) throw fail();
    return this.atomic(async (tx, now) => {
      if (!(await this.rate(tx, ip, now))) return fail();
      const [user] = await tx
        .select()
        .from(operatorUsers)
        .where(eq(operatorUsers.email, input.email.trim().toLowerCase()))
        .for("update");
      dummyHash ??= bcrypt.hash(opaqueToken(), loadEnv().bcryptCost);
      const correct = await bcrypt.compare(input.password, user?.passwordHash ?? (await dummyHash));
      now = this.now();
      if (!user) return fail();
      if (user.disabledAt || (user.lockedUntil && user.lockedUntil > now)) return fail();
      if (!correct) return this.wrong(tx, user, now);
      // 비밀번호 확인만으로 실패 횟수를 초기화하지 않는다. TOTP까지 성공해야 한다.
      const kind = user.mustChangePassword || !user.secret ? "enroll" : "login";
      const { token } = await this.createSession(tx, user, kind, now);
      await this.audit(tx, "operator.auth.password", now, user.id);
      return { token, stage: kind, passwordChangeRequired: Boolean(user.mustChangePassword) };
    });
  }

  async beginEnrollment(token: string, newPassword: string | null, headers: Headers) {
    const ip = this.ipKey(headers);
    if (newPassword !== null && passwordProblem(newPassword)) throw fail();
    return this.atomic(async (tx, now) => {
      if (!(await this.rate(tx, ip, now))) return fail();
      const state = await this.resolve(tx, token, "enroll", now);
      now = state?.now ?? this.now();
      if (!state || (state.user.lockedUntil && state.user.lockedUntil > now)) return fail();
      const { user } = state;
      let session = state.session;
      let registrationToken = token;
      if (user.mustChangePassword) {
        if (newPassword === null || (await bcrypt.compare(newPassword, user.passwordHash)))
          return fail();
        const passwordHash = await bcrypt.hash(newPassword, loadEnv().bcryptCost);
        now = this.now();
        if (session.expiresAt <= now) return fail();
        const next = {
          ...user,
          passwordHash,
          mustChangePassword: 0,
          generation: user.generation + 1,
        };
        await tx
          .update(operatorUsers)
          .set({ passwordHash, mustChangePassword: 0, generation: next.generation })
          .where(eq(operatorUsers.id, user.id));
        await tx.delete(operatorSessions).where(eq(operatorSessions.userId, user.id));
        const replacement = await this.createSession(tx, next, "enroll", now);
        session = replacement.session;
        registrationToken = replacement.token;
        await this.audit(tx, "operator.password.changed", now, user.id);
      } else if (newPassword !== null) return fail();
      const secret = session.pendingSecret
        ? revealSecret(session.pendingSecret, user.id, "pending", session.id, this.options.keys())
        : newTotpSecret();
      if (!session.pendingSecret)
        await tx
          .update(operatorSessions)
          .set({
            pendingSecret: protectSecret(
              secret,
              user.id,
              "pending",
              session.id,
              this.options.keys(),
            ),
          })
          .where(eq(operatorSessions.id, session.id));
      return { secret, token: registrationToken };
    });
  }

  async finishEnrollment(token: string, code: string, headers: Headers) {
    const ip = this.ipKey(headers);
    return this.atomic(async (tx, now) => {
      if (!(await this.rate(tx, ip, now))) return fail();
      const state = await this.resolve(tx, token, "enroll", now);
      now = state?.now ?? this.now();
      if (
        !state ||
        state.user.mustChangePassword ||
        !state.session.pendingSecret ||
        (state.user.lockedUntil && state.user.lockedUntil > now)
      )
        return fail();
      const { user, session } = state;
      const secret = revealSecret(
        state.session.pendingSecret,
        user.id,
        "pending",
        session.id,
        this.options.keys(),
      );
      const counter = acceptedCounter(secret, code, now, null);
      if (counter === null) return this.wrong(tx, user, now, session);
      const next = {
        ...user,
        generation: user.generation + 1,
        secret: protectSecret(secret, user.id, "totp", user.id, this.options.keys()),
        lastCounter: counter,
        mustChangePassword: 0,
        failures: 0,
        lockedUntil: null,
      };
      await tx
        .update(operatorUsers)
        .set({
          generation: next.generation,
          secret: next.secret,
          lastCounter: counter,
          failures: 0,
          lockedUntil: null,
        })
        .where(eq(operatorUsers.id, user.id));
      await tx.delete(operatorSessions).where(eq(operatorSessions.userId, user.id));
      await tx.delete(operatorRecoveryCodes).where(eq(operatorRecoveryCodes.userId, user.id));
      const recoveryCodes = Array.from({ length: 10 }, opaqueToken);
      await tx
        .insert(operatorRecoveryCodes)
        .values(recoveryCodes.map((code) => ({ hash: tokenHash(code), userId: user.id })));
      const created = await this.createSession(tx, next, "session", now);
      await this.audit(tx, "operator.totp.enrolled", now, user.id);
      return { token: created.token, recoveryCodes };
    });
  }

  async completeLogin(token: string, code: string, headers: Headers) {
    const ip = this.ipKey(headers);
    return this.atomic(async (tx, now) => {
      if (!(await this.rate(tx, ip, now))) return fail();
      const state = await this.resolve(tx, token, "login", now);
      now = state?.now ?? this.now();
      if (
        !state?.user.secret ||
        state.user.mustChangePassword ||
        (state.user.lockedUntil && state.user.lockedUntil > now)
      )
        return fail();
      const { user, session } = state;
      const secret = revealSecret(state.user.secret, user.id, "totp", user.id, this.options.keys());
      const counter = acceptedCounter(secret, code, now, user.lastCounter);
      if (counter === null) return this.wrong(tx, user, now, session);
      await tx
        .update(operatorUsers)
        .set({ lastCounter: counter, failures: 0, lockedUntil: null })
        .where(eq(operatorUsers.id, user.id));
      await tx.delete(operatorSessions).where(eq(operatorSessions.id, session.id));
      const result = await this.createSession(tx, user, "session", now);
      await this.audit(tx, "operator.login.success", now, user.id);
      return { token: result.token };
    });
  }

  async recover(token: string, code: string, headers: Headers) {
    const ip = this.ipKey(headers);
    return this.atomic(async (tx, now) => {
      if (!(await this.rate(tx, ip, now))) return fail();
      const state = await this.resolve(tx, token, "login", now);
      now = state?.now ?? this.now();
      if (!state || (state.user.lockedUntil && state.user.lockedUntil > now)) return fail();
      const { user, session } = state;
      if (!tokenFormat.test(code)) return this.wrong(tx, user, now, session);
      const [consumed] = await tx
        .delete(operatorRecoveryCodes)
        .where(
          and(
            eq(operatorRecoveryCodes.hash, tokenHash(code)),
            eq(operatorRecoveryCodes.userId, user.id),
          ),
        )
        .returning();
      if (!consumed) return this.wrong(tx, user, now, session);
      const next = {
        ...user,
        secret: null,
        lastCounter: null,
        generation: user.generation + 1,
        failures: 0,
        lockedUntil: null,
      };
      await tx
        .update(operatorUsers)
        .set({
          secret: null,
          lastCounter: null,
          generation: next.generation,
          failures: 0,
          lockedUntil: null,
        })
        .where(eq(operatorUsers.id, user.id));
      await tx.delete(operatorRecoveryCodes).where(eq(operatorRecoveryCodes.userId, user.id));
      await tx.delete(operatorSessions).where(eq(operatorSessions.userId, user.id));
      await this.audit(tx, "operator.recovery.used", now, user.id);
      const result = await this.createSession(tx, next, "enroll", now);
      return { token: result.token, stage: "enroll" as const };
    });
  }

  async reauthenticate(token: string, password: string, code: string, headers: Headers) {
    const ip = this.ipKey(headers);
    if (Buffer.byteLength(password) > 72) throw fail();
    return this.atomic(async (tx, now) => {
      if (!(await this.rate(tx, ip, now))) return fail();
      const state = await this.resolve(tx, token, "session", now);
      now = state?.now ?? this.now();
      if (!state?.user.secret || (state.user.lockedUntil && state.user.lockedUntil > now))
        return fail();
      const { user, session } = state;
      const counter = acceptedCounter(
        revealSecret(state.user.secret, user.id, "totp", user.id, this.options.keys()),
        code,
        now,
        user.lastCounter,
      );
      if (!(await bcrypt.compare(password, user.passwordHash)) || counter === null)
        return this.wrong(tx, user, now, session);
      await tx
        .update(operatorUsers)
        .set({ lastCounter: counter, failures: 0, lockedUntil: null })
        .where(eq(operatorUsers.id, user.id));
      // 재인증도 세션 토큰을 교체한다.
      await tx.delete(operatorSessions).where(eq(operatorSessions.id, session.id));
      const created = await this.createSession(tx, user, "session", now);
      await tx
        .update(operatorSessions)
        .set({ createdAt: session.createdAt, expiresAt: session.expiresAt, reauthenticatedAt: now })
        .where(eq(operatorSessions.id, created.session.id));
      await this.audit(tx, "operator.reauthenticated", now, user.id);
      return { token: created.token };
    });
  }

  // 인증 후 실행할 고정 서버 작업만 여기에 연결한다. 브라우저 입력을 콜백/SQL로 받지 않는다.
  async withSession<T>(
    token: string,
    fn: (tx: Tx, actorId: string, now: Date) => Promise<T>,
    important = false,
  ) {
    return this.atomic(async (tx, now) => {
      const state = await this.resolve(tx, token, "session", now);
      now = state?.now ?? this.now();
      if (!state || (state.user.lockedUntil && state.user.lockedUntil > now)) return fail();
      const reauth = state.session.reauthenticatedAt;
      if (important && (!reauth || reauth > now || now.getTime() - reauth.getTime() >= 5 * MINUTE))
        return fail();
      await tx
        .update(operatorSessions)
        .set({ lastSeenAt: now })
        .where(eq(operatorSessions.id, state.session.id));
      return fn(tx, state.user.id, now);
    });
  }

  // 인증 후 목록 함수와 별도 집계 함수만 호출한다. 인사·계정·크레딧 원본 행은 응답하지 않는다.
  async listTenants(
    token: string,
    filter: OperatorTenantListFilter = {},
  ): Promise<OperatorTenantList> {
    if (!filter || typeof filter !== "object") throw fail();
    const rawSearch = filter.search ?? "";
    if (typeof rawSearch !== "string") throw fail();
    const search = rawSearch.trim();
    const status = filter.status ?? "all";
    const page = filter.page ?? 1;
    if (
      search.length > 100 ||
      !["all", "active", "scheduled", "inactive", "preparing"].includes(status) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 2001
    )
      throw fail();
    return this.withSession(token, async (tx) => {
      const result = await tx.execute(sql`
        select t.tenant_id, t.name, t.opened_on::text, t.timezone, t.tenant_today::text,
          t.status, t.modules, t.total_count,
          m.headcount, m.account_count, m.credits_this_month
        from operator_list_tenants(${search}, ${status}, ${(page - 1) * 50}, 50) t
        left join lateral (
          select * from operator_tenant_metrics(t.tenant_id) where t.tenant_id is not null
        ) m on true
      `);
      const rows = result.rows as {
        tenant_id: string | null;
        name: string;
        opened_on: string;
        timezone: string;
        tenant_today: string;
        status: OperatorTenantStatus;
        modules: ModuleCode[];
        total_count: number | string;
        headcount: number | string | null;
        account_count: number | string | null;
        credits_this_month: number | string | null;
      }[];
      const items = rows.flatMap((row) =>
        row.tenant_id === null
          ? []
          : [
              {
                tenantId: row.tenant_id,
                name: row.name,
                openedOn: row.opened_on,
                timezone: row.timezone,
                today: row.tenant_today,
                status: row.status,
                modules: row.modules.map(moduleLabel),
                headcount: Number(row.headcount ?? 0),
                accounts: Number(row.account_count ?? 0),
                creditsThisMonth: Number(row.credits_this_month ?? 0),
              },
            ],
      );
      return {
        items,
        page,
        pageSize: 50,
        total: rows.length ? Number(rows[0].total_count) : 0,
      };
    });
  }

  async logout(token: string) {
    if (!tokenFormat.test(token)) return;
    await this.atomic(async (tx, now) => {
      const state = await this.resolve(tx, token, "session", now);
      now = state?.now ?? this.now();
      if (state) {
        await tx.delete(operatorSessions).where(eq(operatorSessions.id, state.session.id));
        await this.audit(tx, "operator.logout", now, state.user.id);
      }
    });
  }
}

// 서버 전용 명령 함수. API/서버 액션에는 노출하지 않는다.
export async function provisionOperator(db: Db, email: string, now = new Date()) {
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw fail();
  const password = `A7${opaqueToken()}`;
  const userId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local role operator_auth`);
    await tx.insert(operatorUsers).values({
      id: userId,
      email: normalized,
      passwordHash: await bcrypt.hash(password, loadEnv().bcryptCost),
    });
    await tx
      .insert(operatorAudit)
      .values({ action: "operator.provisioned", targetId: userId, createdAt: now });
  });
  return { userId, temporaryPassword: password };
}

export async function administerOperator(
  db: Db,
  userId: string,
  action: "disable" | "recover",
  now = new Date(),
) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) throw fail();
  const password = action === "recover" ? `A7${opaqueToken()}` : null;
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local role operator_auth`);
    const [user] = await tx
      .select()
      .from(operatorUsers)
      .where(eq(operatorUsers.id, userId))
      .for("update");
    if (!user || user.disabledAt) throw fail();
    await tx
      .update(operatorUsers)
      .set(
        action === "disable"
          ? { disabledAt: now, generation: user.generation + 1 }
          : {
              passwordHash: await bcrypt.hash(password as string, loadEnv().bcryptCost),
              secret: null,
              mustChangePassword: 1,
              lastCounter: null,
              generation: user.generation + 1,
              failures: 0,
              lockedUntil: null,
            },
      )
      .where(eq(operatorUsers.id, userId));
    await tx.delete(operatorSessions).where(eq(operatorSessions.userId, userId));
    await tx.delete(operatorRecoveryCodes).where(eq(operatorRecoveryCodes.userId, userId));
    await tx
      .insert(operatorAudit)
      .values({ action: `operator.command.${action}`, targetId: userId, createdAt: now });
  });
  return { temporaryPassword: password };
}

export async function verifyOperatorKeys(
  db: Db,
  keys: RecordKeys = operatorKeys(),
  rotate = false,
) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local role operator_auth`);
    const rows = await tx
      .select({ id: operatorUsers.id })
      .from(operatorUsers)
      .orderBy(operatorUsers.id);
    let checked = 0;
    for (const row of rows) {
      const [user] = await tx
        .select()
        .from(operatorUsers)
        .where(eq(operatorUsers.id, row.id))
        .for("update");
      if (user.secret) {
        const secret = revealSecret(user.secret, user.id, "totp", user.id, keys);
        if (rotate && user.secret.keyVersion !== keys.active)
          await tx
            .update(operatorUsers)
            .set({ secret: protectSecret(secret, user.id, "totp", user.id, keys) })
            .where(eq(operatorUsers.id, user.id));
        checked++;
      }
      const sessions = await tx
        .select()
        .from(operatorSessions)
        .where(eq(operatorSessions.userId, user.id))
        .orderBy(operatorSessions.id)
        .for("update");
      for (const session of sessions)
        if (session.pendingSecret) {
          const secret = revealSecret(session.pendingSecret, user.id, "pending", session.id, keys);
          if (rotate && session.pendingSecret.keyVersion !== keys.active)
            await tx
              .update(operatorSessions)
              .set({ pendingSecret: protectSecret(secret, user.id, "pending", session.id, keys) })
              .where(eq(operatorSessions.id, session.id));
          checked++;
        }
    }
    return { checked };
  });
}
