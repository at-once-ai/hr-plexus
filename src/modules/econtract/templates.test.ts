import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Tx } from "@/db/client";
import { createUser, disableUser, recordAudit } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { EMPLOYMENT, legacySnapshot, syntheticContent } from "@/test/econtract-fixture";
import { subscribeForTest } from "@/test/subscription-fixture";
import { ContractDrafts, ContractTemplates, contractViews } from ".";
import { BUILTIN } from "./builtin";
import type { Content } from "./content";
import { seal } from "./crypto";
import {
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
const keys = { active: "synthetic", keys: new Map([["synthetic", randomBytes(32)]]) };
const templates = new ContractTemplates(() => keys);
const drafts = new ContractDrafts(() => keys);
const worded = (text: string): Content => {
  const content = structuredClone(BUILTIN.employment);
  content.clauses[0].text += text;
  return content;
};
async function fresh() {
  const c = await setupAuthCompany(t.db);
  await subscribeForTest(t.db, c.tenantId, ["econtract"]);
  const parties = {
    employeeId: c.people.a1,
    employeeUserId: c.users.a1,
    companySignerId: c.users.exec,
  };
  const save = (tx: Tx, over: object = {}) =>
    templates.save(tx, {
      id: null,
      kind: "employment",
      expectedRevision: 1,
      name: "합성 근로계약서",
      content: worded(" 첫 문구"),
      ...over,
    });
  return { ...c, parties, save };
}
type Company = Awaited<ReturnType<typeof fresh>>;
const text = async (c: Company, id: string) =>
  (await c.as("hrAll", (tx) => drafts.get(tx, id))).snapshot.content.clauses[0].text;

it("전사 HR이 기본 서식을 고쳐 저장하고, 고쳐도 이미 만든 계약은 바뀌지 않는다", async () => {
  const c = await fresh();
  const { id } = await c.as("hrAll", (tx) => c.save(tx));
  // 지정 범위 HR은 보고 쓸 수 있다.
  expect(await c.as("hrSales", (tx) => templates.list(tx))).toEqual([
    { id, kind: "employment", revision: 1, name: "합성 근로계약서" },
  ]);
  const ref = { id, kind: "employment", revision: 1 };
  const made = await c.as("hrSales", (tx) =>
    drafts.create(tx, { ...c.parties, template: ref, content: syntheticContent() }),
  );
  await c.as("hrAll", (tx) =>
    c.save(tx, { id, expectedRevision: 1, name: "새 이름", content: worded(" 둘째 문구") }),
  );
  expect(await text(c, made.id)).toContain("첫 문구");
  // 계약을 고쳐도 만들 때의 본문을 유지한다.
  await c.as("hrAll", (tx) =>
    drafts.revise(tx, made.id, 1, syntheticContent({ "근무 장소": "둘째 사업장" })),
  );
  const revised = await c.as("hrAll", (tx) => drafts.get(tx, made.id));
  expect(revised.snapshot.content.clauses[0].text).toContain("첫 문구");
  expect(revised.snapshot.template).toEqual({ id, name: "합성 근로계약서", revision: 1 });
  expect(revised.snapshot.system).toMatchObject({ "직원 이름": "나영업", "회사 서명자": "차대표" });
  expect((await c.as("hrAll", (tx) => templates.read(tx, id))).content.clauses[0].text).toContain(
    "둘째 문구",
  );
  // 화면에서 보던 판이 바뀌었으면 계약을 만들거나 덮어쓰지 않는다.
  await expect(
    c.as("hrAll", (tx) =>
      drafts.create(tx, { ...c.parties, template: ref, content: syntheticContent() }),
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    c.as("hrAll", (tx) => c.save(tx, { id, expectedRevision: 1 })),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const stored = await t.db
    .select()
    .from(contractTemplateVersions)
    .where(eq(contractTemplateVersions.templateId, id));
  expect(stored).toHaveLength(2);
  expect(JSON.stringify(stored)).not.toContain("문구");
});

it("지정 범위 HR·다른 역할·다른 회사는 서식을 고치거나 볼 수 없다", async () => {
  const c = await fresh(),
    other = await fresh();
  const { id } = await c.as("hrAll", (tx) => c.save(tx));
  await expect(c.as("hrSales", (tx) => c.save(tx))).rejects.toThrow("전사 범위 HR");
  await expect(c.as("hrSales", (tx) => templates.stop(tx, id, 1))).rejects.toThrow("전사 범위 HR");
  for (const role of ["a1", "exec", "admin", "lead1"] as const) {
    await expect(c.as(role, (tx) => templates.list(tx))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await c.as(role, (tx) => tx.select().from(contractTemplateVersions))).toEqual([]);
  }
  expect(await other.as("hrAll", (tx) => templates.list(tx))).toEqual([]);
  const acts1: ((tx: Tx) => Promise<unknown>)[] = [
    (tx: Tx) => templates.read(tx, id),
    (tx: Tx) => templates.stop(tx, id, 1),
    (tx: Tx) => other.save(tx, { id }),
    (tx: Tx) =>
      drafts.create(tx, {
        ...other.parties,
        template: { id, kind: "employment", revision: 1 },
        content: syntheticContent(),
      }),
  ];
  for (const act of acts1)
    await expect(other.as("hrAll", act)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("중지한 서식은 목록과 새 계약에서 빠지고 되살리거나 고칠 수 없다", async () => {
  const c = await fresh();
  const { id } = await c.as("hrAll", (tx) => c.save(tx));
  const ref = { id, kind: "employment", revision: 1 };
  const made = await c.as("hrAll", (tx) =>
    drafts.create(tx, { ...c.parties, template: ref, content: syntheticContent() }),
  );
  await expect(c.as("hrAll", (tx) => templates.stop(tx, id, 2))).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await c.as("hrAll", (tx) => templates.stop(tx, id, 1));
  expect(await c.as("hrAll", (tx) => templates.list(tx))).toEqual([]);
  const acts2: ((tx: Tx) => Promise<unknown>)[] = [
    (tx: Tx) => templates.read(tx, id),
    (tx: Tx) => templates.stop(tx, id, 1),
    (tx: Tx) => c.save(tx, { id }),
    (tx: Tx) => drafts.create(tx, { ...c.parties, template: ref, content: syntheticContent() }),
  ];
  for (const act of acts2)
    await expect(c.as("hrAll", act)).rejects.toMatchObject({ code: "CONFLICT" });
  // 이미 만든 계약은 그대로 고치고 요청할 수 있다.
  await c.as("hrAll", (tx) => drafts.revise(tx, made.id, 1, syntheticContent()));
  await c.as("hrAll", (tx) => drafts.request(tx, made.id, 2, 7));
  const actions = (await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, id))).map(
    (row) => [row.action, row.detail],
  );
  expect(actions).toEqual([
    ["econtract.template.create", { revision: 1 }],
    ["econtract.template.stop", { revision: 1 }],
  ]);
});

it("직접 SQL로도 감사나 새 판 없이 서식을 만들거나 바꾸거나 되살릴 수 없다", async () => {
  const c = await fresh();
  const { id } = await c.as("hrAll", (tx) => c.save(tx));
  const [version] = await t.db
    .select()
    .from(contractTemplateVersions)
    .where(eq(contractTemplateVersions.templateId, id));
  const audit = (tx: Tx, action: string, revision: number) =>
    recordAudit(tx, {
      action,
      targetType: "econtract_template",
      targetId: id,
      detail: { revision },
    });
  const update = (tx: Tx, values: object) =>
    tx.update(contractTemplates).set(values).where(eq(contractTemplates.id, id));
  const add = (tx: Tx, over: object = {}) =>
    tx.insert(contractTemplateVersions).values({
      templateId: id,
      revision: 2,
      name: "직접",
      sealed: version.sealed,
      createdBy: c.users.hrAll,
      ...over,
    });
  const attempts: [string, (tx: Tx) => Promise<unknown>, string?][] = [
    ["감사 없는 중지", (tx) => update(tx, { status: "stopped" }), "template audit required"],
    [
      "새 판 없는 판 올림",
      async (tx) => {
        await audit(tx, "econtract.template.revise", 2);
        await update(tx, { revision: 2 });
      },
      "econtract_template_current",
    ],
    [
      "포인터 없는 새 판",
      async (tx) => {
        await add(tx);
        await audit(tx, "econtract.template.revise", 2);
      },
      "pointer and audit required",
    ],
    [
      "감사 없는 새 판",
      async (tx) => {
        await add(tx);
        await update(tx, { revision: 2 });
      },
      "audit required",
    ],
    ["판 건너뛰기", (tx) => add(tx, { revision: 3 }), "row-level security"],
    ["다른 사람 이름", (tx) => add(tx, { createdBy: c.users.hrSales }), "row-level security"],
    ["꾸민 시각", (tx) => add(tx, { createdAt: new Date(0) }), "row-level security"],
    [
      "판 고치기",
      (tx) => tx.update(contractTemplateVersions).set({ name: "변조" }),
      "permission denied",
    ],
    ["판 지우기", (tx) => tx.delete(contractTemplateVersions), "permission denied"],
    ["종류 바꾸기", (tx) => update(tx, { kind: "fixed-term" }), "permission denied"],
  ];
  for (const [name, work, reason] of attempts) {
    const error = await c.as("hrAll", work).then(
      () => null,
      (e: Error & { cause?: Error }) => e,
    );
    expect(`${error?.message} ${error?.cause?.message}`, name).toContain(reason);
  }
  await expect(
    c.as("hrSales", async (tx) => {
      await add(tx, { createdBy: c.users.hrSales });
      await audit(tx, "econtract.template.revise", 2);
      await update(tx, { revision: 2 });
    }),
  ).rejects.toMatchObject({ cause: { code: "42501" } });
  // 판·감사·포인터를 모두 갖추면 같은 방법으로 저장된다.
  await c.as("hrAll", async (tx) => {
    await add(tx);
    await audit(tx, "econtract.template.revise", 2);
    await update(tx, { revision: 2 });
  });
  await c.as("hrAll", (tx) => templates.stop(tx, id, 2));
  await expect(
    c.as("hrAll", async (tx) => {
      await audit(tx, "econtract.template.revise", 1);
      await update(tx, { status: "active" });
    }),
  ).rejects.toThrow();
  expect(await t.db.select().from(contractTemplates).where(eq(contractTemplates.id, id))).toEqual([
    expect.objectContaining({ revision: 2, status: "stopped" }),
  ]);
});

it("사원과 연결되지 않은 회사 서명자는 이메일 전체로 찾고 이름을 적어야 한다", async () => {
  const c = await fresh();
  const email = `owner@${c.domain}`;
  const { userId } = await c.run((tx) =>
    createUser(tx, { email, password: "test-pass-1234", mustChangePassword: false }),
  );
  const find = (query: string) => c.as("hrSales", (tx) => contractViews.signers(tx, query));
  // 이메일 일부로는 찾을 수 없고 결과에 이메일을 싣지 않는다.
  expect((await find("owner")).rows).toEqual([]);
  expect((await find(`${email}x`)).rows).toEqual([]);
  expect((await find(` ${email.toUpperCase()} `)).rows).toEqual([
    { userId, name: null, empNo: null },
  ]);
  // 사원과 연결된 계정은 이메일로 찾을 수 없다.
  expect((await find(c.email("exec"))).rows).toEqual([]);
  const make = (companySignerId: string, companySignerName?: unknown) =>
    c.as("hrAll", (tx) =>
      drafts.create(tx, {
        ...c.parties,
        companySignerId,
        companySignerName,
        template: EMPLOYMENT,
        content: syntheticContent(),
      }),
    );
  for (const name of [undefined, null, " ", "가".repeat(81), "이름\n둘째 줄"])
    await expect(make(userId, name)).rejects.toThrow("회사 서명자의 이름");
  const { id } = await make(userId, " 오대표 ");
  const made = await c.as("hrAll", (tx) => drafts.get(tx, id));
  expect(made.snapshot.system["회사 서명자"]).toBe("오대표");
  expect(made.summary).toMatchObject({ signerName: "오대표", signerEmpNo: null, partiesOk: true });
  // 사원과 연결된 서명자는 등록된 이름만 쓴다.
  const linked = await make(c.users.exec, "다른 이름");
  const got = await c.as("hrAll", (tx) => drafts.get(tx, linked.id));
  expect(got.snapshot.system["회사 서명자"]).toBe("차대표");
  await c.as("admin", (tx) => disableUser(tx, userId));
  await expect(c.as("hrAll", (tx) => drafts.request(tx, id, 1, 7))).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

it("직접 SQL로도 서명자 이름을 빼거나 등록된 이름 대신 다른 이름을 넣을 수 없다", async () => {
  const c = await fresh();
  const { userId } = await c.run((tx) =>
    createUser(tx, {
      email: `owner@${c.domain}`,
      password: "test-pass-1234",
      mustChangePassword: false,
    }),
  );
  const add = (companySignerId: string, companySignerName: string | null, legacy = false) => {
    const id = crypto.randomUUID();
    return c
      .as("hrAll", async (tx) => {
        await tx.insert(contractDrafts).values({
          id,
          ...c.parties,
          companySignerId,
          companySignerName,
          template: legacy ? "employment-v1" : "employment-v2",
          revision: 1,
          createdBy: c.users.hrAll,
        });
        await tx.insert(contractRevisions).values({
          documentId: id,
          revision: 1,
          sealed: seal(legacySnapshot(), { tenant: c.tenantId, document: id, revision: 1 }, keys),
          createdBy: c.users.hrAll,
        });
        await recordAudit(tx, {
          action: "econtract.create",
          targetType: "econtract",
          targetId: id,
          detail: { revision: 1 },
        });
      })
      .then(() => id);
  };
  const refused = {
    cause: { message: expect.stringContaining("Contract signer name mismatch") },
  };
  await expect(add(userId, null)).rejects.toMatchObject(refused);
  await expect(add(c.users.exec, "다른 이름")).rejects.toMatchObject(refused);
  // 같은 방법으로 값만 맞으면 저장된다.
  const id = await add(userId, "오대표");
  // 이름이 없던 시절의 초안을 흉내 낸다. 이름 없이는 요청할 수 없다.
  await t.db.execute(sql`alter table econtract_drafts disable trigger user`);
  await t.db
    .update(contractDrafts)
    .set({ companySignerName: null })
    .where(eq(contractDrafts.id, id));
  await t.db.execute(sql`alter table econtract_drafts enable trigger user`);
  await expect(c.as("hrAll", (tx) => drafts.request(tx, id, 1, 7))).rejects.toThrow(
    "이름이 없는 예전 초안",
  );
});

it("가장 큰 서식과 값을 함께 저장해도 암호화 한도를 넘지 않는다", async () => {
  const c = await fresh();
  const content = structuredClone(BUILTIN.employment);
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  for (const clause of content.clauses)
    clause.text += "가".repeat(Math.min(2000, Math.floor((39_900 - bytes(content)) / 3)));
  expect(bytes(content)).toBeGreaterThan(39_800);
  const { id } = await c.as("hrAll", (tx) => c.save(tx, { content }));
  const long = "가".repeat(2000);
  const filled = syntheticContent({ "담당 업무": long, "임금 구성과 계산 방법": long, 특약: long });
  const room = Math.floor((19_990 - bytes(filled.values)) / 3);
  filled.values["근무 장소"] = "가".repeat(Math.min(200, room));
  expect(bytes(filled.values)).toBeGreaterThan(18_000);
  await c.as("hrAll", (tx) =>
    drafts.create(tx, {
      ...c.parties,
      template: { id, kind: "employment", revision: 1 },
      content: filled,
    }),
  );
});

it("예전 형식의 초안을 읽고, 직함을 채워 새 판으로 이어 쓴다", async () => {
  const c = await fresh();
  const id = crypto.randomUUID();
  await c.as("hrAll", async (tx) => {
    await tx.insert(contractDrafts).values({
      id,
      ...c.parties,
      template: "employment-v1",
      revision: 1,
      createdBy: c.users.hrAll,
    });
    await tx.insert(contractRevisions).values({
      documentId: id,
      revision: 1,
      sealed: seal(legacySnapshot(), { tenant: c.tenantId, document: id, revision: 1 }, keys),
      createdBy: c.users.hrAll,
    });
    await recordAudit(tx, {
      action: "econtract.create",
      targetType: "econtract",
      targetId: id,
      detail: { revision: 1 },
    });
  });
  const old = await c.as("hrAll", (tx) => drafts.get(tx, id));
  expect(old.missing).toEqual(["회사 서명자 직함"]);
  const values = { ...old.snapshot.values, "회사 서명자 직함": "대표이사" };
  await c.as("hrAll", (tx) => drafts.revise(tx, id, 1, { values, confirmed: true }));
  await c.as("hrAll", (tx) => drafts.request(tx, id, 2, 7));
  // 이전 판의 저장 내용은 그대로다.
  const first = await c.as("hrAll", (tx) => drafts.get(tx, id, 1));
  expect(first.snapshot).toEqual(old.snapshot);
});
