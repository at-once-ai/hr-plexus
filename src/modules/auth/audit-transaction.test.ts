import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { RecordKeys } from "@/config/env";
import { listAuditLogs, recordAudit } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { encryptInquiry } from "@/modules/helpdesk/crypto";
import { helpdeskInquiries } from "@/modules/helpdesk/inquiry-schema";
import { FIELD_KEYS, RecordCards } from "@/modules/hris";
import { cardBlocks, cardVersions } from "@/modules/hris/schema";
import { setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { subscribeForTest } from "@/test/subscription-fixture";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.client.close();
});

test("새 이관은 기존 세 표의 행을 NULL로 유지하고 새 쓰기의 위조값을 덮어쓴다", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role app_user;
      create table audit_logs(id text primary key);
      create table hr_card_blocks(id text primary key);
      create table hr_card_versions(id text primary key);
      insert into audit_logs values('legacy');
      insert into hr_card_blocks values('legacy');
      insert into hr_card_versions values('legacy');
    `);
    await db.exec(readFileSync("src/db/migrations/0034_audit_write_transaction.sql", "utf8"));
    for (const table of ["audit_logs", "hr_card_blocks", "hr_card_versions"]) {
      // 테이블 이름은 위 고정 목록만 사용하며 제품 SQL 경로가 아니다.
      const legacy = await db.query<{ write_transaction_id: string | null }>(
        `select write_transaction_id from ${table} where id='legacy'`,
      );
      expect(legacy.rows[0].write_transaction_id).toBeNull();
      await db.query(`insert into ${table}(id,write_transaction_id) values($1,$2)`, [
        "fresh",
        "forged",
      ]);
      const fresh = await db.query<{ write_transaction_id: string }>(
        `select write_transaction_id from ${table} where id='fresh'`,
      );
      expect(fresh.rows[0].write_transaction_id).toMatch(/^\d+$/);
    }
  } finally {
    await db.close();
  }
});

test("실제 감사 행의 ID는 savepoint에서도 최상위 값이고 롤백 감사는 남지 않는다", async () => {
  const c = await setupAuthCompany(t.db);
  await c.as("admin", async (tx) => {
    const own = await tx.execute(sql`select txid_current()::text as xid`);
    const [first] = await tx
      .insert(auditLogs)
      .values({ action: "synthetic.audit.forged", writeTransactionId: "0" })
      .returning();
    expect(first.writeTransactionId).toBe(own.rows[0].xid);
    await tx.transaction(async (sp) => {
      const [nested] = await sp
        .insert(auditLogs)
        .values({ action: "synthetic.audit.nested", writeTransactionId: "forged" })
        .returning();
      expect(nested.writeTransactionId).toBe(first.writeTransactionId);
    });
    await expect(
      tx.transaction(async (sp) => {
        await recordAudit(sp, { action: "synthetic.audit.rollback" });
        throw new Error("합성 롤백");
      }),
    ).rejects.toThrow("합성 롤백");
    expect(
      await tx.select().from(auditLogs).where(eq(auditLogs.action, "synthetic.audit.rollback")),
    ).toHaveLength(0);
  });
});

test("과거 감사와 기존 NULL 감사는 같은 대상·배우여도 새 문의를 승인하지 못한다", async () => {
  const c = await setupAuthCompany(t.db);
  await subscribeForTest(t.db, c.tenantId, ["hr_ops"]);
  const keys: RecordKeys = { active: "test", keys: new Map([["test", randomBytes(32)]]) };
  for (const legacy of [false, true]) {
    const id = randomUUID();
    await c.as("a1", (tx) => recordAudit(tx, { action: "helpdesk.inquiry.create", targetId: id }));
    if (legacy)
      await t.db
        .update(auditLogs)
        .set({ writeTransactionId: null })
        .where(eq(auditLogs.targetId, id));
    const createdAt = new Date();
    await expect(
      c.as("a1", (tx) =>
        tx.insert(helpdeskInquiries).values({
          id,
          createdBy: c.users.a1,
          createdAt,
          expiresAt: new Date(createdAt.getTime() + 30 * 86400_000),
          sealed: encryptInquiry(
            { question: "합성 과거 감사", answer: null },
            { tenant: c.tenantId, document: id, version: "1" },
            keys,
          ),
        }),
      ),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  }
});

test("카드 버전과 포인터도 DB가 쓰기ID를 결합하며 앱의 직접 ID 수정은 금지한다", async () => {
  const c = await setupAuthCompany(t.db);
  await subscribeForTest(t.db, c.tenantId, ["hris"]);
  const keys: RecordKeys = { active: "test", keys: new Map([["test", randomBytes(32)]]) };
  const store = new RecordCards(() => keys);
  await c.as("admin", (tx) =>
    store.configure(tx, 0, Object.fromEntries(FIELD_KEYS.map((key) => [key, true]))),
  );
  await c.as("hrAll", (tx) =>
    store.save(tx, c.people.a1, "family", 0, [{ name: "합성 가족", relation: "자녀" }], "합성"),
  );
  const [block] = await t.db.select().from(cardBlocks).where(eq(cardBlocks.tenantId, c.tenantId));
  const [version] = await t.db
    .select()
    .from(cardVersions)
    .where(eq(cardVersions.tenantId, c.tenantId));
  expect(block.writeTransactionId).toMatch(/^\d+$/);
  expect(version.writeTransactionId).toBe(block.writeTransactionId);
  await expect(
    c.as("hrAll", (tx) => tx.update(cardBlocks).set({ writeTransactionId: "forged" })),
  ).rejects.toMatchObject({ cause: { code: "42501" } });
  await expect(
    c.as("hrAll", (tx) => tx.update(cardVersions).set({ writeTransactionId: "forged" })),
  ).rejects.toMatchObject({ cause: { code: "42501" } });
});

test("기존 감사 조회 반환에는 내부 쓰기 트랜잭션 열이 포함되지 않는다", async () => {
  const c = await setupAuthCompany(t.db);
  const rows = await c.as("admin", (tx) => listAuditLogs(tx));
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) expect(Object.hasOwn(row, "writeTransactionId")).toBe(false);
});
