import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createUser, disableUser, recordAudit } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { afterAuditWrite } from "@/test/audit-interleave";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { syntheticContractTerms } from "@/test/econtract-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";
import { ContractDrafts, contractViews } from ".";
import { contractDrafts, contractRequests } from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
const keys = { active: "synthetic", keys: new Map([["synthetic", randomBytes(32)]]) };
const store = new ContractDrafts(() => keys);
const full = syntheticContractTerms();
const blank = {
  ...Object.fromEntries(Object.keys(full).map((key) => [key, ""])),
  monthlyWage: null,
  wageConfirmed: false,
};
async function fresh(terms: unknown = full) {
  const c = await setupAuthCompany(t.db);
  await subscribeForTest(t.db, c.tenantId, ["econtract"]);
  const parties = {
    employeeId: c.people.a1,
    employeeUserId: c.users.a1,
    companySignerId: c.users.exec,
  };
  const { id } = await c.as("hrAll", (tx) => store.create(tx, { ...parties, terms }));
  const requests = () =>
    t.db.select().from(contractRequests).where(eq(contractRequests.documentId, id));
  const status = async () =>
    (await t.db.select().from(contractDrafts).where(eq(contractDrafts.id, id)))[0].status;
  return { ...c, parties, id, requests, status };
}

it("빈 초안도 저장하고 빠진 항목을 알려 주며, 다 채워야 요청된다", async () => {
  const c = await fresh(blank);
  const first = await c.as("hrAll", (tx) => store.get(tx, c.id));
  expect(first.missing).toHaveLength(15);
  await expect(c.as("hrAll", (tx) => store.request(tx, c.id, 1, 7))).rejects.toMatchObject({
    code: "INPUT",
    message: expect.stringContaining("회사 대표자"),
  });
  // 하나만 비어도 요청되지 않는다. 종료일을 정하지 않은 기간제도 빠진 항목이다.
  await c.as("hrAll", (tx) => store.revise(tx, c.id, 1, { ...full, endDate: "" }));
  await expect(c.as("hrAll", (tx) => store.request(tx, c.id, 2, 7))).rejects.toThrow("계약 기간");
  expect(await c.requests()).toEqual([]);
  await c.as("hrAll", (tx) => store.revise(tx, c.id, 2, full));
  expect(await c.as("hrSales", (tx) => store.request(tx, c.id, 3, 7))).toEqual({
    id: c.id,
    dueOn: "2026-11-06",
  });
  const after = await c.as("hrAll", (tx) => store.get(tx, c.id));
  expect(after).toMatchObject({
    status: "requested",
    missing: [],
    summary: { dueOn: "2026-11-06", overdue: false, signerName: "차대표", partiesOk: true },
  });
  const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, c.id));
  expect(logs.find((row) => row.action === "econtract.request")?.detail).toEqual({
    revision: 3,
    dueOn: "2026-11-06",
  });
});

it("요청한 계약은 고치거나 취소하거나 다시 요청할 수 없고 기한 형식·범위를 지킨다", async () => {
  const c = await fresh();
  for (const days of [0, 31, 1.5, Number.NaN, "7" as never])
    await expect(c.as("hrAll", (tx) => store.request(tx, c.id, 1, days))).rejects.toMatchObject({
      code: "INPUT",
    });
  await expect(c.as("hrAll", (tx) => store.request(tx, c.id, 2, 7))).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect((await c.as("hrAll", (tx) => store.request(tx, c.id, 1, 30))).dueOn).toBe("2026-11-29");
  for (const act of [
    () => c.as("hrAll", (tx) => store.request(tx, c.id, 1, 7)),
    () => c.as("hrAll", (tx) => store.revise(tx, c.id, 1, full)),
    () => c.as("hrAll", (tx) => store.cancel(tx, c.id, 1)),
  ])
    await expect(act()).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await c.requests()).toHaveLength(1);
  // 마지막 날까지는 유효하고 다음 날부터 지난 것으로 보인다.
  for (const [today, overdue] of [
    ["2026-11-29", false],
    ["2026-11-30", true],
  ] as const) {
    const { rows } = await c.as("hrAll", (tx) => contractViews.list(tx, {}), { today });
    expect(rows[0].overdue, today).toBe(overdue);
  }
});

