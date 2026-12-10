import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { helpdeskKeys } from "@/config/env";
import * as schema from "@/db/schema";
import { recordAudit, withContext } from "@/modules/auth";
import { auditLogs, users } from "@/modules/auth/schema";
import { changeEndDate, listPeriods } from "@/modules/subscription";
import { PASSWORD, setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { subscribeForTest } from "@/test/subscription-fixture";
import { Regulations } from "./regulations";
import { helpdeskDocuments, helpdeskVersions } from "./schema";

let db: Awaited<ReturnType<typeof createTestDb>>["db"];
let client: Awaited<ReturnType<typeof createTestDb>>["client"];
const oldKey = randomBytes(32).toString("base64");
const nextKey = randomBytes(32).toString("base64");
const keys = (active = "old", both = false) =>
  helpdeskKeys({
    HELPDESK_ACTIVE_KEY_VERSION: active,
    HELPDESK_ENCRYPTION_KEYS: JSON.stringify(
      both ? { old: oldKey, next: nextKey } : { [active]: active === "old" ? oldKey : nextKey },
    ),
  });
const content = {
  expectedRevision: 0,
  title: "비공개제목-합성복리후생",
  effectiveFrom: TODAY,
  clauses: [{ name: "비공개조항-식대", body: "비공개본문-합성 식대는 월 10만원입니다." }],
};

beforeAll(async () => {
  ({ db, client } = await createTestDb());
});
afterAll(async () => {
  await client?.close();
});
async function fixture() {
  const c = await setupAuthCompany(db);
  await subscribeForTest(db, c.tenantId, ["hr_ops"]);
  const service = new Regulations(() => keys());
  return { c, service, draft: () => c.as("hrAll", (tx) => service.createDraft(tx, content)) };
}

describe("1-7 규정 문서·권한·암호화 기반", () => {
  test("초안은 전사HR만 관리·열람하고 일반계정은 현재 게시 규정만 읽는다", async () => {
    const { c, service, draft } = await fixture();
    const created = await draft();
    expect(await c.as("hrAll", (tx) => service.read(tx, created.id))).toMatchObject({
      title: content.title,
      status: "draft",
    });
    for (const role of ["admin", "hrSales", "lead1", "a1"] as const) {
      await expect(c.as(role, (tx) => service.read(tx, created.id))).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(c.as(role, (tx) => service.createDraft(tx, content))).rejects.toThrow(
        /전사 범위/,
      );
      expect((await c.as(role, (tx) => service.list(tx))).items).toHaveLength(0);
    }
    const published = await c.as("hrAll", (tx) =>
      service.publish(tx, created.id, created.revision),
    );
    expect(published.revision).toBe(2);
    for (const role of ["admin", "hrSales", "lead1", "a1"] as const) {
      const row = await c.as(role, (tx) => service.read(tx, created.id));
      expect(row.clauses[0].body).toBe(content.clauses[0].body);
      expect(row).not.toHaveProperty("sealed");
      expect((await c.as(role, (tx) => service.list(tx))).items).toHaveLength(1);
      await expect(
        c.as(role, (tx) => service.stop(tx, created.id, published.revision)),
      ).rejects.toThrow(/전사 범위/);
    }
    await c.as("hrAll", (tx) => service.stop(tx, created.id, published.revision));
    await expect(c.as("a1", (tx) => service.read(tx, created.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(
      (await c.as("hrAll", (tx) => service.list(tx, { management: true }))).items[0].status,
    ).toBe("stopped");
  });

  test("다른 고객사·없는배우·운영사 역할은 초안/공개 원문에 접근하지 못한다", async () => {
    const { c, service, draft } = await fixture();
    const created = await draft();
    await c.as("hrAll", (tx) => service.publish(tx, created.id, created.revision));
    const other = await setupAuthCompany(db);
    await subscribeForTest(db, other.tenantId, ["hr_ops"]);
    await expect(other.as("hrAll", (tx) => service.read(tx, created.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      withContext(
        db,
        other.tenantId,
        { kind: "user", userId: c.users.hrAll },
        (tx) => service.read(tx, created.id),
        { today: TODAY },
      ),
    ).rejects.toThrow(/구독하지 않은 모듈/);
    const anonymous = await withContext(
      db,
      c.tenantId,
      null,
      (tx) => tx.select().from(helpdeskVersions),
      { today: TODAY },
    );
    expect(anonymous).toHaveLength(0);
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_auth`);
        return tx.select().from(helpdeskVersions);
      }),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  test("구독 없음·사용중지·비밀번호변경 대기 계정은 원문 접근이 차단된다", async () => {
    const { c, service, draft } = await fixture();
    const created = await draft();
    await c.as("hrAll", (tx) => service.publish(tx, created.id, 1));
    await c.run((tx) =>
      tx.update(users).set({ disabledAt: new Date() }).where(eq(users.id, c.users.a1)),
    );
    await expect(c.as("a1", (tx) => service.read(tx, created.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await c.run((tx) =>
      tx.update(users).set({ mustChangePassword: true }).where(eq(users.id, c.users.admin)),
    );
    await expect(c.as("admin", (tx) => service.read(tx, created.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const [period] = await c.as("admin", (tx) => listPeriods(tx));
    await withContext(
      db,
      c.tenantId,
      { kind: "system" },
      (tx) =>
        changeEndDate(tx, { subscriptionId: period.id, endDate: TODAY, reason: "합성 구독 종료" }),
      { today: TODAY },
    );
    await expect(
      c.as("hrAll", (tx) => service.read(tx, created.id), { today: "2026-10-31" }),
    ).rejects.toThrow(/구독/);
  });

  test("미래·종료·중단 버전 제외와 시행/종료 당일 포함을 적용한다", async () => {
    const { c, service } = await fixture();
    const v = await c.as("hrAll", (tx) =>
      service.createDraft(tx, {
        ...content,
        effectiveFrom: "2026-11-01",
        effectiveTo: "2026-11-30",
      }),
    );
    await c.as("hrAll", (tx) => service.publish(tx, v.id, v.revision));
    await expect(c.as("a1", (tx) => service.read(tx, v.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    for (const today of ["2026-11-01", "2026-11-30"])
      expect((await c.as("a1", (tx) => service.list(tx), { today })).items).toHaveLength(1);
    expect(
      (await c.as("a1", (tx) => service.list(tx), { today: "2026-12-01" })).items,
    ).toHaveLength(0);
  });

  test("동일 문서 버전은 순번·예상revision·기간 비중첩을 지킨다", async () => {
    const { c, service } = await fixture();
    const first = await c.as("hrAll", (tx) =>
      service.createDraft(tx, { ...content, effectiveTo: TODAY }),
    );
    await c.as("hrAll", (tx) => service.publish(tx, first.id, 1));
    await expect(
      c.as("hrAll", (tx) =>
        service.createDraft(tx, { ...content, documentId: first.documentId, expectedRevision: 1 }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const second = await c.as("hrAll", (tx) =>
      service.createDraft(tx, {
        ...content,
        documentId: first.documentId,
        expectedRevision: 2,
        effectiveFrom: "2026-10-31",
      }),
    );
    expect(second).toMatchObject({ number: 2, revision: 3 });
    await c.as("hrAll", (tx) => service.publish(tx, second.id, 3));
    expect((await c.as("a1", (tx) => service.list(tx))).items[0].id).toBe(first.id);
    expect((await c.as("a1", (tx) => service.list(tx), { today: "2026-10-31" })).items[0].id).toBe(
      second.id,
    );
    await expect(c.as("hrAll", (tx) => service.stop(tx, first.id, 3))).rejects.toMatchObject({
      code: "CONFLICT",
    });
    const overlap = await c.as("hrAll", (tx) =>
      service.createDraft(tx, { ...content, documentId: first.documentId, expectedRevision: 4 }),
    );
    await expect(c.as("hrAll", (tx) => service.publish(tx, overlap.id, 5))).rejects.toThrow(/기간/);
    expect((await c.as("hrAll", (tx) => service.read(tx, overlap.id))).revision).toBe(5);
    const logs = await c.run((tx) =>
      tx.select().from(auditLogs).where(eq(auditLogs.targetId, overlap.id)),
    );
    expect(logs.some((log) => log.action === "helpdesk.regulation.publish")).toBe(false);
  });

  test("명시적 시행일·조항/이름/본문/개수·유니코드 상한을 서버에서 검증한다", async () => {
    const { c, service } = await fixture();
    const invalid = [
      { effectiveFrom: "2026-02-30" },
      { effectiveTo: "2026-01-01" },
      { title: "a".repeat(101) },
      { title: "\u0000오류" },
      { clauses: [] },
      { clauses: Array.from({ length: 101 }, () => content.clauses[0]) },
      { clauses: [{ name: "조항", body: "가".repeat(2001) }] },
      { expectedRevision: -1 },
    ];
    for (const patch of invalid)
      await expect(
        c.as("hrAll", (tx) => service.createDraft(tx, { ...content, ...patch })),
      ).rejects.toMatchObject({ code: "INPUT" });
    const max = await c.as("hrAll", (tx) =>
      service.createDraft(tx, {
        ...content,
        title: "😀".repeat(100),
        clauses: Array.from({ length: 100 }, () => ({
          name: "😀".repeat(100),
          body: "😀".repeat(2000),
        })),
      }),
    );
    const row = await c.as("hrAll", (tx) => service.read(tx, max.id));
    expect(row.clauses).toHaveLength(100);
    expect(Array.from(row.title)).toHaveLength(100);
    await expect(c.as("hrAll", (tx) => service.list(tx, { page: 0 }))).rejects.toMatchObject({
      code: "INPUT",
    });
  });

  test("DB와 감사에는 제목·조항·본문 원문을 저장하지 않는다", async () => {
    const { c, service, draft } = await fixture();
    const v = await draft();
    await c.as("hrAll", (tx) => service.publish(tx, v.id, 1));
    await c.as("a1", (tx) => service.read(tx, v.id));
    const raw = await db
      .select()
      .from(helpdeskVersions)
      .where(eq(helpdeskVersions.tenantId, c.tenantId));
    const logs = await c.run((tx) => tx.select().from(auditLogs));
    const serialized = JSON.stringify({ raw, logs });
    for (const secret of [
      content.title,
      content.clauses[0].name,
      content.clauses[0].body,
      PASSWORD,
    ])
      expect(serialized).not.toContain(secret);
  });

  test("DB 직접 SQL에서도 게시본문 변경·감사없는 상태변경·삭제·타고객사 참조를 거부한다", async () => {
    const { c, service, draft } = await fixture();
    const v = await draft();
    await expect(
      c.as("hrAll", (tx) =>
        tx
          .update(helpdeskVersions)
          .set({ status: "published", publishedBy: c.users.hrAll, publishedAt: new Date() })
          .where(eq(helpdeskVersions.id, v.id)),
      ),
    ).rejects.toMatchObject({ cause: { code: "23514", message: "Regulation audit required" } });
    await c.as("hrAll", (tx) => service.publish(tx, v.id, 1));
    const [raw] = await db.select().from(helpdeskVersions).where(eq(helpdeskVersions.id, v.id));
    await expect(
      c.as("hrAll", (tx) =>
        tx
          .update(helpdeskVersions)
          .set({ sealed: { ...raw.sealed, ciphertext: "AAAA" } })
          .where(eq(helpdeskVersions.id, v.id)),
      ),
    ).rejects.toMatchObject({
      cause: { code: "23514", message: "Regulation content is immutable" },
    });
    await expect(
      c.as("hrAll", (tx) => tx.execute(sql`delete from helpdesk_versions where id=${v.id}`)),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(
      c.as("hrAll", (tx) => tx.execute(sql`truncate helpdesk_versions`)),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    const other = await setupAuthCompany(db);
    await expect(
      db
        .insert(helpdeskDocuments)
        .values({ id: randomUUID(), tenantId: c.tenantId, createdBy: other.users.hrAll }),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
    await subscribeForTest(db, other.tenantId, ["hr_ops"]);
    const foreignVersionId = randomUUID();
    await expect(
      other.as("hrAll", async (tx) => {
        await recordAudit(tx, {
          action: "helpdesk.regulation.draft",
          targetType: "regulation",
          targetId: foreignVersionId,
        });
        return tx.insert(helpdeskVersions).values({
          ...raw,
          id: foreignVersionId,
          tenantId: other.tenantId,
          createdBy: other.users.hrAll,
          status: "draft",
          publishedBy: null,
          publishedAt: null,
        });
      }),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
  });

  test("직접 SQL 초안은 감사가 필수이고 상태 변경은 DB에서 revision을 증가시킨다", async () => {
    const { c, service, draft } = await fixture();
    const v = await draft();
    const [raw] = await db.select().from(helpdeskVersions).where(eq(helpdeskVersions.id, v.id));
    await expect(
      c.as("hrAll", (tx) =>
        tx.insert(helpdeskVersions).values({ ...raw, id: randomUUID(), number: 2 }),
      ),
    ).rejects.toMatchObject({
      cause: { code: "23514", message: "Regulation draft audit required" },
    });
    await expect(
      c.as("hrAll", (tx) =>
        tx
          .update(helpdeskDocuments)
          .set({ revision: 2 })
          .where(eq(helpdeskDocuments.id, v.documentId)),
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await c.as("hrAll", async (tx) => {
      await recordAudit(tx, {
        action: "helpdesk.regulation.publish",
        targetType: "regulation",
        targetId: v.id,
      });
      await tx
        .update(helpdeskVersions)
        .set({ status: "published", publishedBy: c.users.hrAll, publishedAt: new Date() })
        .where(eq(helpdeskVersions.id, v.id));
    });
    expect((await c.as("hrAll", (tx) => service.read(tx, v.id))).revision).toBe(2);
    await expect(c.as("hrAll", (tx) => service.stop(tx, v.id, 1))).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  test("키 교체는 중단/초안 포함 배치 재시작·옛 키 제거·백업 복구를 지원한다", async () => {
    const { c } = await fixture();
    let active = keys();
    const service = new Regulations(() => active);
    const first = await c.as("hrAll", (tx) => service.createDraft(tx, content));
    await c.as("hrAll", (tx) => service.publish(tx, first.id, 1));
    const second = await c.as("hrAll", (tx) =>
      service.createDraft(tx, { ...content, title: "합성 두번째" }),
    );
    const before = await c.as("hrAll", (tx) => service.read(tx, first.id));
    active = keys("next", true);
    await expect(c.run((tx) => service.verifyKeys(tx))).rejects.toThrow(/활성 키/);
    await expect(c.as("hrAll", (tx) => service.rotate(tx))).rejects.toThrow(/서버 명령/);
    expect(await c.run((tx) => service.rotate(tx, 1))).toEqual({ count: 1 });
    expect(await c.run((tx) => service.rotate(tx, 1))).toEqual({ count: 1 });
    expect(await c.run((tx) => service.rotate(tx, 1))).toEqual({ count: 0 });
    active = keys("next");
    expect(await c.run((tx) => service.verifyKeys(tx))).toEqual({ count: 2 });
    expect(await c.as("hrAll", (tx) => service.read(tx, first.id))).toEqual(before);
    const dump = await client.dumpDataDir("none");
    const restored = new PGlite({ loadDataDir: dump });
    await restored.waitReady;
    try {
      const restoredDb = drizzle(restored, { schema });
      expect(
        await withContext(
          restoredDb,
          c.tenantId,
          { kind: "system" },
          (tx) => service.verifyKeys(tx),
          { today: TODAY },
        ),
      ).toEqual({ count: 2 });
      expect(
        await withContext(
          restoredDb,
          c.tenantId,
          { kind: "user", userId: c.users.hrAll },
          (tx) => service.read(tx, second.id),
          { today: TODAY },
        ),
      ).toMatchObject({ title: "합성 두번째" });
    } finally {
      await restored.close();
    }
    const oldService = new Regulations(() => keys());
    await expect(c.as("hrAll", (tx) => oldService.read(tx, first.id))).rejects.toMatchObject({
      code: "CRYPTO",
    });
  });
});
