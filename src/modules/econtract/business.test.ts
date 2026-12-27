import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Tx } from "@/db/client";
import { assignRole, createUser, disableUser, removeRole, withUser } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { PASSWORD } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { COMPANY, PERSON, setupExternal } from "@/test/external-fixture";
import { ContractBulk, ContractTemplates, contractAccess, contractViews, testLink } from ".";
import { BUILTIN, BUILTIN_REVISION } from "./builtin";
import {
  areaOf,
  defaults,
  isExternalKind,
  KINDS,
  type Kind,
  parseContent,
  UPLOAD_KIND,
} from "./content";
import {
  contractBusinessAccess,
  contractDrafts,
  contractRevisions,
  contractTemplates,
  contractTemplateVersions,
} from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
const NDA = { id: null, kind: "business-nda", revision: BUILTIN_REVISION };
const ndaContent = {
  values: {
    ...defaults(BUILTIN["business-nda"]).values,
    "회사 서명자 직함": "대표이사",
    "협의 목적": "합성 공동 사업",
    "계약 시작일": "2026-11-01",
    "계약 종료일": "2027-10-31",
    "회사 주소": "합성 주소",
    "회사 대표자": "합성 대표",
    "상대방 주소": "합성 상대 주소",
  },
  confirmed: false,
};
const business = { template: NDA as unknown, content: ndaContent as unknown };

// lead1은 작성자, divHead는 관리자. 둘 다 HR이 아니다.
async function setup() {
  const c = await setupExternal(t.db);
  await c.as("admin", (tx) => contractAccess.grant(tx, c.users.lead1, "author"));
  await c.as("admin", (tx) => contractAccess.grant(tx, c.users.divHead, "manager"));
  const templates = new ContractTemplates(() => c.contractKeys);
  const list = async (user: Parameters<typeof c.as>[0], area: "hr" | "business") =>
    (await c.as(user, (tx) => contractViews.list(tx, { area }))).rows.map((r) => r.id).sort();
  return { ...c, templates, list };
}

