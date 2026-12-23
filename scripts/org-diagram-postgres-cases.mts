import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { canSeeEmployee, removeRole, setDirectoryPublic, withContext } from "@/modules/auth";
import {
  addPersonnelAction,
  endConcurrent,
  flattenOrgDisplay,
  orgDisplayAsOf,
} from "@/modules/core-hr";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";

export async function orgDiagramPostgresCases(db: Db) {
  const c = await setupAuthCompany(db);
  await c.as("admin", (tx) => setDirectoryPublic(tx, false));
  await c.as("a1", async (tx) => {
    const result = await orgDisplayAsOf(tx, TODAY, true);
    assert.equal(result.chart.totalHeadcount, 12);
    assert.equal(result.showPeople, false);
    assert.ok(flattenOrgDisplay(result.chart).every((node) => node.people === null));
    assert.deepEqual(
      (await tx.execute(sql`select * from app_org_diagram_people(${TODAY}::date)`)).rows,
      [],
    );
  });
  console.log("조직도 PG1 일반인원수·디렉터리꺼짐·상세직접호출차단 통과");
  for (const role of ["admin", "hrAll", "hrSales", "exec", "divHead", "lead1", "m2"] as const) {
    await c.as(role, async (tx) => {
      const result = await orgDisplayAsOf(tx, TODAY, true);
      assert.equal(result.showPeople, true);
      assert.equal(result.chart.totalHeadcount, 12);
      const people = flattenOrgDisplay(result.chart).flatMap((node) => node.people ?? []);
      assert.equal(people.length, 13);
      assert.ok(
        people.every(
          (person) => Object.keys(person).sort().join(",") === "concurrent,duty,leader,name",
        ),
      );
    });
  }
  console.log("조직도 PG2 상세허용7역할·최소투영·겸직중복집계제외 통과");
  await c.as("admin", async (tx) => assert.equal(await canSeeEmployee(tx, c.people.a1), false));
  await c.as("hrSales", async (tx) => assert.equal(await canSeeEmployee(tx, c.people.m1), false));
  console.log("조직도 PG3 기존사원상세 RLS범위보존 통과");
  await c.as("admin", (tx) => removeRole(tx, c.users.hrSales, "hr"));
  await c.as("hrSales", async (tx) => {
    assert.equal((await orgDisplayAsOf(tx, "2025-01-01", true)).showPeople, false);
    assert.deepEqual(
      (await tx.execute(sql`select * from app_org_diagram_people(${TODAY}::date)`)).rows,
      [],
    );
  });
  console.log("조직도 PG4 역할회수후 과거상세조회차단 통과");
  const other = await setupAuthCompany(db);
  await withContext(db, other.tenantId, { kind: "user", userId: c.users.admin }, async (tx) => {
    assert.deepEqual(
      (await tx.execute(sql`select * from app_org_diagram_counts(${TODAY}::date)`)).rows,
      [],
    );
    assert.deepEqual(
      (await tx.execute(sql`select * from app_org_diagram_people(${TODAY}::date)`)).rows,
      [],
    );
  });
  console.log("조직도 PG5 고객사/사용자교차조회차단 통과");
  await c.run(async (tx) => {
    await approved(tx, "2026-06-01", async (change) => {
      await addPersonnelAction(tx, change, c.people.lead1, { dutyId: null });
      await endConcurrent(tx, change, c.people.m2, c.orgs.tft);
    });
  });
  for (const role of ["lead1", "m2"] as const) {
    await c.as(role, async (tx) => {
      assert.equal((await orgDisplayAsOf(tx, "2025-01-01", true)).showPeople, false);
      assert.deepEqual(
        (await tx.execute(sql`select * from app_org_diagram_people('2025-01-01'::date)`)).rows,
        [],
      );
    });
  }
  console.log("조직도 PG6 주·겸직리더회수후과거이름조회차단 통과(신규6종·실제잠금경합추가아님)");
}
