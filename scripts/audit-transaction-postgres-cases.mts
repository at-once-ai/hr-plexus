import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { helpdeskModelConfig, type RecordKeys } from "@/config/env";
import type { Db } from "@/db/client";
import { recordAudit } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { Inquiries, Regulations } from "@/modules/helpdesk";
import { encryptInquiry } from "@/modules/helpdesk/crypto";
import { helpdeskInquiries } from "@/modules/helpdesk/inquiry-schema";
import { FIELD_KEYS, RecordCards } from "@/modules/hris";
import { Certificates } from "@/modules/hris/certificates";
import { cardBlocks, cardRequests, cardVersions } from "@/modules/hris/schema";
import { afterAuditWrite } from "@/test/audit-interleave";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";

export async function auditTransactionPostgresCases(db: Db) {
  const c = await setupAuthCompany(db);
  const other = await setupAuthCompany(db);
  await subscribeForTest(db, c.tenantId, ["hris", "hr_ops"]);
  let crossings = 0;
  const cross = async () => {
    await other.run((tx) => recordAudit(tx, { action: "synthetic.audit.interleave" }));
    crossings++;
  };
  const keys: RecordKeys = { active: "synthetic", keys: new Map([["synthetic", randomBytes(32)]]) };
  const regulation = new Regulations(() => keys);
  const inquiry = new Inquiries(
    () => keys,
    () => helpdeskModelConfig({ NODE_ENV: "test" }),
  );
  const version = await c.as("hrAll", (tx) =>
    regulation.createDraft(afterAuditWrite(tx, cross), {
      expectedRevision: 0,
      title: "합성 감사 교차쓰기 규정",
      effectiveFrom: TODAY,
      clauses: [{ name: "합성", body: "합성 시험 규정입니다." }],
    }),
  );
  await c.as("hrAll", (tx) => regulation.publish(afterAuditWrite(tx, cross), version.id, 1));
  await c.as("hrAll", (tx) => regulation.stop(afterAuditWrite(tx, cross), version.id, 2));
  const created = await c.as("a1", (tx) =>
    inquiry.create(afterAuditWrite(tx, cross), {
      id: randomUUID(),
      question: "합성 교차쓰기 문의",
      confirmed: true,
    }),
  );
  await c.as("hrAll", (tx) =>
    inquiry.resolve(afterAuditWrite(tx, cross), {
      id: created.id,
      expectedRevision: 1,
      answer: "합성 답변",
    }),
  );

  const cards = new RecordCards(() => keys);
  await c.as("admin", (tx) =>
    cards.configure(tx, 0, Object.fromEntries(FIELD_KEYS.map((key) => [key, true]))),
  );
  const bank = [{ bankName: "합성 은행", number: "000000001", holder: "합성 예금주" }];
  let base = 0;
  for (const action of ["approved", "approved", "rejected", "cancelled"] as const) {
    const request = await c.as("a1", (tx) =>
      cards.request(
        tx,
        c.people.a1,
        "bank",
        base,
        [{ ...bank[0], number: `00000000${base + 2}` }],
        "합성 요청",
      ),
    );
    await c.as(action === "cancelled" ? "a1" : "hrAll", async (tx) => {
      await cards.decide(afterAuditWrite(tx, cross), request, action, "합성 처리");
      if (action === "approved") {
        const own = await tx.execute(sql`select txid_current()::text as xid`);
        const [pointer] = await tx.select().from(cardBlocks);
        const [version] = await tx
          .select()
          .from(cardVersions)
          .where(eq(cardVersions.version, base + 1));
        assert.equal(pointer.version, base + 1);
        assert.equal(pointer.writeTransactionId, own.rows[0].xid);
        assert.equal(version.writeTransactionId, own.rows[0].xid);
      }
    });
    if (action === "approved") base++;
  }
  const stamp = await sharp({ create: { width: 16, height: 16, channels: 4, background: "red" } })
    .png()
    .toBuffer();
  const certificates = new Certificates(() => keys);
  await c.as("hrAll", (tx) =>
    certificates.configure(
      tx,
      0,
      {
        name: "합성 발급기관",
        representative: "합성 대표",
        address: "",
        enabled: true,
        reason: "합성 설정",
      },
      stamp,
    ),
  );
  const input = { kind: "employment", fields: [], purpose: "", recipient: "" };
  const preview = await c.as("hrAll", (tx) => certificates.preview(tx, c.people.a1, input));
  const certificate = await c.as("hrAll", (tx) =>
    certificates.issue(tx, c.people.a1, input, preview.expected, randomUUID(), {
      confirmed: true,
      reason: "합성 대행",
    }),
  );
  await c.as("hrAll", (tx) =>
    certificates.revoke(afterAuditWrite(tx, cross), certificate, "합성 취소"),
  );
  assert.ok(crossings >= 10, "모든 변경 경계에서 실제 다른 연결 쓰기를 확인해야 합니다.");

  // 같은 대상/배우의 과거 감사도 새 문의 생성의 증거로 재사용할 수 없다.
  const staleId = randomUUID();
  await c.as("a1", (tx) =>
    recordAudit(tx, { action: "helpdesk.inquiry.create", targetId: staleId }),
  );
  const now = new Date();
  await assert.rejects(
    c.as("a1", (tx) =>
      tx.insert(helpdeskInquiries).values({
        id: staleId,
        createdBy: c.users.a1,
        createdAt: now,
        expiresAt: new Date(now.getTime() + 30 * 86400_000),
        sealed: encryptInquiry(
          { question: "합성 과거 감사", answer: null },
          { tenant: c.tenantId, document: staleId, version: "1" },
          keys,
        ),
      }),
    ),
    /Failed query/,
  );
  assert.equal(
    (await db.select().from(helpdeskInquiries).where(eq(helpdeskInquiries.id, staleId))).length,
    0,
  );

  // 최상위ID는 savepoint 안에서도 같으며 입력한 가짜 값은 DB가 덮어쓴다.
  await c.as("admin", async (tx) => {
    const [row] = await tx
      .insert(auditLogs)
      .values({ action: "synthetic.audit.forged", writeTransactionId: "forged" })
      .returning();
    const own = await tx.execute(sql`select txid_current()::text as xid`);
    assert.equal(row.writeTransactionId, own.rows[0].xid);
    await tx.transaction(async (sp) => {
      const [nested] = await sp
        .insert(auditLogs)
        .values({ action: "synthetic.audit.savepoint", writeTransactionId: "0" })
        .returning();
      assert.equal(nested.writeTransactionId, row.writeTransactionId);
    });
    await assert.rejects(
      tx.transaction(async (sp) => {
        await recordAudit(sp, { action: "synthetic.audit.rollback" });
        throw new Error("합성 롤백");
      }),
      /합성 롤백/,
    );
    const rolled = await tx
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "synthetic.audit.rollback"));
    assert.equal(rolled.length, 0);
  });
  await c.run(async (tx) => {
    const blocks = await tx.select().from(cardBlocks);
    const versions = await tx.select().from(cardVersions);
    assert.equal(blocks.length, 1);
    assert.equal(versions.length, 2);
    assert.ok(blocks[0].writeTransactionId);
    assert.equal(blocks[0].version, 2);
    assert.equal(
      blocks[0].writeTransactionId,
      versions.find((v) => v.version === 2)?.writeTransactionId,
    );
    assert.notEqual(
      blocks[0].writeTransactionId,
      versions.find((v) => v.version === 1)?.writeTransactionId,
    );
    const requests = await tx.select().from(cardRequests);
    assert.deepEqual(requests.map((r) => r.status).sort(), [
      "approved",
      "approved",
      "cancelled",
      "rejected",
    ]);
  });
  for (const name of [
    "guard_card_request",
    "guard_certificate_update",
    "helpdesk_version_guard",
    "helpdesk_inquiry_guard",
  ]) {
    const result = await db.execute(
      sql`select pg_get_functiondef(oid) as body from pg_proc where proname=${name} and pronamespace='public'::regnamespace`,
    );
    assert.equal(result.rows.length, 1);
    assert.ok(String(result.rows[0].body).includes("write_transaction_id"));
    assert.ok(!String(result.rows[0].body).includes("txid_visible_in_snapshot"));
  }
  console.log(
    "공통 감사 PostgreSQL 13종 통과(교차쓰기 규정3/문의2/카드4/증명서1·과거감사거부·위조/savepoint/롤백·카드메타/가드정의), 실제 교차쓰기 확인",
  );
}