it("서명자가 중지되면 요청을 막고 목록에 표시한다", async () => {
  const c = await fresh();
  await c.as("admin", (tx) => disableUser(tx, c.users.exec));
  await expect(c.as("hrAll", (tx) => store.request(tx, c.id, 1, 7))).rejects.toMatchObject({
    code: "CONFLICT",
    message: expect.stringContaining("서명자"),
  });
  const { rows } = await c.as("hrAll", (tx) => contractViews.list(tx, {}));
  expect(rows[0].partiesOk).toBe(false);
  expect(await c.status()).toBe("draft");
});

it("범위 밖 HR·다른 역할·당사자·다른 회사는 요청하거나 목록을 볼 수 없다", async () => {
  const c = await fresh(),
    other = await fresh();
  for (const role of ["a1", "exec", "lead1", "admin", "lead2"] as const) {
    await expect(c.as(role, (tx) => store.request(tx, c.id, 1, 7))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await c.as(role, (tx) => contractViews.list(tx, {}))).rows, role).toEqual([]);
  }
  await expect(other.as("hrAll", (tx) => store.request(tx, c.id, 1, 7))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(
    (await other.as("hrAll", (tx) => contractViews.list(tx, {}))).rows.map((r) => r.id),
  ).toEqual([other.id]);
  await c.as("hrAll", (tx) => store.request(tx, c.id, 1, 7));
  for (const role of ["a1", "exec", "lead2"] as const)
    expect(await c.as(role, (tx) => tx.select().from(contractRequests))).toEqual([]);
  expect(await other.as("hrAll", (tx) => tx.select().from(contractRequests))).toEqual([]);
});

it("목록은 상태와 이름·사번으로 거르고 20건씩 나눈다", async () => {
  const c = await fresh();
  const list = (input: Parameters<typeof contractViews.list>[1]) =>
    c.as("hrAll", (tx) => contractViews.list(tx, input));
  const [row] = (await list({})).rows;
  expect(row).toMatchObject({
    employeeName: "나영업",
    createdOn: expect.stringMatching(/^\d{4}-/),
  });
  expect(Object.keys(row)).not.toContain("employeeUserId");
  expect((await list({ query: "나영" })).rows).toHaveLength(1);
  expect((await list({ query: row.empNo })).rows).toHaveLength(1);
  expect((await list({ query: "없는 사람" })).rows).toEqual([]);
  expect((await list({ status: "requested" })).rows).toEqual([]);
  expect((await list({ status: "draft" })).rows).toHaveLength(1);
  await c.as("hrAll", async (tx) => {
    for (let i = 0; i < 20; i++) await store.create(tx, { ...c.parties, terms: blank });
  });
  const pages = [await list({}), await list({ page: 2 })];
  expect(pages.map((p) => [p.rows.length, p.more])).toEqual([
    [20, true],
    [1, false],
  ]);
  expect(new Set(pages.flatMap((p) => p.rows.map((r) => r.id))).size).toBe(21);
});

it("후보는 HR 범위와 활성 계정만 주고 이메일은 주지 않는다", async () => {
  const c = await fresh();
  const all = await c.as("hrSales", (tx) => contractViews.employees(tx, ""));
  const names = all.rows.map((row) => row.name);
  expect(names).toContain("나영업");
  expect(names).not.toContain("마마케");
  expect(all.rows.find((row) => row.name === "나영업")?.userId).toBe(c.users.a1);
  // 계정이 없는 직원은 보이되 고를 수 없다.
  expect(all.rows.find((row) => row.name === "다영업")?.userId).toBeNull();
  const signers = await c.as("hrSales", (tx) => contractViews.signers(tx, "차대"));
  expect(signers.rows).toEqual([
    { userId: c.users.exec, name: "차대표", empNo: expect.any(String) },
  ]);
  await expect(c.as("hrSales", (tx) => contractViews.signers(tx, " 차 "))).rejects.toMatchObject({
    code: "INPUT",
  });
  for (const role of ["a1", "exec", "admin", "lead1"] as const) {
    expect((await c.as(role, (tx) => contractViews.employees(tx, ""))).rows).toEqual([]);
    expect((await c.as(role, (tx) => contractViews.signers(tx, "차대"))).rows).toEqual([]);
  }
  await c.as("admin", (tx) => disableUser(tx, c.users.exec));
  expect((await c.as("hrAll", (tx) => contractViews.signers(tx, "차대"))).rows).toEqual([]);
});

