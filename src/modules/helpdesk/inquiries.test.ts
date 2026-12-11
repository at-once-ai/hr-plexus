import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, expect, test } from "vitest";
import { helpdeskKeys, helpdeskModelConfig } from "@/config/env";
import * as schema from "@/db/schema";
import { disableUser, recordAudit, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { changeEndDate, listPeriods } from "@/modules/subscription";
import { setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { subscribeForTest } from "@/test/subscription-fixture";
import { decryptInquiry, decryptRegulation, encryptInquiry } from "./crypto";
import { Inquiries } from "./inquiries";
import { helpdeskInquiries } from "./inquiry-schema";

let db: Awaited<ReturnType<typeof createTestDb>>["db"];
let client: Awaited<ReturnType<typeof createTestDb>>["client"];
beforeAll(async () => {
  ({ db, client } = await createTestDb());
});
afterAll(async () => {
  await client?.close();
});
const old = randomBytes(32).toString("base64"),
  next = randomBytes(32).toString("base64");
const keys = (active = "old", both = false) =>
  helpdeskKeys({
    HELPDESK_ACTIVE_KEY_VERSION: active,
    HELPDESK_ENCRYPTION_KEYS: JSON.stringify(
      both ? { old, next } : { [active]: active === "old" ? old : next },
    ),
  });
async function fixture() {
  const c = await setupAuthCompany(db);
  await subscribeForTest(db, c.tenantId, ["hr_ops"]);
  const service = new Inquiries(
    () => keys(),
    () => helpdeskModelConfig({ NODE_ENV: "test" }),
  );
  const input = {
    id: randomUUID(),
    question: "합성 문의 원문: 규정에서 식대 지급 방법을 찾지 못했습니다.",
    confirmed: true,
  };
  const create = () => c.as("a1", (tx) => service.create(tx, input));
  return { c, service, input, create };
}

test("확인 전 저장0, 동일ID 같은본문은1건·다른본문은 거부한다", async () => {
  const f = await fixture();
  await expect(
    f.c.as("a1", (tx) => f.service.create(tx, { ...f.input, confirmed: false })),
  ).rejects.toMatchObject({ code: "INPUT" });
  expect(
    await db.select().from(helpdeskInquiries).where(eq(helpdeskInquiries.tenantId, f.c.tenantId)),
  ).toHaveLength(0);
  const first = await f.create();
  expect(await f.create()).toEqual(first);
  await expect(
    f.c.as("a1", (tx) => f.service.create(tx, { ...f.input, question: "다른 합성 문의" })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(
    await db.select().from(helpdeskInquiries).where(eq(helpdeskInquiries.tenantId, f.c.tenantId)),
  ).toHaveLength(1);
});
test("작성자/전사HR만 원문을 읽고 sysadmin/리더/지정HR/타사는 거부된다", async () => {
  const f = await fixture();
  await f.create();
  for (const user of ["a1", "hrAll"] as const)
    expect(await f.c.as(user, (tx) => f.service.read(tx, f.input.id))).toMatchObject({
      question: f.input.question,
    });
  for (const user of ["admin", "hrSales", "lead1", "m2"] as const) {
    await expect(f.c.as(user, (tx) => f.service.read(tx, f.input.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await f.c.as(user, (tx) => f.service.list(tx))).items).toHaveLength(0);
    await expect(f.c.as(user, (tx) => f.service.list(tx, 1, true))).rejects.toThrow();
  }
  const other = await fixture();
  await expect(
    other.c.as("hrAll", (tx) => other.service.read(tx, f.input.id)),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await f.c.as("hrAll", (tx) => f.service.list(tx, 1, true))).items).toHaveLength(1);
});
test("전사HR 답변은 한 번·예상버전 검사, 본인도 HR권한 없으면 답변하지 못한다", async () => {
  const f = await fixture();
  await f.create();
  const answer = "합성 HR답변: 식대 규정을 확인 중입니다.";
  for (const user of ["a1", "admin", "hrSales"] as const)
    await expect(
      f.c.as(user, (tx) => f.service.resolve(tx, { id: f.input.id, expectedRevision: 1, answer })),
    ).rejects.toThrow();
  await expect(
    f.c.as("hrAll", (tx) => f.service.resolve(tx, { id: f.input.id, expectedRevision: 2, answer })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await f.c.as("hrAll", (tx) =>
    f.service.resolve(tx, { id: f.input.id, expectedRevision: 1, answer }),
  );
  expect(await f.c.as("a1", (tx) => f.service.read(tx, f.input.id))).toMatchObject({
    status: "resolved",
    revision: 2,
    question: f.input.question,
    answer,
  });
  await expect(
    f.c.as("hrAll", (tx) => f.service.resolve(tx, { id: f.input.id, expectedRevision: 1, answer })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const raw = await db.select().from(helpdeskInquiries).where(eq(helpdeskInquiries.id, f.input.id));
  const logs = await f.c.run((tx) => tx.select().from(auditLogs));
  for (const plain of [f.input.question, answer])
    expect(JSON.stringify({ raw, logs })).not.toContain(plain);
});
test("입력/페이지 상한과 disabled 변경 차단, 원문은 일반텍스트로만 다룬다", async () => {
  const f = await fixture();
  for (const question of ["", "가".repeat(2001), "\u0000합성"])
    await expect(
      f.c.as("a1", (tx) => f.service.create(tx, { ...f.input, question })),
    ).rejects.toMatchObject({ code: "INPUT" });
  await expect(f.c.as("a1", (tx) => f.service.list(tx, 0))).rejects.toMatchObject({
    code: "INPUT",
  });
  const disabled = new Inquiries(
    () => keys(),
    () => helpdeskModelConfig({ NODE_ENV: "production" }),
  );
  await expect(f.c.as("a1", (tx) => disabled.create(tx, f.input))).rejects.toMatchObject({
    code: "STATE",
  });
  await f.c.as("a1", (tx) =>
    f.service.create(tx, { ...f.input, question: "<script>일반 텍스트 합성</script>" }),
  );
  expect((await f.c.as("a1", (tx) => f.service.read(tx, f.input.id))).question).toContain(
    "<script>",
  );
  await expect(
    f.c.as("hrAll", (tx) =>
      disabled.resolve(tx, { id: f.input.id, expectedRevision: 1, answer: "합성 답변" }),
    ),
  ).rejects.toMatchObject({ code: "STATE" });
});
test("계정 중지/구독 종료 후에는 원문 조회·처리가 거부된다", async () => {
  const f = await fixture();
  await f.create();
  await f.c.as("admin", (tx) => disableUser(tx, f.c.users.a1));
  await expect(f.c.as("a1", (tx) => f.service.read(tx, f.input.id))).rejects.toThrow();
  await withContext(
    db,
    f.c.tenantId,
    { kind: "system" },
    async (tx) => {
      const period = (await listPeriods(tx)).find((p) => p.module === "hr_ops");
      if (!period) throw new Error("시험 구독 누락");
      await changeEndDate(tx, {
        subscriptionId: period.id,
        endDate: "2026-10-30",
        reason: "합성 종료",
      });
    },
    { today: "2026-10-30" },
  );
  await expect(
    f.c.as("hrAll", (tx) => f.service.read(tx, f.input.id), { today: "2026-10-31" }),
  ).rejects.toThrow(/구독/);
});
test("직접 SQL의 감사 없는 생성/답변·원문 덮어쓰기·삭제/비움·교차 참조를 차단한다", async () => {
  const f = await fixture();
  await f.create();
  await expect(
    f.c.as("hrAll", (tx) =>
      tx
        .update(helpdeskInquiries)
        .set({
          status: "resolved",
          revision: 2,
          respondedBy: f.c.users.hrAll,
          respondedAt: new Date(),
        })
        .where(eq(helpdeskInquiries.id, f.input.id)),
    ),
  ).rejects.toMatchObject({ cause: { code: "23514" } });
  const [raw] = await db
    .select()
    .from(helpdeskInquiries)
    .where(eq(helpdeskInquiries.id, f.input.id));
  await expect(
    f.c.as("hrAll", (tx) =>
      tx
        .update(helpdeskInquiries)
        .set({ sealed: raw.sealed })
        .where(eq(helpdeskInquiries.id, f.input.id)),
    ),
  ).rejects.toMatchObject({ cause: { code: "23514" } });
  for (const statement of [sql`delete from helpdesk_inquiries`, sql`truncate helpdesk_inquiries`])
    await expect(f.c.as("hrAll", (tx) => tx.execute(statement))).rejects.toMatchObject({
      cause: { code: "42501" },
    });
  const other = await fixture();
  const foreignId = randomUUID();
  await expect(
    f.c.run(async (tx) => {
      await recordAudit(tx, {
        action: "helpdesk.inquiry.create",
        targetType: "helpdesk_inquiry",
        targetId: foreignId,
      });
      return tx
        .insert(helpdeskInquiries)
        .values({ ...raw, id: foreignId, createdBy: other.c.users.a1 });
    }),
  ).rejects.toMatchObject({ cause: { code: "23503" } });
});
test("AAD는 문의/테넌트/ID/버전과 규정 목적을 구분하고 변조·키누락을 거부한다", async () => {
  const at = { tenant: randomUUID(), document: randomUUID(), version: "1" };
  const sealed = encryptInquiry({ question: "합성", answer: null }, at, keys());
  expect(decryptInquiry(sealed, at, keys())).toMatchObject({ question: "합성" });
  for (const changed of [
    { ...at, tenant: randomUUID() },
    { ...at, document: randomUUID() },
    { ...at, version: "2" },
  ])
    expect(() => decryptInquiry(sealed, changed, keys())).toThrow();
  expect(() => decryptRegulation(sealed, at, keys())).toThrow();
  expect(() => decryptInquiry({ ...sealed, ciphertext: "AAAA" }, at, keys())).toThrow();
  expect(() => decryptInquiry(sealed, at, keys("next"))).toThrow();
});
test("30일 지난 합성 원문은 읽기0·서버 만료로 암호문 제거, 사용자 정리는 거부한다", async () => {
  const f = await fixture();
  const id = randomUUID(),
    createdAt = new Date(Date.now() - 31 * 86400_000),
    expiresAt = new Date(createdAt.getTime() + 30 * 86400_000);
  await f.c.run(async (tx) => {
    await recordAudit(tx, {
      action: "helpdesk.inquiry.create",
      targetType: "helpdesk_inquiry",
      targetId: id,
    });
    await tx.insert(helpdeskInquiries).values({
      id,
      tenantId: f.c.tenantId,
      createdBy: f.c.users.a1,
      createdAt,
      expiresAt,
      sealed: encryptInquiry(
        { question: "만료 합성 문의", answer: null },
        { tenant: f.c.tenantId, document: id, version: "1" },
        keys(),
      ),
    });
  });
  for (const role of ["a1", "hrAll"] as const)
    await expect(f.c.as(role, (tx) => f.service.read(tx, id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  await expect(f.c.as("admin", (tx) => f.service.expire(tx))).rejects.toThrow();
  await expect(f.c.run((tx) => f.service.verifyKeys(tx))).rejects.toThrow(/만료 문의/);
  expect(await f.c.run((tx) => f.service.rotate(tx))).toEqual({ count: 0 });
  expect(await f.c.run((tx) => f.service.expire(tx))).toEqual({ count: 1 });
  expect(await f.c.run((tx) => f.service.expire(tx))).toEqual({ count: 0 });
  const [r] = await db.select().from(helpdeskInquiries).where(eq(helpdeskInquiries.id, id));
  expect(r).toMatchObject({ status: "expired", sealed: null, revision: 2 });
  expect(await f.c.run((tx) => f.service.verifyKeys(tx))).toEqual({ count: 0 });
});
test("키 교체·옛키 제거·합성백업 복구 후 원문/답변이 보존된다", async () => {
  const f = await fixture();
  await f.create();
  await f.c.as("hrAll", (tx) =>
    f.service.resolve(tx, { id: f.input.id, expectedRevision: 1, answer: "합성 복구 답변" }),
  );
  const rotating = new Inquiries(() => keys("next", true));
  expect(await f.c.run((tx) => rotating.rotate(tx))).toEqual({ count: 1 });
  expect(await f.c.run((tx) => rotating.rotate(tx))).toEqual({ count: 0 });
  const active = new Inquiries(() => keys("next"));
  expect(await f.c.run((tx) => active.verifyKeys(tx))).toEqual({ count: 1 });
  expect(await f.c.as("a1", (tx) => active.read(tx, f.input.id))).toMatchObject({
    question: f.input.question,
    answer: "합성 복구 답변",
  });
  const dump = await client.dumpDataDir("none");
  const restored = new PGlite({ loadDataDir: dump });
  await restored.waitReady;
  try {
    const restoredDb = drizzle(restored, { schema });
    expect(
      await withContext(
        restoredDb,
        f.c.tenantId,
        { kind: "user", userId: f.c.users.a1 },
        (tx) => active.read(tx, f.input.id),
        { today: "2026-10-30" },
      ),
    ).toMatchObject({ question: f.input.question, answer: "합성 복구 답변" });
  } finally {
    await restored.close();
  }
});
