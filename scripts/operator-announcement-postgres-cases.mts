import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { OperatorAuthentication } from "@/modules/operator";
import {
  operatorAnnouncementRequests,
  operatorAnnouncements,
  operatorAudit,
} from "@/modules/operator/auth/schema";
import { provisionOperator } from "@/modules/operator/commands";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;
type Announcement = typeof operatorAnnouncements.$inferSelect;

function immutable(row: Announcement) {
  const {
    status: _status,
    version: _version,
    publishedAt: _published,
    withdrawnAt: _withdrawn,
    ...rest
  } = row;
  return rest;
}

export async function operatorAnnouncementPostgresCases(db: Db, blockedRace: Race) {
  const keys = operatorKeys({
    OPERATOR_ACTIVE_KEY_VERSION: "pg",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ pg: randomBytes(32).toString("base64") }),
  });
  const network = operatorNetworkConfig({
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  });
  const password = "announcement-pg-test-1234";
  async function actor() {
    let now = new Date("2026-12-12T00:00:00Z");
    const options = { keys: () => keys, network, now: () => now };
    const auth = new OperatorAuthentication(db, options);
    const email = `${randomUUID()}@operator-pg.test`;
    const user = await provisionOperator(db, email, now);
    const headers = new Headers({
      "x-operator-proxy-token": network.proxyToken,
      "x-operator-client-ip": `2001:db8:${randomBytes(8).toString("hex").match(/.{4}/g)?.join(":")}::1`,
    });
    const first = await auth.login({ email, password: user.temporaryPassword }, headers);
    const setup = await auth.beginEnrollment(first.token, password, headers);
    const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
    const enrolled = await auth.finishEnrollment(setup.token, code(), headers);
    now = new Date(now.getTime() + 30_000);
    const reauth = await auth.reauthenticate(enrolled.token, password, code(), headers);
    return { auth, options, token: reauth.token, userId: user.userId };
  }
  const first = await actor();
  const second = await actor();
  assert.notEqual(first.userId, second.userId);
  const draft = () =>
    first.auth.createAnnouncementDraft(first.token, randomUUID(), {
      kind: "maintenance",
      title: "합성 동시성 점검 공지",
      body: "합성 본문은 게시와 철회 뒤에도 원본 그대로 보존합니다.",
      maintenanceStart: "2026-12-20T09:00:00+09:00",
      maintenanceEnd: "2026-12-20T10:00:00+09:00",
    });
  const row = async (id: string) => {
    const [value] = await db
      .select()
      .from(operatorAnnouncements)
      .where(eq(operatorAnnouncements.id, id));
    assert.ok(value);
    return value;
  };
  const audit = (id: string, action: string) =>
    db
      .select()
      .from(operatorAudit)
      .where(and(eq(operatorAudit.targetId, id), eq(operatorAudit.action, action)));
  const requests = (id: string) =>
    db
      .select()
      .from(operatorAnnouncementRequests)
      .where(eq(operatorAnnouncementRequests.announcementId, id));
  // 첫 서비스 트랜잭션의 실제 변경을 끝낸 뒤 커밋 직전 잠금을 유지한다.
  // 서로 다른 운영사는 계정/세션/요청키 잠금을 공유하지 않아 공지 행 경합을 확인한다.
  async function race(
    mode: "publish" | "withdraw",
    id: string,
    version: number,
    sameActor: boolean,
  ) {
    const winnerKey = randomUUID();
    const loserKey = sameActor ? winnerKey : randomUUID();
    const opponent = sameActor ? first : second;
    const invoke = (auth: OperatorAuthentication, token: string, key: string) =>
      mode === "publish"
        ? auth.publishAnnouncement(token, key, { announcementId: id, expectedVersion: version })
        : auth.withdrawAnnouncement(token, key, { announcementId: id, expectedVersion: version });
    const results = await blockedRace(
      (ready, gate) => {
        const held = {
          transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
            db.transaction(async (tx) => {
              const result = await fn(tx);
              ready();
              await gate;
              return result;
            }),
        } as Db;
        return invoke(new OperatorAuthentication(held, first.options), first.token, winnerKey);
      },
      (mark) => {
        const observed = {
          transaction: <T,>(fn: (tx: Tx) => Promise<T>) =>
            db.transaction(async (tx) => {
              await mark(tx);
              return fn(tx);
            }),
        } as Db;
        return invoke(
          new OperatorAuthentication(observed, opponent.options),
          opponent.token,
          loserKey,
        );
      },
    );
    assert.equal(results.length, 2);
    assert.equal(results[0].status, "fulfilled");
    for (const result of results) {
      if (result.status !== "fulfilled") continue;
      assert.ok(result.value && typeof result.value === "object");
      const value = result.value as Record<string, unknown>;
      assert.equal(value.id, id);
      assert.equal(value.status, mode === "publish" ? "published" : "withdrawn");
      assert.equal(value.version, version + 1);
      assert.equal(Object.hasOwn(value, "createdBy"), false);
    }
    if (sameActor) {
      assert.equal(results[1].status, "fulfilled");
      if (results[0].status === "fulfilled" && results[1].status === "fulfilled")
        assert.deepEqual(results[1].value, results[0].value);
    } else {
      assert.equal(results[1].status, "rejected");
      if (results[1].status === "rejected")
        assert.match(String(results[1].reason), /공지 버전이 바뀌었습니다/);
    }
    const recorded = await requests(id);
    assert.equal(
      recorded.filter((r) => r.actorId === first.userId && r.requestKey === winnerKey).length,
      1,
    );
    if (!sameActor)
      assert.equal(
        recorded.filter((r) => r.actorId === opponent.userId && r.requestKey === loserKey).length,
        0,
      );
    const actions = await audit(id, `operator.announcement.${mode}`);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].actorId, first.userId);
    // 같은 성공 요청 재전송은 버전/감사/멱등 행을 추가하지 않는다.
    const before = await row(id);
    const count = recorded.length;
    const replay = await invoke(first.auth, first.token, winnerKey);
    if (results[0].status === "fulfilled") assert.deepEqual(replay, results[0].value);
    assert.deepEqual(await row(id), before);
    assert.equal((await requests(id)).length, count);
    assert.equal((await audit(id, `operator.announcement.${mode}`)).length, 1);
  }

  const shared = await draft();
  const original = await row(shared.id);
  await race("publish", shared.id, 1, false);
  const published = await row(shared.id);
  assert.equal(published.status, "published");
  assert.equal(published.version, 2);
  assert.ok(published.publishedAt);
  assert.equal(published.withdrawnAt, null);
  assert.deepEqual(immutable(published), immutable(original));
  assert.equal((await requests(shared.id)).length, 2);

  await race("withdraw", shared.id, 2, false);
  const withdrawn = await row(shared.id);
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal(withdrawn.version, 3);
  assert.deepEqual(withdrawn.publishedAt, published.publishedAt);
  assert.ok(withdrawn.withdrawnAt);
  assert.deepEqual(immutable(withdrawn), immutable(original));
  assert.equal((await audit(shared.id, "operator.announcement.publish")).length, 1);
  assert.equal((await requests(shared.id)).length, 3);

  const duplicate = await draft();
  const duplicateOriginal = await row(duplicate.id);
  await race("publish", duplicate.id, 1, true);
  const duplicatePublished = await row(duplicate.id);
  assert.equal(duplicatePublished.status, "published");
  assert.equal(duplicatePublished.version, 2);
  assert.deepEqual(immutable(duplicatePublished), immutable(duplicateOriginal));
  assert.equal((await requests(duplicate.id)).length, 2);
  console.log(
    "실제 PostgreSQL 운영사 공지3종 통과(서로 다른 운영사 게시/철회 실제 잠금 경쟁·같은 요청 중복 게시, 버전/감사/멱등1회·본문/일정 불변)",
  );
}
