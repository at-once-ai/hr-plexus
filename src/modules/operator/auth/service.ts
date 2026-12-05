import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import bcrypt from "bcryptjs";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { loadEnv, operatorKeys, type operatorNetworkConfig, type RecordKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { tenants } from "@/db/tenants";
import { lockTimeline } from "@/db/timeline-lock";
import { LIMITS, tooLong } from "@/lib/input";
import { issueEmailToken, passwordProblem, recordAudit } from "@/modules/auth";
import { userRoles, users } from "@/modules/auth/schema";
import { type ModuleCode, moduleLabel } from "@/modules/subscription";
import { correctCreditUsage } from "@/modules/subscription/credits";
import {
  cancelReservation,
  changeEndDate,
  type StartInput,
  startSubscription,
} from "@/modules/subscription/subscriptions";
import { OperatorActionError } from "../errors";
import {
  operatorActionRequests,
  operatorAnnouncementRequests,
  operatorAnnouncements,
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

function publicAnnouncement<T extends { createdBy: string }>(row: T) {
  const { createdBy: _createdBy, ...safe } = row;
  return safe;
}

function hasForbiddenAnnouncementControl(value: string) {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
  });
}

export type OperatorTenantStatus = "active" | "scheduled" | "inactive" | "preparing" | "archived";
export type OperatorTenantListFilter = {
  search?: string;
  status?: OperatorTenantStatus;
  page?: number;
};
export type OperatorTenantListItem = {
  tenantId: string;
  name: string;
  nameVersion: number;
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

export type OperatorSubscriptionPeriod = {
  id: string;
  module: ModuleCode;
  startDate: string;
  endDate: string | null;
  version: number;
};

// 인증 후 실행되는 콘솔 작업은 고정된 서버 경로에만 연결한다. 브라우저 입력을 콜백/SQL로 받지 않는다.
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
      !["all", "active", "scheduled", "inactive", "preparing", "archived"].includes(status) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 2001
    )
      throw fail();
    return this.withSession(token, async (tx) => {
      const result = await tx.execute(sql`
        select t.tenant_id, t.name, operator_tenant_name_version(t.tenant_id) as name_version,
          t.opened_on::text, t.timezone, t.tenant_today::text,
          t.status, t.modules, t.total_count,
          m.headcount, m.account_count, m.credits_this_month
        from operator_list_tenants(${search}, ${status}, ${(page - 1) * 50}, 50) t
        left join lateral (
          select * from operator_tenant_metrics(t.tenant_id)
          where t.tenant_id is not null and t.status <> 'archived'
        ) m on true
      `);
      const rows = result.rows as {
        tenant_id: string | null;
        name: string;
        name_version: number | null;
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
                nameVersion: Number(row.name_version ?? 1),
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

  // 구독 기간은 제한된 DB 함수만 통해 읽는다. 고객사 업무 표나 근거 문구는 반환하지 않는다.
  async listTenantSubscriptions(
    token: string,
    tenantId: string,
  ): Promise<OperatorSubscriptionPeriod[]> {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)
    )
      throw fail();
    return this.withSession(token, async (tx) => {
      const result = await tx.execute(sql`
        select subscription_id, module, start_date::text, end_date::text, version
        from operator_tenant_subscriptions(${tenantId}::uuid)
      `);
      return (
        result.rows as {
          subscription_id: string;
          module: ModuleCode;
          start_date: string;
          end_date: string | null;
          version: number;
        }[]
      ).map((row) => ({
        id: row.subscription_id,
        module: row.module,
        startDate: row.start_date,
        endDate: row.end_date,
        version: row.version,
      }));
    });
  }

  private async withTenantSystemSession<T>(
    token: string,
    tenantId: string,
    action: string,
    requestKey: string,
    requestHash: string,
    fn: (tx: Tx, actorId: string, workId: string, now: Date) => Promise<T>,
    persistResult: (result: T) => Record<string, unknown> = (result) =>
      result as Record<string, unknown>,
    beforeTenantContext?: (tx: Tx) => Promise<void>,
  ) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)
    )
      throw fail();
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        requestKey,
      ) ||
      !/^[0-9a-f]{64}$/.test(requestHash)
    )
      throw fail();
    return this.withSession(
      token,
      async (tx, actorId, now) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`${actorId}:${requestKey}`}, 0))`,
        );
        const [previous] = await tx
          .select()
          .from(operatorActionRequests)
          .where(
            and(
              eq(operatorActionRequests.actorId, actorId),
              eq(operatorActionRequests.requestKey, requestKey),
            ),
          );
        if (previous) {
          if (
            previous.tenantId !== tenantId ||
            previous.action !== action ||
            previous.requestHash !== requestHash
          )
            throw new OperatorActionError("이 요청 키는 다른 변경에 이미 사용되었습니다.");
          return previous.result as T;
        }
        await beforeTenantContext?.(tx);
        const workId = randomUUID();
        // 인증·세션 잠금을 유지한 한 트랜잭션에서만 고정 서버 작업으로 역할을 전환한다.
        await tx.execute(sql`reset role`);
        await tx.execute(sql`
          select set_config('app.tenant_id', ${tenantId}, true),
            set_config('app.actor', 'system', true),
            set_config('app.user_id', '', true),
            set_config('app.today', '', true),
            set_config('app.as_of', '', true),
            set_config('app.operator_id', ${actorId}, true),
            set_config('app.operator_work_id', ${workId}, true)
        `);
        await tx.execute(sql`set local role app_user`);
        const result = await fn(tx, actorId, workId, now);
        await tx.execute(sql`reset role`);
        await tx.execute(sql`set local role operator_auth`);
        await tx.insert(operatorAudit).values({
          id: workId,
          actorId,
          action,
          targetId: tenantId,
          createdAt: now,
        });
        await tx.insert(operatorActionRequests).values({
          actorId,
          requestKey,
          tenantId,
          action,
          requestHash,
          result: persistResult(result),
          createdAt: now,
        });
        return result;
      },
      true,
    );
  }

  async startTenantSubscription(
    token: string,
    tenantId: string,
    requestKey: string,
    input: StartInput,
  ) {
    if (input.expectedVersion !== 0) throw fail();
    const action = "operator.subscription.start";
    const requestHash = createHash("sha256")
      .update(
        JSON.stringify([
          tenantId,
          action,
          input.module,
          input.startDate,
          input.endDate ?? null,
          input.basis,
          input.expectedVersion,
        ]),
      )
      .digest("hex");
    return this.withTenantSystemSession(token, tenantId, action, requestKey, requestHash, (tx) =>
      startSubscription(tx, input),
    );
  }

  async changeTenantSubscriptionEndDate(
    token: string,
    tenantId: string,
    requestKey: string,
    input: {
      subscriptionId: string;
      endDate: string | null;
      reason: string;
      expectedVersion: number;
    },
  ) {
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw fail();
    const action = "operator.subscription.end_change";
    const requestHash = createHash("sha256")
      .update(
        JSON.stringify([
          tenantId,
          action,
          input.subscriptionId,
          input.endDate,
          input.reason,
          input.expectedVersion,
        ]),
      )
      .digest("hex");
    return this.withTenantSystemSession(
      token,
      tenantId,
      action,
      requestKey,
      requestHash,
      async (tx) => {
        await changeEndDate(tx, input);
        return { ok: true };
      },
    );
  }

  async cancelTenantSubscriptionReservation(
    token: string,
    tenantId: string,
    requestKey: string,
    input: { subscriptionId: string; reason: string; expectedVersion: number },
  ) {
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw fail();
    const action = "operator.subscription.cancel";
    const requestHash = createHash("sha256")
      .update(
        JSON.stringify([
          tenantId,
          action,
          input.subscriptionId,
          input.reason,
          input.expectedVersion,
        ]),
      )
      .digest("hex");
    return this.withTenantSystemSession(
      token,
      tenantId,
      action,
      requestKey,
      requestHash,
      async (tx) => {
        await cancelReservation(tx, input);
        return { ok: true };
      },
    );
  }

  async resetTenantFirstAdminPassword(
    token: string,
    tenantId: string,
    requestKey: string,
    reason: string,
  ): Promise<
    | { status: "issued"; email: string; token: string; purpose: "invite" | "reset" }
    | { status: "already_processed" }
  > {
    const cleanReason = typeof reason === "string" ? reason.trim() : "";
    if (!cleanReason || tooLong(cleanReason, LIMITS.text))
      throw new OperatorActionError("사유를 확인하세요. 개인정보는 입력하지 마세요.");
    const action = "operator.tenant.first_admin_password_reset";
    const requestHash = createHash("sha256")
      .update(JSON.stringify([tenantId, action, cleanReason]))
      .digest("hex");
    return this.withTenantSystemSession(
      token,
      tenantId,
      action,
      requestKey,
      requestHash,
      async (tx, _actorId, _workId, now) => {
        const { rows } = await tx.execute(sql`
          select detail->>'adminUserId' as user_id
          from audit_logs
          where tenant_id = app_tenant_id()
            and action = 'tenant.open'
            and target_type = 'tenant'
            and target_id = app_tenant_id()
          order by at
          limit 2
        `);
        if (rows.length !== 1)
          throw new OperatorActionError("처리 대상 계정을 확인할 수 없습니다.");
        const userId = (rows[0] as { user_id: string | null }).user_id;
        if (!userId) throw new OperatorActionError("처리 대상 계정을 확인할 수 없습니다.");
        const eligible = await tx
          .select({
            id: users.id,
            email: users.email,
            mustChangePassword: users.mustChangePassword,
          })
          .from(users)
          .innerJoin(userRoles, eq(userRoles.userId, users.id))
          .where(
            and(
              eq(users.id, userId),
              eq(users.tenantId, tenantId),
              eq(userRoles.role, "sysadmin"),
              isNull(users.employeeId),
              isNull(users.disabledAt),
            ),
          )
          .for("update");
        if (eligible.length !== 1)
          throw new OperatorActionError("고객사 관리자 계정 절차로 확인해 주세요.");
        const purpose = eligible[0].mustChangePassword ? "invite" : "reset";
        const issued = await issueEmailToken(tx, userId, purpose, this.now());
        await recordAudit(tx, {
          action: purpose === "invite" ? "account.invite.send" : "password.reset.request",
          targetType: "user",
          targetId: userId,
          detail: { operator: true, reason: cleanReason },
        });
        return {
          status: "issued" as const,
          email: eligible[0].email,
          token: issued.token,
          purpose,
        };
      },
      () => ({ status: "already_processed" }),
    );
  }

  async renameTenant(
    token: string,
    tenantId: string,
    requestKey: string,
    input: {
      name: string;
      reason: string;
      expectedVersion: number;
      confirmDuplicateName: boolean;
    },
  ) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (!name || name.length > 100 || tooLong(name, 100) || /\p{Cc}/u.test(name))
      throw new OperatorActionError(
        "고객사 표시 이름은 제어 문자를 제외하고 1~100자로 입력하세요.",
      );
    if (!reason || tooLong(reason, LIMITS.text))
      throw new OperatorActionError("사유를 확인하세요. 개인정보는 입력하지 마세요.");
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1)
      throw new OperatorActionError("고객사 정보가 바뀌었습니다. 새로고침 후 다시 확인하세요.");
    if (typeof input.confirmDuplicateName !== "boolean") throw fail();
    const action = "operator.tenant.name_change";
    const requestHash = createHash("sha256")
      .update(
        JSON.stringify([
          tenantId,
          action,
          name,
          reason,
          input.expectedVersion,
          input.confirmDuplicateName,
        ]),
      )
      .digest("hex");
    let duplicateCount = 0;
    return this.withTenantSystemSession(
      token,
      tenantId,
      action,
      requestKey,
      requestHash,
      async (tx) => {
        await lockTimeline(tx);
        const [tenant] = await tx
          .select({ name: tenants.name, nameVersion: tenants.nameVersion })
          .from(tenants)
          .where(eq(tenants.id, tenantId))
          .for("update");
        if (!tenant) throw new OperatorActionError("고객사를 확인할 수 없습니다.");
        if (tenant.nameVersion !== input.expectedVersion)
          throw new OperatorActionError(
            "고객사 이름이 다른 요청에서 바뀌었습니다. 새로고침 후 다시 확인하세요.",
          );
        const [updated] = await tx
          .update(tenants)
          .set({ name, nameVersion: tenant.nameVersion + 1 })
          .where(and(eq(tenants.id, tenantId), eq(tenants.nameVersion, input.expectedVersion)))
          .returning({ nameVersion: tenants.nameVersion });
        if (!updated)
          throw new OperatorActionError(
            "고객사 이름이 다른 요청에서 바뀌었습니다. 새로고침 후 다시 확인하세요.",
          );
        await recordAudit(tx, {
          action: "tenant.name_change",
          targetType: "tenant",
          targetId: tenantId,
          detail: {
            before: tenant.name,
            after: name,
            reason,
            duplicateNameCount: duplicateCount,
          },
        });
        return { name, version: updated.nameVersion, duplicateNameCount: duplicateCount };
      },
      undefined,
      async (tx) => {
        const { rows } = await tx.execute(sql`
          select operator_duplicate_tenant_name(${name}, ${tenantId}::uuid) as count
        `);
        duplicateCount = Number((rows[0] as { count: number | string }).count);
        if (duplicateCount > 0 && !input.confirmDuplicateName)
          throw new OperatorActionError(
            `이 이름을 쓰는 고객사가 이미 ${duplicateCount}곳 있습니다. 동명이인임을 확인한 뒤 다시 제출하세요.`,
          );
      },
    );
  }

  async listTenantCredits(token: string, tenantId: string, month?: string, page = 1) {
    if (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw fail();
    if (!Number.isSafeInteger(page) || page < 1 || page > 2001) throw fail();
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)
    )
      throw fail();
    return this.withSession(token, async (tx) => {
      const { rows: monthRows } = await tx.execute(sql`
        select billing_month::text, module, used, corrected, total
        from operator_tenant_credit_months(${tenantId}::uuid)
      `);
      const months = monthRows.map((raw) => {
        const row = raw as {
          billing_month: string;
          module: ModuleCode;
          used: number | string;
          corrected: number | string;
          total: number | string;
        };
        return {
          month: row.billing_month.slice(0, 7),
          module: row.module,
          used: Number(row.used),
          corrected: Number(row.corrected),
          total: Number(row.total),
        };
      });
      const selectedMonth = month ?? months[0]?.month ?? new Date().toISOString().slice(0, 7);
      const { rows } = await tx.execute(sql`
        select entry_id, kind, module, feature, credits, remaining_credits, billing_month::text,
          occurred_at::text, corrects_id, total_count
        from operator_tenant_credit_entries(
          ${tenantId}::uuid, ${`${selectedMonth}-01`}::date, ${(page - 1) * 50}, 50
        )
      `);
      const items = rows.flatMap((raw) => {
        const row = raw as {
          entry_id: string | null;
          kind: "use" | "correction";
          module: ModuleCode;
          feature: string;
          credits: number;
          remaining_credits: number | null;
          billing_month: string;
          occurred_at: string;
          corrects_id: string | null;
          total_count: number | string;
        };
        return row.entry_id
          ? [
              {
                id: row.entry_id,
                kind: row.kind,
                module: row.module,
                feature: row.feature,
                credits: row.credits,
                remaining: row.remaining_credits,
                month: row.billing_month.slice(0, 7),
                occurredAt: row.occurred_at,
                correctsId: row.corrects_id,
              },
            ]
          : [];
      });
      return {
        months,
        month: selectedMonth,
        items,
        page,
        pageSize: 50,
        total: rows.length ? Number((rows[0] as { total_count: number | string }).total_count) : 0,
      };
    });
  }

  async correctTenantCredit(
    token: string,
    tenantId: string,
    requestKey: string,
    input: { usageId: string; credits: number; reason: string; expectedRemaining: number },
  ) {
    if (!Number.isSafeInteger(input.credits) || input.credits < 1 || input.credits > 1_000_000)
      throw new OperatorActionError("정정 크레딧은 1~1,000,000의 정수여야 합니다.");
    const action = "operator.credit.correct";
    const reason = input.reason?.trim() ?? "";
    if (!reason || tooLong(reason, LIMITS.text))
      throw new OperatorActionError("정정 사유는 2,000자 이하로 입력하세요.");
    if (!Number.isSafeInteger(input.expectedRemaining) || input.expectedRemaining < input.credits)
      throw new OperatorActionError("표시된 잔여 크레딧을 확인한 뒤 다시 제출하세요.");
    const requestHash = createHash("sha256")
      .update(
        JSON.stringify([
          tenantId,
          action,
          input.usageId,
          input.credits,
          input.expectedRemaining,
          reason,
        ]),
      )
      .digest("hex");
    return this.withTenantSystemSession(
      token,
      tenantId,
      action,
      requestKey,
      requestHash,
      async (tx) => ({
        id: (
          await correctCreditUsage(tx, {
            usageId: input.usageId,
            credits: input.credits,
            reason,
            expectedRemaining: input.expectedRemaining,
          })
        ).id,
      }),
    );
  }

  async archiveTenant(token: string, tenantId: string, requestKey: string, reason: string) {
    const cleanReason = typeof reason === "string" ? reason.trim() : "";
    if (!cleanReason || tooLong(cleanReason, LIMITS.text))
      throw new OperatorActionError(
        "정리 사유를 2,000자 이하로 입력하세요. 개인정보는 입력하지 마세요.",
      );
    const action = "operator.tenant.archive";
    const requestHash = createHash("sha256")
      .update(JSON.stringify([tenantId, action, cleanReason]))
      .digest("hex");
    return this.withTenantSystemSession(
      token,
      tenantId,
      action,
      requestKey,
      requestHash,
      async (tx, actorId, workId, now) => {
        await lockTimeline(tx);
        const [tenant] = await tx
          .select({ id: tenants.id, name: tenants.name, archivedAt: tenants.archivedAt })
          .from(tenants)
          .where(eq(tenants.id, tenantId))
          .for("update");
        if (!tenant) throw new OperatorActionError("고객사를 확인할 수 없습니다.");
        if (tenant.archivedAt) return { status: "already_archived" as const };

        const bootstrap = await tx.execute(sql`
          select
            (select count(*) from module_subscriptions where tenant_id = ${tenantId}::uuid) as subscriptions,
            (select count(*) from sessions where tenant_id = ${tenantId}::uuid) as sessions,
            (select count(*) from users where tenant_id = ${tenantId}::uuid) as users,
            (select count(*) from user_roles where tenant_id = ${tenantId}::uuid) as roles,
            (select count(*) from organizations where tenant_id = ${tenantId}::uuid and is_root) as roots,
            (select count(*) from organizations where tenant_id = ${tenantId}::uuid) as organizations,
            (select count(*) from org_facts where tenant_id = ${tenantId}::uuid) as org_facts,
            (select count(*) from changes where tenant_id = ${tenantId}::uuid) as changes,
            (select count(*) from audit_logs where tenant_id = ${tenantId}::uuid) as audits,
            (select count(*) from credit_usages where tenant_id = ${tenantId}::uuid) as credits
        `);
        const counts = bootstrap.rows[0] as Record<string, number | string>;
        const expected = {
          subscriptions: 0,
          sessions: 0,
          users: 1,
          roles: 1,
          roots: 1,
          organizations: 1,
          org_facts: 3,
          changes: 1,
          // Opening tenant, account creation, invitation issue, root organization, and bootstrap events.
          audits: 5,
          credits: 0,
        };
        if (Object.entries(expected).some(([key, value]) => Number(counts[key]) !== value))
          throw new OperatorActionError(
            "개통 직후의 초기 흔적만 확인되어야 정리 보관할 수 있습니다.",
          );

        const [opening] = await tx
          .execute(sql`
          select detail->>'adminUserId' as admin_user_id
          from audit_logs where tenant_id = ${tenantId}::uuid and action = 'tenant.open'
          order by at limit 2
        `)
          .then((result) => result.rows as { admin_user_id: string | null }[]);
        if (!opening?.admin_user_id)
          throw new OperatorActionError("최초 관리자 연결을 확인할 수 없어 보관을 거부했습니다.");
        const admin = await tx
          .select({ id: users.id, employeeId: users.employeeId, disabledAt: users.disabledAt })
          .from(users)
          .where(and(eq(users.id, opening.admin_user_id), eq(users.tenantId, tenantId)))
          .for("update");
        if (admin.length !== 1 || admin[0].employeeId || admin[0].disabledAt)
          throw new OperatorActionError(
            "최초 관리자 상태가 초기 개통 조건과 달라 보관할 수 없습니다.",
          );
        const { rows: roles } = await tx.execute(sql`
          select role from user_roles where tenant_id = ${tenantId}::uuid and user_id = ${opening.admin_user_id}::uuid
        `);
        if (roles.length !== 1 || (roles[0] as { role: string }).role !== "sysadmin")
          throw new OperatorActionError(
            "최초 관리자 역할이 초기 개통 조건과 달라 보관할 수 없습니다.",
          );
        const { rows: bootstrapDetails } = await tx.execute(sql`
          select
            (select count(*) from changes where tenant_id = ${tenantId}::uuid
              and kind = 'system' and status = 'confirmed' and title = '회사 생성') as opening_changes,
            (select count(*) from org_facts where tenant_id = ${tenantId}::uuid and active
              and ((dimension = 'existence' and text_value = 'open')
                or (dimension = 'name' and text_value = ${tenant.name})
                or (dimension = 'kind' and text_value = 'regular'))) as opening_facts,
            (select failed_attempts from users where id = ${opening.admin_user_id}::uuid) as failed_attempts,
            (select must_change_password from users where id = ${opening.admin_user_id}::uuid) as must_change_password
        `);
        const initial = bootstrapDetails[0] as {
          opening_changes: number | string;
          opening_facts: number | string;
          failed_attempts: number;
          must_change_password: boolean;
        };
        if (
          Number(initial.opening_changes) !== 1 ||
          Number(initial.opening_facts) !== 3 ||
          initial.failed_attempts !== 0 ||
          !initial.must_change_password
        )
          throw new OperatorActionError("초기 개통 상태가 변경되어 정리 보관을 거부했습니다.");

        const { rows: otherRows } = await tx.execute(
          sql`select operator_tenant_has_nonbootstrap_rows(${tenantId}::uuid) as has_rows`,
        );
        if ((otherRows[0] as { has_rows: boolean }).has_rows)
          throw new OperatorActionError(
            "초기 개통 흔적 외 고객사 데이터가 있어 정리 보관할 수 없습니다.",
          );
        const { rows: auditRows } = await tx.execute(sql`
          select action, target_type, target_id,
            case when action = 'tenant.open' then detail->>'adminUserId' end as admin_user_id
          from audit_logs where tenant_id = ${tenantId}::uuid
        `);
        const allowedAudit = new Set([
          "tenant.open",
          "account.create",
          "account.invite.send",
          "role.assign",
          "change.create",
        ]);
        if (
          auditRows.length !== 5 ||
          auditRows.some((raw) => !allowedAudit.has((raw as { action: string }).action))
        )
          throw new OperatorActionError("허용된 개통 감사 외 이력이 있어 정리 보관할 수 없습니다.");
        const expectedAuditTargets = new Map([
          ["tenant.open", { type: "tenant", id: tenantId }],
          ["account.create", { type: "user", id: opening.admin_user_id }],
          ["account.invite.send", { type: "user", id: opening.admin_user_id }],
          ["role.assign", { type: "user", id: opening.admin_user_id }],
        ]);
        const { rows: openingChanges } = await tx.execute(sql`
          select id from changes where tenant_id = ${tenantId}::uuid
            and kind = 'system' and status = 'confirmed' and title = '회사 생성'
        `);
        if (openingChanges.length !== 1)
          throw new OperatorActionError(
            "초기 개통 변경 기록을 확인할 수 없어 정리 보관을 거부했습니다.",
          );
        const targetMismatch = auditRows.some((raw) => {
          const entry = raw as { action: string; target_type: string; target_id: string };
          const expectedTarget = expectedAuditTargets.get(entry.action);
          return expectedTarget
            ? entry.target_type !== expectedTarget.type || entry.target_id !== expectedTarget.id
            : entry.action === "change.create" &&
                (entry.target_type !== "change" ||
                  entry.target_id !== (openingChanges[0] as { id: string }).id);
        });
        if (targetMismatch)
          throw new OperatorActionError(
            "초기 개통 감사의 대상 연결이 맞지 않아 정리 보관을 거부했습니다.",
          );

        await recordAudit(tx, {
          action: "tenant.archive",
          targetType: "tenant",
          targetId: tenantId,
          detail: {
            operator: true,
            operatorId: actorId,
            operatorWorkId: workId,
            reason: cleanReason,
          },
        });
        await tx.update(users).set({ disabledAt: now }).where(eq(users.id, opening.admin_user_id));
        await tx.update(tenants).set({ archivedAt: now }).where(eq(tenants.id, tenantId));
        return { status: "archived" as const, workId };
      },
      undefined,
      async (tx) => {
        const prior = await tx
          .select({ id: operatorAudit.id })
          .from(operatorAudit)
          .where(eq(operatorAudit.targetId, tenantId))
          .limit(1);
        if (prior.length)
          throw new OperatorActionError("기존 운영사 변경 이력이 있어 정리 보관할 수 없습니다.");
      },
    );
  }

  async listAnnouncements(token: string, page = 1) {
    if (!Number.isSafeInteger(page) || page < 1 || page > 2001) throw fail();
    return this.withSession(token, async (tx) => {
      const rows = await tx
        .select({
          id: operatorAnnouncements.id,
          kind: operatorAnnouncements.kind,
          status: operatorAnnouncements.status,
          title: operatorAnnouncements.title,
          body: operatorAnnouncements.body,
          maintenanceStart: operatorAnnouncements.maintenanceStart,
          maintenanceEnd: operatorAnnouncements.maintenanceEnd,
          version: operatorAnnouncements.version,
          createdAt: operatorAnnouncements.createdAt,
          publishedAt: operatorAnnouncements.publishedAt,
          withdrawnAt: operatorAnnouncements.withdrawnAt,
        })
        .from(operatorAnnouncements)
        .orderBy(sql`${operatorAnnouncements.createdAt} desc`, sql`${operatorAnnouncements.id}`)
        .limit(50)
        .offset((page - 1) * 50);
      const [{ count }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(operatorAnnouncements);
      return { items: rows, total: count, page, pageSize: 50 };
    });
  }

  async listOperatorAudit(token: string, page = 1) {
    if (!Number.isSafeInteger(page) || page < 1 || page > 2001) throw fail();
    return this.withSession(token, async (tx, actorId, now) => {
      await this.audit(tx, "operator.audit.view", now, actorId);
      const items = await tx
        .select({
          id: operatorAudit.id,
          actorId: operatorAudit.actorId,
          action: operatorAudit.action,
          targetId: operatorAudit.targetId,
          createdAt: operatorAudit.createdAt,
        })
        .from(operatorAudit)
        .orderBy(sql`${operatorAudit.createdAt} desc`, sql`${operatorAudit.id} desc`)
        .limit(50)
        .offset((page - 1) * 50);
      const [{ count }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(operatorAudit);
      return { items, total: count, page, pageSize: 50 };
    });
  }

  async createAnnouncementDraft(
    token: string,
    requestKey: string,
    input: {
      kind: "maintenance" | "incident";
      title: string;
      body: string;
      maintenanceStart?: string | null;
      maintenanceEnd?: string | null;
    },
  ) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestKey)
    )
      throw fail();
    const title = input.title?.trim() ?? "";
    const body = input.body?.trim() ?? "";
    if (!title || Array.from(title).length > 100 || hasForbiddenAnnouncementControl(title))
      throw new OperatorActionError("제목은 1~100자 일반 텍스트로 입력하세요.");
    if (!body || Array.from(body).length > 5000 || hasForbiddenAnnouncementControl(body))
      throw new OperatorActionError("본문은 1~5,000자 일반 텍스트로 입력하세요.");
    if (input.kind !== "maintenance" && input.kind !== "incident") throw fail();
    const start = input.maintenanceStart || null;
    const end = input.maintenanceEnd || null;
    const offsetDate = (value: string) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(value);
    if ((start === null) !== (end === null) || (input.kind === "incident" && (start || end)))
      throw new OperatorActionError("장애 공지에는 점검 시간을 지정할 수 없습니다.");
    if (
      start &&
      end &&
      (!offsetDate(start) ||
        !offsetDate(end) ||
        !Number.isFinite(Date.parse(start)) ||
        Date.parse(end) <= Date.parse(start))
    )
      throw new OperatorActionError("점검 시작·종료 시각과 시간대(+09:00 등)를 확인하세요.");
    const action = "operator.announcement.create";
    const hash = createHash("sha256")
      .update(JSON.stringify([action, input.kind, title, body, start, end]))
      .digest("hex");
    return this.withSession(token, async (tx, actorId, now) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${actorId}:${requestKey}`}, 0))`,
      );
      const [prior] = await tx
        .select()
        .from(operatorAnnouncementRequests)
        .where(
          and(
            eq(operatorAnnouncementRequests.actorId, actorId),
            eq(operatorAnnouncementRequests.requestKey, requestKey),
          ),
        );
      if (prior) {
        if (prior.requestHash !== hash)
          throw new OperatorActionError("이 요청 키는 다른 공지에 이미 사용되었습니다.");
        const [existing] = await tx
          .select()
          .from(operatorAnnouncements)
          .where(eq(operatorAnnouncements.id, prior.announcementId));
        return publicAnnouncement(existing);
      }
      const id = randomUUID();
      const [created] = await tx
        .insert(operatorAnnouncements)
        .values({
          id,
          kind: input.kind,
          status: "draft",
          title,
          body,
          maintenanceStart: start ? new Date(start) : null,
          maintenanceEnd: end ? new Date(end) : null,
          version: 1,
          createdBy: actorId,
          createdAt: now,
        })
        .returning();
      await tx
        .insert(operatorAnnouncementRequests)
        .values({ actorId, requestKey, requestHash: hash, announcementId: id, createdAt: now });
      await tx.insert(operatorAudit).values({ actorId, action, targetId: id, createdAt: now });
      return publicAnnouncement(created);
    });
  }

  private async transitionAnnouncement(
    token: string,
    requestKey: string,
    input: { announcementId: string; expectedVersion: number; action: "publish" | "withdraw" },
  ) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestKey)
    )
      throw fail();
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        input.announcementId,
      )
    )
      throw fail();
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw fail();
    const action = `operator.announcement.${input.action}`;
    const hash = createHash("sha256")
      .update(JSON.stringify([action, input.announcementId, input.expectedVersion]))
      .digest("hex");
    return this.withSession(
      token,
      async (tx, actorId, now) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`${actorId}:${requestKey}`}, 0))`,
        );
        const [prior] = await tx
          .select()
          .from(operatorAnnouncementRequests)
          .where(
            and(
              eq(operatorAnnouncementRequests.actorId, actorId),
              eq(operatorAnnouncementRequests.requestKey, requestKey),
            ),
          );
        if (prior) {
          if (prior.requestHash !== hash || prior.announcementId !== input.announcementId)
            throw new OperatorActionError("이 요청 키는 다른 공지 작업에 이미 사용되었습니다.");
          const [existing] = await tx
            .select()
            .from(operatorAnnouncements)
            .where(eq(operatorAnnouncements.id, prior.announcementId));
          return publicAnnouncement(existing);
        }
        const [current] = await tx
          .select()
          .from(operatorAnnouncements)
          .where(eq(operatorAnnouncements.id, input.announcementId))
          .for("update");
        if (!current || current.version !== input.expectedVersion)
          throw new OperatorActionError("공지 버전이 바뀌었습니다. 새로고침 후 다시 확인하세요.");
        if (input.action === "publish" && current.status !== "draft")
          throw new OperatorActionError("초안 상태의 공지만 게시할 수 있습니다.");
        if (input.action === "withdraw" && current.status !== "published")
          throw new OperatorActionError("게시 중인 공지만 철회할 수 있습니다.");
        const [updated] = await tx
          .update(operatorAnnouncements)
          .set(
            input.action === "publish"
              ? { status: "published", publishedAt: now, version: current.version + 1 }
              : { status: "withdrawn", withdrawnAt: now, version: current.version + 1 },
          )
          .where(
            and(
              eq(operatorAnnouncements.id, current.id),
              eq(operatorAnnouncements.version, input.expectedVersion),
            ),
          )
          .returning();
        await tx.insert(operatorAnnouncementRequests).values({
          actorId,
          requestKey,
          requestHash: hash,
          announcementId: current.id,
          createdAt: now,
        });
        await tx
          .insert(operatorAudit)
          .values({ actorId, action, targetId: current.id, createdAt: now });
        return publicAnnouncement(updated);
      },
      true,
    );
  }

  async publishAnnouncement(
    token: string,
    requestKey: string,
    input: { announcementId: string; expectedVersion: number },
  ) {
    return this.transitionAnnouncement(token, requestKey, { ...input, action: "publish" });
  }

  async withdrawAnnouncement(
    token: string,
    requestKey: string,
    input: { announcementId: string; expectedVersion: number },
  ) {
    return this.transitionAnnouncement(token, requestKey, { ...input, action: "withdraw" });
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