it("HR 계약과 업무 계약은 서로 볼 수 없고, 작성자는 자기 것만 관리자는 전체를 본다", async () => {
  const c = await setup();
  const mine = await c.requestedBy("lead1", business);
  const managers = await c.requestedBy("divHead", business);
  const hr = await c.requestedBy("hrAll");
  expect(await c.list("lead1", "business")).toEqual([mine]);
  expect(await c.list("divHead", "business")).toEqual([mine, managers].sort());
  expect(await c.list("hrAll", "hr")).toEqual([hr]);
  for (const user of ["hrAll", "hrSales", "admin", "a1"] as const)
    expect(await c.list(user, "business"), user).toEqual([]);
  for (const user of ["lead1", "divHead"] as const) expect(await c.list(user, "hr")).toEqual([]);
  for (const [user, id] of [
    ["hrAll", mine],
    ["hrSales", mine],
    ["admin", mine],
    ["lead1", managers],
    ["lead1", hr],
    ["divHead", hr],
  ] as const) {
    await expect(c.as(user, (tx) => c.drafts.get(tx, id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(c.as(user, (tx) => c.signing.recall(tx, id, 1, "합성"))).rejects.toThrow();
    await expect(c.as(user, (tx) => testLink(tx, id))).rejects.toThrow();
    expect(await c.as(user, (tx) => contractViews.summary(tx, id))).toBeNull();
    const rows = await c.as(user, (tx) =>
      tx.select().from(contractRevisions).where(eq(contractRevisions.documentId, id)),
    );
    expect(rows).toEqual([]);
  }
  // 두 권한을 모두 가지면 구역별 목록에 나뉘어 나온다.
  await c.as("admin", (tx) => contractAccess.grant(tx, c.users.hrAll, "manager"));
  expect(await c.list("hrAll", "hr")).toEqual([hr]);
  expect(await c.list("hrAll", "business")).toEqual([mine, managers].sort());
});

it("작성자가 쓴 비밀유지계약을 회사와 외부인이 서명해 완료하고 관리자가 문서를 받는다", async () => {
  const c = await setup();
  const id = await c.requestedBy("lead1", { ...business, external: COMPANY } as never);
  // 회사 서명자는 권한이 없어도 자기가 서명할 계약만 본다(Z3).
  expect((await c.as("exec", (tx) => c.signing.list(tx))).rows.map((r) => r.id)).toEqual([id]);
  expect(await c.list("exec", "business")).toEqual([]);
  const token = await c.companySign(id);
  const me = { name: COMPANY.name, phone: COMPANY.phone };
  const session = await c.external.verify(token, { notice: true, ...me });
  expect((await c.external.view(session)).snapshot.system.상대방).toBe("합성스튜디오");
  await c.sign(session, id, { ...me, signature: { type: "typed", name: COMPANY.name } });
  for (const user of ["lead1", "divHead"] as const)
    expect((await c.as(user, (tx) => c.drafts.get(tx, id))).status).toBe("completed");
  const { rows } = await t.db.execute(
    sql`select area from econtract_drafts where id = ${id}::uuid`,
  );
  expect(rows).toEqual([{ area: "business" }]);
});

it("쓴 사람이 회사 서명자를 맡을 수 있고, 권한을 거두면 바로 볼 수 없지만 계약은 이어진다", async () => {
  const c = await setup();
  const id = await c.requestedBy("lead1", { ...business, companySignerId: c.users.lead1 } as never);
  expect(await c.as("lead1", (tx) => c.signing.get(tx, id))).toMatchObject({
    party: "company",
    turn: true,
  });
  const other = await c.requestedBy("lead1", business);
  await c.as("admin", (tx) => contractAccess.revoke(tx, c.users.lead1));
  expect(await c.list("lead1", "business")).toEqual([]);
  await expect(c.as("lead1", (tx) => c.drafts.get(tx, other))).rejects.toThrow();
  await expect(c.requestedBy("lead1", business)).rejects.toThrow();
  // 자기가 서명할 계약은 남고, 진행 중인 계약은 관리자가 이어받는다(Z6).
  expect((await c.as("lead1", (tx) => c.signing.list(tx))).rows.map((r) => r.id)).toEqual([id]);
  const token = await c.companySign(other);
  await c.sign(await c.enter(token), other);
  expect((await c.as("divHead", (tx) => c.drafts.get(tx, other))).status).toBe("completed");
  await c.as("divHead", (tx) => c.signing.recall(tx, id, 1, "합성 취소"));
  await expect(
    c.as("admin", (tx) => contractAccess.revoke(tx, c.users.lead1)),
  ).rejects.toMatchObject({ code: "INVALID_ROLE" });
});

it("시스템 관리자가 두 명이면 자기에게 줄 수 없고 한 명뿐이면 줄 수 있다", async () => {
  const c = await setup();
  const second = await c.run(async (tx) => {
    const { userId } = await createUser(tx, {
      email: `admin2@${c.domain}`,
      password: PASSWORD,
      mustChangePassword: false,
    });
    await assignRole(tx, userId, { role: "sysadmin" });
    return userId;
  });
  const asSecond = <T>(fn: (tx: Tx) => Promise<T>) =>
    withUser(t.db, { tenantId: c.tenantId, userId: second }, fn, { now: c.now() });
  const self = () => c.as("admin", (tx) => contractAccess.grant(tx, c.users.admin, "manager"));
  await expect(self()).rejects.toThrow("다른 시스템 관리자");
  // 직접 SQL로도 넣을 수 없다.
  await expect(
    c.as("admin", (tx) =>
      tx.insert(contractBusinessAccess).values({
        userId: c.users.admin,
        level: "manager",
        grantedBy: c.users.admin,
        grantedAt: sql`now()`,
      }),
    ),
  ).rejects.toThrow();
  await asSecond((tx) => contractAccess.grant(tx, c.users.admin, "author"));
  // 받은 뒤 스스로 올릴 수도 없다.
  await expect(self()).rejects.toThrow("다른 시스템 관리자");
  await c.as("admin", (tx) => contractAccess.revoke(tx, c.users.admin));
  await c.as("admin", (tx) => disableUser(tx, second));
  await self();
  expect((await c.as("admin", (tx) => contractAccess.of(tx, c.users.admin))).level).toBe("manager");
  const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, c.users.admin));
  expect(
    logs
      .filter((l) => l.action.startsWith("econtract.business."))
      .map((l) => l.action)
      .sort(),
  ).toEqual(["econtract.business.grant", "econtract.business.grant", "econtract.business.revoke"]);
  // 자기에게 준 것은 따로 표시하고, 대상 계정을 남긴다.
  expect(logs.filter((l) => (l.detail as { self?: boolean }).self).map((l) => l.detail)).toEqual([
    { level: "manager", before: null, email: c.email("admin"), self: true },
  ]);
  // 관리자가 아니면 주거나 볼 수 없고, 중지된 계정에는 줄 수 없다.
  for (const user of ["hrAll", "divHead", "exec"] as const) {
    await expect(
      c.as(user, (tx) => contractAccess.grant(tx, c.users.a1, "author")),
    ).rejects.toThrow();
    await expect(c.as(user, (tx) => contractAccess.of(tx, c.users.a1))).rejects.toThrow();
  }
  await expect(
    c.as("admin", (tx) => contractAccess.grant(tx, second, "author")),
  ).rejects.toMatchObject({ code: "USER_NOT_FOUND" });
  expect(await c.as("divHead", (tx) => contractAccess.mine(tx))).toBe("manager");
  expect(await c.as("a1", (tx) => contractAccess.mine(tx))).toBeNull();
});

it("서식은 구역마다 나뉘고, 업무 계약 서식은 관리자만 고친다", async () => {
  const c = await setup();
  const save = (user: Parameters<typeof c.as>[0], kind: Kind) =>
    c.as(user, (tx) =>
      c.templates.save(tx, {
        id: null,
        kind,
        expectedRevision: 1,
        name: `합성 ${kind}`,
        content: BUILTIN[kind],
      }),
    );
  await expect(save("lead1", "business-nda")).rejects.toThrow("업무 계약 관리자만");
  await expect(save("hrAll", "business-nda")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(save("divHead", "employment")).rejects.toMatchObject({ code: "NOT_FOUND" });
  const { id } = await save("divHead", "business-nda");
  const hr = await save("hrAll", "service");
  const names = async (user: Parameters<typeof c.as>[0], area: "hr" | "business") =>
    (await c.as(user, (tx) => c.templates.list(tx, area))).map((r) => r.id);
  expect(await names("lead1", "business")).toEqual([id]);
  expect(await names("hrAll", "hr")).toEqual([hr.id]);
  await expect(names("hrAll", "business")).rejects.toThrow();
  await expect(names("lead1", "hr")).rejects.toThrow();
  await expect(c.as("hrAll", (tx) => c.templates.read(tx, id))).rejects.toThrow();
  await expect(c.as("lead1", (tx) => c.templates.read(tx, hr.id))).rejects.toThrow();
  await expect(c.as("hrAll", (tx) => c.templates.read(tx, "business-nda"))).rejects.toThrow();
  await expect(c.as("lead1", (tx) => c.templates.stop(tx, id, 1))).rejects.toThrow();
  await expect(c.as("hrAll", (tx) => c.templates.stop(tx, id, 1))).rejects.toThrow();
  for (const user of ["hrAll", "a1", "admin"] as const)
    expect(
      (await c.as(user, (tx) => tx.select().from(contractTemplateVersions))).filter(
        (v) => v.templateId === id,
      ),
    ).toEqual([]);
  // 다른 구역의 서식으로는 계약도 쓸 수 없다.
  await expect(c.requestedBy("hrAll", business)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(c.requestedBy("lead1")).rejects.toMatchObject({ code: "NOT_FOUND" });
  const bulk = new ContractBulk(() => c.contractKeys);
  await expect(c.as("divHead", (tx) => bulk.sheet(tx, "business-nda"))).rejects.toMatchObject({
    code: "INPUT",
  });
  await c.as("divHead", (tx) => c.templates.stop(tx, id, 1));
});

it("직접 SQL로도 구역을 속이거나 감사 없이 권한을 주거나 직원 계약을 업무 계약으로 넣을 수 없다", async () => {
  const c = await setup();
  const mine = await c.requestedBy("lead1", business);
  const draft = (over: object) => ({
    id: crypto.randomUUID(),
    companySignerId: c.users.exec,
    template: "business-nda-v2",
    revision: 1,
    createdBy: c.users.lead1,
    ...over,
  });
  for (const [user, values] of [
    ["hrAll", draft({ createdBy: c.users.hrAll })],
    ["lead1", draft({ template: "service-v2" })],
    ["lead1", draft({ createdBy: c.users.divHead })],
    ["lead1", draft({ employeeId: c.people.a1, employeeUserId: c.users.a1 })],
  ] as const)
    await expect(c.as(user, (tx) => tx.insert(contractDrafts).values(values))).rejects.toThrow();
  for (const query of [
    sql`update econtract_drafts set template = 'service-v2' where id = ${mine}::uuid`,
    sql`update econtract_drafts set area = 'hr' where id = ${mine}::uuid`,
    sql`insert into econtract_business_access (user_id, level, granted_by) values (${c.users.lead1}::uuid, 'manager', ${c.users.lead1}::uuid)`,
  ])
    await expect(c.as("lead1", (tx) => tx.execute(query))).rejects.toThrow();
  // lead1은 자기 권한을 올리지 못한다(바뀐 행이 없다).
  await c.as("lead1", (tx) =>
    tx.execute(sql`update econtract_business_access set level = 'manager'`),
  );
  expect(await c.as("lead1", (tx) => contractAccess.mine(tx))).toBe("author");
  await expect(
    c.as("admin", (tx) =>
      tx.insert(contractBusinessAccess).values({
        userId: c.users.a1,
        level: "author",
        grantedBy: c.users.admin,
        grantedAt: sql`now()`,
      }),
    ),
  ).rejects.toThrow();
  await expect(c.as("admin", (tx) => tx.delete(contractBusinessAccess))).rejects.toThrow();
  expect(await c.as("lead1", (tx) => tx.select().from(contractTemplates))).toEqual([]);
  // 다른 고객사의 권한은 통하지 않는다.
  const other = await setup();
  expect(await other.list("divHead", "business")).toEqual([]);
  await expect(other.as("divHead", (tx) => other.drafts.get(tx, mine))).rejects.toThrow();
  // HR 역할을 잃어도 업무 계약 권한은 따로 남는다.
  await c.as("admin", (tx) => contractAccess.grant(tx, c.users.hrAll, "author"));
  await c.as("admin", (tx) => removeRole(tx, c.users.hrAll, "hr"));
  expect(await c.as("hrAll", (tx) => contractAccess.mine(tx))).toBe("author");
  await expect(c.as("hrAll", (tx) => c.templates.list(tx, "hr"))).rejects.toThrow();
});

it("기본 초안은 서식 규칙을 지키고 업무 계약은 모두 외부인과 맺는다", () => {
  const kinds = (Object.keys(KINDS) as Kind[]).filter(
    (kind) => areaOf(kind) === "business" && kind !== UPLOAD_KIND,
  );
  expect(kinds).toHaveLength(3);
  for (const kind of kinds) {
    expect(parseContent(kind, BUILTIN[kind])).toEqual(BUILTIN[kind]);
    expect(isExternalKind(kind)).toBe(true);
  }
  expect(PERSON.type).toBe("person");
});
