import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { disableUser, removeRole, setAsOf, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { addPersonnelAction } from "@/modules/core-hr";
import { employees } from "@/modules/core-hr/schema";
import { changeEndDate, listPeriods } from "@/modules/subscription";
import { afterAuditWrite } from "@/test/audit-interleave";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { EMPLOYMENT, syntheticContent } from "@/test/econtract-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";
import { ContractDrafts } from ".";
import { contractDrafts, contractRevisions } from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
const store = new ContractDrafts(() => ({
  active: "synthetic",
  keys: new Map([["synthetic", key]]),
}));
const key = randomBytes(32);
async function fresh(subscribed = true) {
  const c = await setupAuthCompany(t.db);
  if (subscribed) await subscribeForTest(t.db, c.tenantId, ["econtract"]);
  const input = {
    employeeId: c.people.a1,
    employeeUserId: c.users.a1,
    companySignerId: c.users.exec,
    template: EMPLOYMENT,
    content: syntheticContent(),
  };
  const create = () => c.as("hrAll", (tx) => store.create(tx, input));
  return { ...c, input, create };
}

describe("1-8a 전자계약 초안 기반", () => {
  it("현재 HR 범위에서 초안/불변판 생성·읽기·수정·취소, 감사에는 본문 없음", async () => {
    const c = await fresh();
    const draft = await c.create();
    const v1 = await c.as("hrSales", (tx) => store.get(tx, draft.id));
    expect(v1.testOnly).toBe(true);
    expect(v1.notice).toContain("합성시험");
    expect(v1.snapshot.system["직원 이름"]).toBe("나영업");
    expect(v1.snapshot.values["월 임금"]).toBe("3000000");
    await c.run((tx) =>
      tx.update(employees).set({ name: "변경된 합성 이름" }).where(eq(employees.id, c.people.a1)),
    );
    await c.as("hrSales", (tx) =>
      store.revise(tx, draft.id, 1, syntheticContent({ "월 임금": "4000000" })),
    );
    const v2 = await c.as("hrAll", (tx) => store.get(tx, draft.id));
    expect(v2.snapshot.system["직원 이름"]).toBe("나영업");
    expect(v2.revision).toBe(2);
    expect(v2.snapshot.values["월 임금"]).toBe("4000000");
    expect((await c.as("hrAll", (tx) => store.get(tx, draft.id, 1))).snapshot).toEqual(v1.snapshot);
    await expect(
      c.as("hrAll", (tx) => store.revise(tx, draft.id, 1, c.input.content)),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await c.as("hrAll", (tx) => store.cancel(tx, draft.id, 2));
    expect((await c.as("hrAll", (tx) => store.get(tx, draft.id))).status).toBe("cancelled");
    await expect(
      c.as("hrAll", (tx) => store.revise(tx, draft.id, 2, c.input.content)),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const persisted = await t.db
      .select()
      .from(contractRevisions)
      .where(eq(contractRevisions.documentId, draft.id));
    expect(persisted).toHaveLength(2);
    expect(JSON.stringify(persisted)).not.toContain("나영업");
    expect(JSON.stringify(persisted)).not.toContain("합성 직원 주소");
    const audits = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, draft.id));
    expect(audits.map((row) => row.action)).toContain("econtract.view");
    for (const row of audits) expect(Object.keys(row.detail as object)).toEqual(["revision"]);
  });

  it("직원/회사서명자·경영진·조직장·관리자·범위밖 HR·시스템은 초안 조회/수정 불가", async () => {
    const c = await fresh();
    const draft = await c.create();
    for (const role of ["a1", "exec", "lead1", "divHead", "m2", "admin", "lead2"] as const) {
      await expect(c.as(role, (tx) => store.get(tx, draft.id))).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(
        c.as(role, (tx) => store.revise(tx, draft.id, 1, c.input.content)),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(
        await c.as(role, (tx) =>
          tx.select().from(contractRevisions).where(eq(contractRevisions.documentId, draft.id)),
        ),
      ).toEqual([]);
    }
    await expect(c.run((tx) => store.get(tx, draft.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await c.run((tx) => tx.select().from(contractDrafts))).toEqual([]);
  });

  it("타사/미인증 문맥·잘못된 당사자·비활성 계정은 차단", async () => {
    const c = await fresh(),
      other = await fresh();
    const draft = await c.create();
    await expect(other.as("hrAll", (tx) => store.get(tx, draft.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    for (const patch of [
      { employeeUserId: c.users.m2 },
      { companySignerId: c.users.a1 },
      { companySignerId: other.users.exec },
      { employeeId: other.people.a1 },
      { employeeId: "invalid" },
    ])
      await expect(
        c.as("hrAll", (tx) => store.create(tx, { ...c.input, ...patch })),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      withContext(t.db, c.tenantId, null, (tx) => store.get(tx, draft.id), { today: TODAY }),
    ).rejects.toThrow();
    await expect(
      withContext(
        t.db,
        other.tenantId,
        { kind: "user", userId: c.users.hrAll },
        (tx) => store.get(tx, draft.id),
        { today: TODAY },
      ),
    ).rejects.toThrow();
    await c.as("admin", (tx) => disableUser(tx, c.users.exec));
    await expect(
      c.as("hrAll", (tx) => store.revise(tx, draft.id, 1, c.input.content)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(c.create()).rejects.toMatchObject({ code: "NOT_FOUND" });
    // 당사자 비활성화 뒤에도 HR은 잘못 만든 초안을 취소할 수 있다.
    await c.as("hrAll", (tx) => store.cancel(tx, draft.id, 1));
  });

  it("현재 HR 범위·역할 회수를 과거 기준일로 복원하지 못한다", async () => {
    const c = await fresh();
    const draft = await c.create();
    await c.run((tx) =>
      approved(tx, "2026-01-01", (change) =>
        addPersonnelAction(tx, change, c.people.a1, { orgId: c.orgs.marketing }),
      ),
    );
    await expect(
      c.as("hrSales", async (tx) => {
        await setAsOf(tx, "2025-01-01");
        return store.get(tx, draft.id);
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await c.as("admin", (tx) => removeRole(tx, c.users.hrAll, "hr"));
    await expect(c.as("hrAll", (tx) => store.get(tx, draft.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("미구독/종료 구독·계정 중지·퇴사 상태는 매 동작 재검증", async () => {
    const absent = await fresh(false);
    await expect(absent.create()).rejects.toThrow();
    const ended = await fresh();
    const d0 = await ended.create();
    await withContext(
      t.db,
      ended.tenantId,
      { kind: "system" },
      async (tx) => {
        const period = (await listPeriods(tx)).find((p) => p.module === "econtract");
        if (!period) throw new Error("합성 구독 누락");
        await changeEndDate(tx, {
          subscriptionId: period.id,
          endDate: TODAY,
          reason: "합성 종료",
          expectedVersion: period.version,
        });
      },
      { today: TODAY },
    );
    await expect(
      ended.as("hrAll", (tx) => store.get(tx, d0.id), { today: "2026-10-31" }),
    ).rejects.toThrow();
    const c = await fresh();
    const draft = await c.create();
    await c.as("admin", (tx) => disableUser(tx, c.users.hrAll));
    await expect(c.as("hrAll", (tx) => store.get(tx, draft.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const retired = await fresh();
    const d2 = await retired.create();
    await retired.run((tx) =>
      approved(tx, "2026-01-01", (change) =>
        addPersonnelAction(tx, change, retired.people.hrAll, { status: "terminated" }),
      ),
    );
    await expect(retired.as("hrAll", (tx) => store.get(tx, d2.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("기존 판 수정/삭제·감사 없는 상태 전환·포인터 없는 판 추가는 DB에서도 거부", async () => {
    const c = await fresh();
    const draft = await c.create();
    await expect(
      c.as("hrAll", (tx) =>
        tx
          .update(contractRevisions)
          .set({ sealed: { keyVersion: "x", nonce: "", tag: "", ciphertext: "" } })
          .where(eq(contractRevisions.documentId, draft.id)),
      ),
    ).rejects.toThrow();
    await expect(
      c.as("hrAll", (tx) =>
        tx.delete(contractRevisions).where(eq(contractRevisions.documentId, draft.id)),
      ),
    ).rejects.toThrow();
    await expect(
      c.as("hrAll", (tx) =>
        tx
          .update(contractDrafts)
          .set({ status: "cancelled" })
          .where(eq(contractDrafts.id, draft.id)),
      ),
    ).rejects.toThrow();
    await expect(
      c.as("hrAll", (tx) =>
        tx.insert(contractRevisions).values({
          documentId: draft.id,
          revision: 2,
          createdBy: c.users.hrAll,
          sealed: { keyVersion: "synthetic", nonce: "", tag: "", ciphertext: "" },
        }),
      ),
    ).rejects.toThrow();
    expect((await c.as("hrAll", (tx) => store.get(tx, draft.id))).revision).toBe(1);
  });

  it("잘못된 형식/키 오류/외부 트랜잭션 실패는 문서·판·감사 모두 남기지 않는다", async () => {
    const c = await fresh();
    await expect(
      c.as("hrAll", (tx) =>
        store.create(tx, { ...c.input, content: syntheticContent({ "월 임금": "-1" }) }),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });
    const broken = new ContractDrafts(() => ({ active: "missing", keys: new Map() }));
    await expect(c.as("hrAll", (tx) => broken.create(tx, c.input))).rejects.toMatchObject({
      code: "CRYPTO",
    });
    await expect(
      c.as("hrAll", async (tx) => {
        await store.create(tx, c.input);
        throw new Error("합성 rollback");
      }),
    ).rejects.toThrow("합성 rollback");
    expect(
      await t.db.select().from(contractDrafts).where(eq(contractDrafts.tenantId, c.tenantId)),
    ).toEqual([]);
    expect(
      await t.db.select().from(contractRevisions).where(eq(contractRevisions.tenantId, c.tenantId)),
    ).toEqual([]);
    const result = await t.db.execute(
      sql`select count(*) as n from audit_logs where tenant_id=${c.tenantId} and action like 'econtract.%'`,
    );
    expect(Number(result.rows[0].n)).toBe(0);
  });
  it("내부 쓰기 실패를 잡고 외부 트랜잭션을 커밋해도 실패한 판·감사·포인터는 남지 않는다", async () => {
    const c = await fresh();
    const fail = async () => {
      throw new Error("합성 감사 후 실패");
    };
    const draft = await c.as("hrAll", async (tx) => {
      await expect(store.create(afterAuditWrite(tx, fail), c.input)).rejects.toThrow(
        "합성 감사 후 실패",
      );
      const created = await store.create(tx, c.input);
      await expect(
        store.revise(afterAuditWrite(tx, fail), created.id, 1, c.input.content),
      ).rejects.toThrow("합성 감사 후 실패");
      await store.revise(tx, created.id, 1, syntheticContent({ "월 임금": "4000000" }));
      await expect(store.cancel(afterAuditWrite(tx, fail), created.id, 2)).rejects.toThrow(
        "합성 감사 후 실패",
      );
      return created;
    });
    const documents = await t.db
      .select()
      .from(contractDrafts)
      .where(eq(contractDrafts.tenantId, c.tenantId));
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({ id: draft.id, revision: 2, status: "draft" });
    const versions = await t.db
      .select()
      .from(contractRevisions)
      .where(eq(contractRevisions.tenantId, c.tenantId));
    expect(versions.map((v) => v.revision).sort()).toEqual([1, 2]);
    const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, draft.id));
    expect(logs.map((a) => a.action).sort()).toEqual(["econtract.create", "econtract.revise"]);
    expect((await c.as("hrAll", (tx) => store.get(tx, draft.id))).snapshot.values["월 임금"]).toBe(
      "4000000",
    );
  });
  it("고객사 정리 검사 전용 역할은 존재 여부만 확인하고 본문/당사자는 읽지 못한다", async () => {
    const c = await fresh();
    await c.create();
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      const result = await tx.execute(
        sql`select exists(select 1 from econtract_drafts where tenant_id=${c.tenantId}) as present`,
      );
      expect(result.rows[0].present).toBe(true);
      const versions = await tx.execute(
        sql`select exists(select 1 from econtract_revisions where tenant_id=${c.tenantId}) as present`,
      );
      expect(versions.rows[0].present).toBe(true);
    });
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_archive_check_owner`);
        await tx.execute(sql`select sealed from econtract_revisions`);
      }),
    ).rejects.toThrow();
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_archive_check_owner`);
        await tx.execute(sql`select employee_id from econtract_drafts`);
      }),
    ).rejects.toThrow();
  });
});
