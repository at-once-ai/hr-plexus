import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  canSeeEmployee,
  disableUser,
  removeRole,
  setDirectoryPublic,
  withContext,
} from "@/modules/auth";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { addPersonnelAction } from "./changes";
import { flattenOrgDisplay, orgDisplayAsOf } from "./org-display";

let testDb: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
beforeAll(async () => {
  testDb = await createTestDb();
  c = await setupAuthCompany(testDb.db);
});
afterAll(() => testDb.client.close());

describe("조직도 전용 인원수/이름·직책 최소 조회", () => {
  it.each(["a1", "admin"] as const)("%s 기본버전에서 이름 SQL 실행은 0회다", async (role) => {
    await c.as(role, async (tx) => {
      const spy = vi.spyOn(tx, "execute");
      try {
        await orgDisplayAsOf(tx, TODAY);
        const statements = spy.mock.calls.map(([query]) =>
          typeof query === "string" ? query : new PgDialect().sqlToQuery(query as SQL).sql,
        );
        expect(statements.filter((text) => /\bapp_org_diagram_people\s*\(/.test(text))).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    });
  });
  it.each(["a1", "admin", "hrAll", "hrSales", "exec", "lead1", "m2"] as const)(
    "%s 는 기본버전에서 전사인원수만 받고 구성원이름목록은 받지 않는다",
    async (role) => {
      const result = await c.as(role, (tx) => orgDisplayAsOf(tx, TODAY));
      expect(result.chart.totalHeadcount).toBe(12);
      expect(flattenOrgDisplay(result.chart).every((node) => node.people === null)).toBe(true);
      expect(JSON.stringify(result.chart)).not.toContain("나영업");
      expect(JSON.stringify(result.chart)).not.toContain("휴직");
    },
  );

  it.each(["admin", "hrAll", "hrSales", "exec", "divHead", "lead1", "m2"] as const)(
    "%s 는 상세버전에서 전사이름/직책과겸직만 추가 조회한다",
    async (role) => {
      const result = await c.as(role, (tx) => orgDisplayAsOf(tx, TODAY, true));
      expect(result.canShowPeople).toBe(true);
      expect(result.showPeople).toBe(true);
      expect(result.chart.totalHeadcount).toBe(12);
      const people = flattenOrgDisplay(result.chart).flatMap((node) => node.people ?? []);
      expect(people).toHaveLength(13);
      expect(people).toContainEqual({
        name: "바마케",
        duty: "팀장",
        concurrent: true,
        leader: true,
      });
      expect(people.some((person) => person.name === "나영업")).toBe(true);
      for (const person of people)
        expect(Object.keys(person).sort()).toEqual(["concurrent", "duty", "leader", "name"]);
      for (const id of Object.values(c.people))
        expect(JSON.stringify(result.chart)).not.toContain(id);
    },
  );

  it("일반 직원의 상세 URL 요청은 기본으로 제한하며 직접 이름함수도 빈 결과다", async () => {
    await c.as("a1", async (tx) => {
      const result = await orgDisplayAsOf(tx, TODAY, true);
      expect(result.showPeople).toBe(false);
      expect(result.canShowPeople).toBe(false);
      expect(result.chart.totalHeadcount).toBe(12);
      expect(JSON.stringify(result.chart)).not.toContain("바마케");
      expect(
        (await tx.execute(sql`select * from app_org_diagram_people(${TODAY}::date)`)).rows,
      ).toEqual([]);
    });
  });

  it("기존 디렉터리 공개를 꺼도 인원수/상세권한은 같고 기존 사원 RLS는 확장되지 않는다", async () => {
    await c.as("admin", (tx) => setDirectoryPublic(tx, false));
    try {
      await c.as("admin", async (tx) => {
        expect((await orgDisplayAsOf(tx, TODAY, true)).chart.totalHeadcount).toBe(12);
        expect(await canSeeEmployee(tx, c.people.a1)).toBe(false);
      });
      await c.as("hrSales", async (tx) => {
        expect(JSON.stringify((await orgDisplayAsOf(tx, TODAY, true)).chart)).toContain("마마케");
        expect(await canSeeEmployee(tx, c.people.m1)).toBe(false);
      });
      expect((await c.as("a1", (tx) => orgDisplayAsOf(tx, TODAY))).chart.totalHeadcount).toBe(12);
    } finally {
      await c.as("admin", (tx) => setDirectoryPublic(tx, true));
    }
  });

  it("사용자 없는 문맥·다른 고객사의 사용자ID로 집계/이름을 얻지 못한다", async () => {
    const other = await setupAuthCompany(testDb.db);
    for (const actor of [null, { kind: "user" as const, userId: c.users.admin }]) {
      const tenant = actor ? other.tenantId : c.tenantId;
      await withContext(testDb.db, tenant, actor, async (tx) => {
        expect(
          (await tx.execute(sql`select * from app_org_diagram_counts(${TODAY}::date)`)).rows,
        ).toEqual([]);
        expect(
          (await tx.execute(sql`select * from app_org_diagram_people(${TODAY}::date)`)).rows,
        ).toEqual([]);
      });
    }
  });

  it("역할/조직장 권한 회수 뒤 과거·미래기준일로 상세권한을 복원하지 못한다", async () => {
    const other = await setupAuthCompany(testDb.db);
    await other.as("admin", (tx) => removeRole(tx, other.users.hrSales, "hr"));
    await other.run(async (tx) => {
      await approved(tx, "2026-06-01", (change) =>
        addPersonnelAction(tx, change, other.people.lead1, { dutyId: null }),
      );
      await approved(tx, "2027-01-01", (change) =>
        addPersonnelAction(tx, change, other.people.a1, { dutyId: other.codes.teamLead }),
      );
      await approved(tx, "2026-09-01", async (change) => {
        await addPersonnelAction(tx, change, other.people.a2, { status: "leave" });
        await addPersonnelAction(tx, change, other.people.m1, { status: "terminated" });
      });
    });
    for (const [role, date] of [
      ["hrSales", "2025-01-01"],
      ["lead1", "2025-01-01"],
      ["a1", "2027-01-02"],
    ] as const) {
      const result = await other.as(role, (tx) => orgDisplayAsOf(tx, date, true));
      expect(result.showPeople).toBe(false);
      expect(flattenOrgDisplay(result.chart).every((node) => node.people === null)).toBe(true);
    }
    const result = await other.as("admin", (tx) => orgDisplayAsOf(tx, TODAY, true));
    expect(result.chart.totalHeadcount).toBe(11);
    expect(JSON.stringify(result.chart)).toContain("다영업");
    expect(JSON.stringify(result.chart)).not.toContain("마마케");
    expect(JSON.stringify(result.chart)).not.toContain("휴직");
    await other.as("admin", (tx) => disableUser(tx, other.users.exec));
    await other.as("exec", async (tx) => {
      expect(
        (await tx.execute(sql`select * from app_org_diagram_counts(${TODAY}::date)`)).rows,
      ).toEqual([]);
      expect(
        (await tx.execute(sql`select * from app_org_diagram_people(${TODAY}::date)`)).rows,
      ).toEqual([]);
    });
  });
});
