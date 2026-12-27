import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { accountKeys, type RecordKeys } from "@/config/env";
import type { Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { acceptedCounter, newTotpSecret } from "@/lib/totp";
import { requirePermission } from "./access";
import { recordAudit } from "./audit";
import { asSystem, currentActor } from "./context";
import { AuthError } from "./errors";
import { hashToken } from "./password";
import { type SealedSecret, secondFactors, sessions, users } from "./schema";
import { confirmPassword, LOCK_MINUTES, MAX_FAILED_ATTEMPTS, type Session } from "./sessions";
import { forgetBrowsers } from "./trusted-browsers";

// 고객사 계정의 2단계 인증(PRD 5.8 T1~T7).
// 틀린 횟수는 거부하더라도 남아야 하므로 인증 실패는 던지지 않고 AuthError로 돌려준다.
// 부르는 쪽은 트랜잭션을 커밋한 뒤 그 오류를 던진다.
export type SecondFactorState = "setup" | "verify" | "ready";
type Purpose = "pending" | "totp";
type Row = typeof secondFactors.$inferSelect;

const MINUTE = 60_000;
const PENDING_MINUTES = 10;
// 번호를 넣은 뒤 이어서 회사 서명을 할 수 있는 시간
export const RECENT_MINUTES = 10;
const RECOVERY_CODES = 10;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const aad = (session: Pick<Session, "tenantId" | "userId">, purpose: Purpose) =>
  Buffer.from(
    JSON.stringify([
      "account-second-factor-v1",
      session.tenantId.toLowerCase(),
      session.userId.toLowerCase(),
      purpose,
    ]),
  );
const unavailable = () =>
  new AuthError(
    "SECOND_FACTOR_UNAVAILABLE",
    "2단계 인증 정보를 처리할 수 없습니다. 담당자에게 설정 확인을 요청하세요.",
  );
const lockedError = () =>
  new AuthError(
    "SECOND_FACTOR_LOCKED",
    `번호를 ${MAX_FAILED_ATTEMPTS}번 잘못 입력해 막혔습니다. ${LOCK_MINUTES}분 뒤 다시 시도하세요.`,
  );
const setupNeeded = () =>
  new AuthError("SECOND_FACTOR_SETUP", "2단계 인증을 먼저 등록하세요. 전자계약의 2단계 인증 메뉴");

function seal(secret: string, session: Session, purpose: Purpose, keys: RecordKeys): SealedSecret {
  const key = keys.keys.get(keys.active);
  if (key?.length !== 32) throw unavailable();
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad(session, purpose));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return {
    keyVersion: keys.active,
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}
function unseal(value: SealedSecret, session: Session, purpose: Purpose, keys: RecordKeys) {
  try {
    const key = keys.keys.get(value.keyVersion);
    const nonce = Buffer.from(value.nonce, "base64");
    const tag = Buffer.from(value.tag, "base64");
    if (key?.length !== 32 || nonce.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(aad(session, purpose));
    decipher.setAuthTag(tag);
    const secret = Buffer.concat([
      decipher.update(Buffer.from(value.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
    if (!/^[A-Z2-7]{32}$/.test(secret)) throw new Error();
    return secret;
  } catch {
    throw unavailable();
  }
}
// 32글자 중 20자를 고르므로 100비트다. 읽기 쉽게 5자씩 끊는다.
const newRecoveryCode = () =>
  Array.from(
    randomBytes(20),
    (byte, i) => (i && i % 5 === 0 ? "-" : "") + ALPHABET[byte % 32],
  ).join("");
const recoveryHash = (code: string) => hashToken(code.replace(/[\s-]/g, "").toUpperCase());

export class SecondFactor {
  constructor(
    private readonly keys: () => RecordKeys = accountKeys,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async row(tx: Tx, userId: string): Promise<Row | undefined> {
    const [row] = await asSystem(tx, () =>
      tx.select().from(secondFactors).where(eq(secondFactors.userId, userId)).for("update"),
    );
    return row;
  }
  private save(tx: Tx, userId: string, patch: Partial<Row>) {
    return asSystem(tx, () =>
      tx.update(secondFactors).set(patch).where(eq(secondFactors.userId, userId)),
    );
  }
  private audit(tx: Tx, session: Session, action: string) {
    return recordAudit(tx, { action, targetType: "user", targetId: session.userId });
  }
  private locked(row: Row | undefined) {
    return row?.lockedUntil && row.lockedUntil > this.now() ? lockedError() : null;
  }
  private async wrong(tx: Tx, session: Session, row: Row) {
    const failures = row.failures + 1;
    const lock = failures >= MAX_FAILED_ATTEMPTS;
    await this.save(tx, session.userId, {
      failures: lock ? 0 : failures,
      lockedUntil: lock ? new Date(this.now().getTime() + LOCK_MINUTES * MINUTE) : null,
    });
    await this.audit(tx, session, lock ? "second_factor.lock" : "second_factor.fail");
    if (lock) return lockedError();
    return new AuthError(
      "SECOND_FACTOR_FAILED",
      "번호가 맞지 않거나 이미 쓴 번호입니다. 앱에 새 번호가 나오면 다시 입력하세요.",
    );
  }
  private markSession(tx: Tx, session: Session) {
    return asSystem(tx, () =>
      tx
        .update(sessions)
        .set({ secondFactorAt: this.now(), secondFactorCodeAt: this.now() })
        .where(and(eq(sessions.id, session.sessionId), eq(sessions.userId, session.userId))),
    );
  }

  async state(tx: Tx, session: Session): Promise<SecondFactorState> {
    const [row] = await asSystem(tx, () =>
      tx
        .select({ secret: secondFactors.secret, at: sessions.secondFactorAt })
        .from(sessions)
        .leftJoin(secondFactors, eq(secondFactors.userId, sessions.userId))
        .where(and(eq(sessions.id, session.sessionId), eq(sessions.userId, session.userId))),
    );
    if (!row?.secret) return "setup";
    return row.at ? "ready" : "verify";
  }
  // 로그인마다 한 번(T2). 업무를 처리하는 트랜잭션 안에서 부른다.
  async require(tx: Tx, session: Session) {
    const state = await this.state(tx, session);
    if (state === "setup") throw setupNeeded();
    if (state === "verify")
      throw new AuthError(
        "SECOND_FACTOR_REQUIRED",
        "이번 로그인에서 2단계 인증을 아직 하지 않았습니다. 인증한 뒤 다시 시도하세요.",
      );
  }

  // 이 로그인에서 번호를 실제로 넣은 지 10분 안이면 끝나는 시각을, 아니면 null을 돌려준다.
  async recentUntil(tx: Tx, session: Session): Promise<Date | null> {
    const [row] = await asSystem(tx, () =>
      tx
        .select({ at: sessions.secondFactorCodeAt, lockedUntil: secondFactors.lockedUntil })
        .from(sessions)
        .innerJoin(secondFactors, eq(secondFactors.userId, sessions.userId))
        .where(
          and(
            eq(sessions.id, session.sessionId),
            eq(sessions.userId, session.userId),
            isNotNull(secondFactors.secret),
          ),
        ),
    );
    // 다른 곳에서 번호를 여러 번 틀려 막힌 동안에는 이어서 서명할 수 없다.
    if (!row?.at || (row.lockedUntil && row.lockedUntil > this.now())) return null;
    const until = new Date(row.at.getTime() + RECENT_MINUTES * MINUTE);
    return until > this.now() && row.at <= this.now() ? until : null;
  }

  // 새 번호를 확인한다.
  async verify(tx: Tx, session: Session, code: string): Promise<AuthError | null> {
    const row = await this.row(tx, session.userId);
    if (!row?.secret) return setupNeeded();
    const locked = this.locked(row);
    if (locked) return locked;
    const keys = this.keys();
    const secret = unseal(row.secret, session, "totp", keys);
    const counter = acceptedCounter(secret, code.trim(), this.now(), row.lastCounter);
    if (counter === null) return this.wrong(tx, session, row);
    await this.save(tx, session.userId, {
      lastCounter: counter,
      failures: 0,
      lockedUntil: null,
      // 키를 바꾼 뒤 처음 인증할 때 새 키로 다시 잠근다.
      ...(row.secret.keyVersion !== keys.active && { secret: seal(secret, session, "totp", keys) }),
    });
    await this.markSession(tx, session);
    await this.audit(tx, session, "second_factor.verify");
    return null;
  }

  // 등록 시작. 비밀은 이 응답에서만 보여 준다.
  async begin(tx: Tx, session: Session, password: string): Promise<AuthError | { secret: string }> {
    const refused = await confirmPassword(tx, session, password, this.now());
    if (refused) return refused;
    const row = await this.row(tx, session.userId);
    const locked = this.locked(row);
    if (locked) return locked;
    if (row?.secret)
      return new AuthError(
        "SECOND_FACTOR_EXISTS",
        "이미 등록했습니다. 휴대폰을 바꿨으면 기존 등록을 먼저 해제하세요.",
      );
    const secret = newTotpSecret();
    const pending = {
      pending: seal(secret, session, "pending", this.keys()),
      pendingAt: this.now(),
    };
    await asSystem(tx, () =>
      tx
        .insert(secondFactors)
        .values({ userId: session.userId, ...pending })
        .onConflictDoUpdate({ target: secondFactors.userId, set: pending }),
    );
    return { secret };
  }

  async finish(
    tx: Tx,
    session: Session,
    code: string,
  ): Promise<AuthError | { recoveryCodes: string[] }> {
    const row = await this.row(tx, session.userId);
    const locked = this.locked(row);
    if (locked) return locked;
    if (
      !row?.pending ||
      !row.pendingAt ||
      row.secret ||
      this.now().getTime() - row.pendingAt.getTime() > PENDING_MINUTES * MINUTE
    )
      return new AuthError(
        "SECOND_FACTOR_EXPIRED",
        `등록 시간이 ${PENDING_MINUTES}분을 넘었습니다. 처음부터 다시 등록하세요.`,
      );
    const keys = this.keys();
    const secret = unseal(row.pending, session, "pending", keys);
    const counter = acceptedCounter(secret, code.trim(), this.now(), null);
    if (counter === null) return this.wrong(tx, session, row);
    const recoveryCodes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
    await this.save(tx, session.userId, {
      secret: seal(secret, session, "totp", keys),
      pending: null,
      pendingAt: null,
      lastCounter: counter,
      recoveryHashes: recoveryCodes.map(recoveryHash),
      failures: 0,
      lockedUntil: null,
      enrolledAt: this.now(),
    });
    await this.markSession(tx, session);
    await this.audit(tx, session, "second_factor.enroll");
    return { recoveryCodes };
  }

  // 휴대폰을 바꾸거나 잃어버렸을 때 지금 번호나 복구코드로 등록을 해제한다. 다시 등록해야 업무를 이어 간다.
  async release(tx: Tx, session: Session, code: string): Promise<AuthError | null> {
    const row = await this.row(tx, session.userId);
    if (!row?.secret) return setupNeeded();
    const locked = this.locked(row);
    if (locked) return locked;
    const recovered = row.recoveryHashes.includes(recoveryHash(code));
    const accepted =
      recovered ||
      acceptedCounter(
        unseal(row.secret, session, "totp", this.keys()),
        code.trim(),
        this.now(),
        row.lastCounter,
      ) !== null;
    if (!accepted) return this.wrong(tx, session, row);
    await clear(tx, session.userId);
    await this.audit(tx, session, recovered ? "second_factor.recover" : "second_factor.release");
    return null;
  }
}

// 등록과 모든 로그인의 인증 표시를 함께 지운다.
async function clear(tx: Tx, userId: string) {
  await asSystem(tx, async () => {
    await tx.delete(secondFactors).where(eq(secondFactors.userId, userId));
    await tx
      .update(sessions)
      .set({ secondFactorAt: null, secondFactorCodeAt: null })
      .where(and(eq(sessions.userId, userId), isNotNull(sessions.secondFactorAt)));
    await forgetBrowsers(tx, userId);
  });
}

// 복구코드도 없을 때 시스템 관리자가 초기화한다(T5). 그 계정의 모든 로그인을 끝낸다.
export async function resetSecondFactor(tx: Tx, userId: string) {
  await lockTimeline(tx);
  await requirePermission(tx, "admin", {
    action: "second_factor.reset",
    targetType: "user",
    targetId: userId,
  });
  const actor = await currentActor(tx);
  // 비밀번호만 아는 사람이 관리자 계정의 인증을 스스로 풀지 못하게 한다.
  if (actor?.kind === "user" && actor.userId === userId)
    throw new AuthError(
      "SELF_PROTECTED",
      "자기 2단계 인증은 초기화할 수 없습니다. 복구코드를 쓰거나 다른 시스템 관리자에게 요청하세요.",
    );
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId));
  if (!user) throw new AuthError("USER_NOT_FOUND", "계정을 찾을 수 없습니다.");
  const [row] = await asSystem(tx, () =>
    tx
      .select({ id: secondFactors.userId })
      .from(secondFactors)
      .where(eq(secondFactors.userId, userId)),
  );
  if (!row) throw new AuthError("SECOND_FACTOR_NONE", "2단계 인증을 등록하지 않은 계정입니다.");
  await clear(tx, userId);
  await asSystem(tx, () =>
    tx
      .update(sessions)
      .set({ endedAt: sql`now()` })
      .where(and(eq(sessions.userId, userId), sql`${sessions.endedAt} is null`)),
  );
  await recordAudit(tx, { action: "second_factor.reset", targetType: "user", targetId: userId });
}
