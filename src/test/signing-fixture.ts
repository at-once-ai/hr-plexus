import { randomBytes } from "node:crypto";
import { TOTP } from "otpauth";
import type { Db, Tx } from "@/db/client";
import { AuthError, login, SecondFactor, type Session, withLiveSession } from "@/modules/auth";
import { ContractDrafts, ContractSigning } from "@/modules/econtract";
import { PASSWORD, setupAuthCompany } from "./auth-fixture";
import { EMPLOYMENT, syntheticContent } from "./econtract-fixture";
import { subscribeForTest } from "./subscription-fixture";

// 서명 시험용 회사. 시각은 now 하나로 움직이며 회사 날짜도 이 시각을 따른다.
export const START = new Date("2026-10-30T03:00:00Z");
export const totp = (secret: string, at: Date) =>
  new TOTP({ secret, algorithm: "SHA1", digits: 6, period: 30 }).generate({
    timestamp: at.getTime(),
  });
const keyset = () => ({ active: "test", keys: new Map([["test", randomBytes(32)]]) });

export async function setupSigning(db: Db) {
  const c = await setupAuthCompany(db);
  await subscribeForTest(db, c.tenantId, ["econtract"]);
  const clock = { now: START };
  const now = () => clock.now;
  const contractKeys = keyset();
  const accountKeys = keyset();
  const factor = new SecondFactor(() => accountKeys, now);
  const drafts = new ContractDrafts(() => contractKeys);
  const signing = new ContractSigning(() => contractKeys, factor);
  const advance = (seconds: number) => {
    clock.now = new Date(clock.now.getTime() + seconds * 1000);
  };
  const open = async (local: string) => {
    const { token, session } = await login(
      db,
      { email: c.email(local), password: PASSWORD },
      { now: now() },
    );
    // 라우트처럼 인증 실패는 커밋한 뒤 던진다.
    const run = async <T>(fn: (tx: Tx, session: Session) => Promise<T>) => {
      const result = await withLiveSession(db, token, fn, now);
      if (result instanceof AuthError) throw result;
      return result as Exclude<T, AuthError>;
    };
    return { token, session, run };
  };
  type Login = Awaited<ReturnType<typeof open>>;
  const enroll = async (user: Login) => {
    const { secret } = await user.run((tx, s) => factor.begin(tx, s, PASSWORD));
    const { recoveryCodes } = await user.run((tx, s) => factor.finish(tx, s, totp(secret, now())));
    // 다음 번호를 쓸 수 있게 한 구간을 넘긴다.
    advance(30);
    return { secret, recoveryCodes, code: () => totp(secret, now()) };
  };
  const parties = {
    employeeId: c.people.a1,
    employeeUserId: c.users.a1,
    companySignerId: c.users.exec,
    template: EMPLOYMENT,
    content: syntheticContent(),
  };
  // HR이 만들어 7일 기한으로 요청한 계약
  const requested = async () => {
    const at = { now: now() };
    const { id } = await c.as("hrAll", (tx) => drafts.create(tx, parties), at);
    await c.as("hrAll", (tx) => drafts.request(tx, id, 1, 7), at);
    return id;
  };
  const input = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    expectedRevision: 1,
    consent: true as unknown,
    signature: { type: "typed", name: "나영업" } as unknown,
    password: PASSWORD,
    phoneCheck: "mock" as unknown,
    code: null as unknown,
    ...over,
  });
  const client = { ip: "203.0.113.7", browser: "Chrome · Windows" };
  const as = <T>(user: Parameters<typeof c.as>[0], fn: (tx: Tx) => Promise<T>) =>
    c.as(user, fn, { now: now() });
  return {
    ...c,
    as,
    clock,
    now,
    advance,
    open,
    enroll,
    factor,
    drafts,
    signing,
    parties,
    requested,
    input,
    client,
    accountKeys,
    contractKeys,
  };
}