it("사원과 연결되지 않은 계정은 회사 서명자가 될 수 없다", async () => {
  const c = await fresh();
  const { userId } = await c.run((tx) =>
    createUser(tx, {
      email: `free@${c.domain}`,
      password: "test-pass-1234",
      mustChangePassword: false,
    }),
  );
  await expect(
    c.as("hrAll", (tx) => store.create(tx, { ...c.parties, companySignerId: userId, terms: full })),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("직접 SQL로도 요청 기록·감사 없이 전환하거나 요청 기록만 남기거나 고칠 수 없다", async () => {
  const c = await fresh();
  const record = { documentId: c.id, revision: 1, dueOn: "2026-11-06", createdBy: c.users.hrAll };
  const audit = (dueOn: string) => ({
    action: "econtract.request",
    targetType: "econtract",
    targetId: c.id,
    detail: { revision: 1, dueOn },
  });
  type Work = Parameters<typeof c.as<unknown>>[1];
  const toRequested: Work = (tx) =>
    tx.update(contractDrafts).set({ status: "requested" }).where(eq(contractDrafts.id, c.id));
  const attempts: [string, Work][] = [
    [
      "요청 기록 없는 전환",
      async (tx) => {
        await recordAudit(tx, audit("2026-11-06"));
        await toRequested(tx);
      },
    ],
    [
      "감사 없는 전환",
      async (tx) => {
        await tx.insert(contractRequests).values(record);
        await toRequested(tx);
      },
    ],
    [
      "감사와 다른 기한",
      async (tx) => {
        await tx.insert(contractRequests).values(record);
        await recordAudit(tx, audit("2026-11-07"));
        await toRequested(tx);
      },
    ],
    [
      "전환 없는 요청 기록",
      async (tx) => {
        await tx.insert(contractRequests).values(record);
        await recordAudit(tx, audit("2026-11-06"));
      },
    ],
  ];
  for (const [name, work] of attempts) {
    await expect(c.as("hrAll", work), name).rejects.toThrow();
    expect([await c.status(), await c.requests()], name).toEqual(["draft", []]);
  }
  // 감사와 상태 전환까지 갖추고 값 하나만 틀리게 해 정책(42501)이 막는지 확인한다.
  for (const patch of [
    { dueOn: "2026-11-30" },
    { dueOn: TODAY },
    { createdBy: c.users.hrSales },
    { createdAt: new Date("2026-01-01T00:00:00Z") },
  ]) {
    const values = { ...record, ...patch };
    const name = JSON.stringify(patch);
    await expect(
      c.as("hrAll", async (tx) => {
        await tx.insert(contractRequests).values(values);
        await recordAudit(tx, audit(values.dueOn));
        await toRequested(tx);
      }),
      name,
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    expect([await c.status(), await c.requests()], name).toEqual(["draft", []]);
  }
  await c.as("hrAll", (tx) => store.request(tx, c.id, 1, 7));
  for (const work of [
    (tx) => tx.update(contractRequests).set({ dueOn: "2026-11-20" }),
    (tx) => tx.delete(contractRequests),
    (tx) => tx.update(contractDrafts).set({ status: "draft" }).where(eq(contractDrafts.id, c.id)),
  ] satisfies Work[])
    await expect(c.as("hrAll", work)).rejects.toThrow();
  expect((await c.requests())[0].dueOn).toBe("2026-11-06");
});

it("요청 도중 실패하면 기록·감사·상태를 모두 되돌린다", async () => {
  const c = await fresh();
  await c.as("hrAll", (tx) =>
    expect(
      store.request(
        afterAuditWrite(tx, async () => {
          throw new Error("합성 실패");
        }),
        c.id,
        1,
        7,
      ),
    ).rejects.toThrow("합성 실패"),
  );
  expect([await c.status(), await c.requests()]).toEqual(["draft", []]);
  const logs = await t.db.execute(
    sql`select 1 from audit_logs where target_id=${c.id} and action='econtract.request'`,
  );
  expect(logs.rows).toEqual([]);
});
