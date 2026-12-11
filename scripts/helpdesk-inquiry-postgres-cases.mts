import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { helpdeskKeys, helpdeskModelConfig } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import { lockTimeline } from "@/db/timeline-lock";
import { getSession, login, recordAudit, removeRole, withContext } from "@/modules/auth";
import { auditLogs, sessions } from "@/modules/auth/schema";
import { Inquiries } from "@/modules/helpdesk";
import { encryptInquiry } from "@/modules/helpdesk/crypto";
import { helpdeskInquiries } from "@/modules/helpdesk/inquiry-schema";
import { validateHelpdeskSession } from "@/modules/helpdesk/session";
import { startSubscription } from "@/modules/subscription";
import { PASSWORD, setupAuthCompany, TODAY } from "@/test/auth-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;
export async function helpdeskInquiryPostgresCases(db: Db, race: Race) {
  const c = await setupAuthCompany(db),
    other = await setupAuthCompany(db);
  for (const company of [c, other])
    await withContext(
      db,
      company.tenantId,
      { kind: "system" },
      (tx) => startSubscription(tx, { module: "hr_ops", startDate: TODAY, basis: "합성 문의 PG" }),
      { today: TODAY },
    );
  const old = randomBytes(32).toString("base64"),
    next = randomBytes(32).toString("base64");
  const keys = (active = "old", both = false) =>
    helpdeskKeys({
      HELPDESK_ACTIVE_KEY_VERSION: active,
      HELPDESK_ENCRYPTION_KEYS: JSON.stringify(
        both ? { old, next } : { [active]: active === "old" ? old : next },
      ),
    });
  const service = new Inquiries(
    () => keys(),
    () => helpdeskModelConfig({ NODE_ENV: "test" }),
  );
  const input = { id: randomUUID(), question: "합성PG문의-원문무보관감사확인", confirmed: true };
  const dup = await race(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        await service.create(tx, input);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        return service.create(tx, input);
      }),
  );
  assert.ok(dup.every((r) => r.status === "fulfilled"));
  assert.equal(
    (await db.select().from(helpdeskInquiries).where(eq(helpdeskInquiries.id, input.id))).length,
    1,
  );
  const answered = await race(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await service.resolve(tx, { id: input.id, expectedRevision: 1, answer: "합성PG답변" });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        return service.resolve(tx, { id: input.id, expectedRevision: 1, answer: "덮어쓰기 불가" });
      }),
  );
  assert.equal(answered[0].status, "fulfilled");
  assert.equal(answered[1].status, "rejected");
  const revoked = await other.as("a1", (tx) => service.create(tx, { ...input, id: randomUUID() }));
  const removed = await race(
    (ready, gate) =>
      other.as("admin", async (tx) => {
        await removeRole(tx, other.users.hrAll, "hr");
        ready();
        await gate;
      }),
    (mark) =>
      other.as("hrAll", async (tx) => {
        await mark(tx);
        return service.resolve(tx, { id: revoked.id, expectedRevision: 1, answer: "회수된권한" });
      }),
  );
  assert.equal(removed[0].status, "fulfilled");
  assert.equal(removed[1].status, "rejected");
  for (const role of ["admin", "hrSales", "lead1"] as const)
    await assert.rejects(c.as(role, (tx) => service.read(tx, input.id)));
  await assert.rejects(other.as("a1", (tx) => service.read(tx, input.id)));
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_auth`);
      await tx.execute(sql`select sealed from helpdesk_inquiries`);
    }),
  );
  const pending = await c.as("a1", (tx) => service.create(tx, { ...input, id: randomUUID() }));
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx
        .update(helpdeskInquiries)
        .set({
          status: "resolved",
          revision: 2,
          respondedBy: c.users.hrAll,
          respondedAt: new Date(),
        })
        .where(eq(helpdeskInquiries.id, pending.id)),
    ),
  );
  const rows = await db
    .select()
    .from(helpdeskInquiries)
    .where(eq(helpdeskInquiries.tenantId, c.tenantId));
  const logs = await c.run((tx) => tx.select().from(auditLogs));
  assert.ok(!JSON.stringify({ rows, logs }).includes(input.question));
  assert.ok(!JSON.stringify({ rows, logs }).includes("합성PG답변"));
  const id = randomUUID(),
    createdAt = new Date(Date.now() - 31 * 86400_000),
    expiresAt = new Date(createdAt.getTime() + 30 * 86400_000);
  await c.run(async (tx) => {
    await recordAudit(tx, {
      action: "helpdesk.inquiry.create",
      targetType: "helpdesk_inquiry",
      targetId: id,
    });
    await tx.insert(helpdeskInquiries).values({
      id,
      tenantId: c.tenantId,
      createdBy: c.users.a1,
      createdAt,
      expiresAt,
      sealed: encryptInquiry(
        { question: "만료합성", answer: null },
        { tenant: c.tenantId, document: id, version: "1" },
        keys(),
      ),
    });
  });
  await assert.rejects(c.as("hrAll", (tx) => service.read(tx, id)));
  assert.equal((await c.run((tx) => service.expire(tx))).count, 1);
  const [expired] = await db.select().from(helpdeskInquiries).where(eq(helpdeskInquiries.id, id));
  assert.equal(expired.sealed, null);
  const rotating = new Inquiries(() => keys("next", true));
  assert.equal((await c.run((tx) => rotating.rotate(tx))).count, 2);
  const active = new Inquiries(() => keys("next"));
  assert.equal((await c.run((tx) => active.verifyKeys(tx))).count, 2);
  assert.equal((await c.as("a1", (tx) => active.read(tx, input.id))).answer, "합성PG답변");
  const signed = await login(db, { email: c.email("a1"), password: PASSWORD });
  const session = await getSession(db, signed.token);
  if (!session) throw new Error("합성 세션 누락");
  const logoutRace = await race(
    (ready, gate) =>
      c.run(async (tx) => {
        await lockTimeline(tx);
        await tx
          .update(sessions)
          .set({ endedAt: new Date() })
          .where(eq(sessions.id, session.sessionId));
        ready();
        await gate;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        await validateHelpdeskSession(tx, session);
        return active.read(tx, input.id);
      }),
  );
  assert.equal(logoutRace[0].status, "fulfilled");
  assert.equal(logoutRace[1].status, "rejected");
  if (logoutRace[1].status === "rejected") assert.equal(logoutRace[1].reason.code, "LOGIN_FAILED");
  console.log(
    "실제 PostgreSQL 문의8종 통과(중복접수·이중답변·HR회수·로그아웃 잠금대기 실제경합4, 역할/고객사격리·직접SQL/감사·30일만료·키교체4)",
  );
}
