import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { Tx } from "@/db/client";
import { disableUser, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { contractLinkEmail } from "@/modules/email/templates";
import { createTestDb } from "@/test/db";
import { syntheticContent } from "@/test/econtract-fixture";
import { COMPANY, freelanceContent, PERSON, setupExternal, tokenOf } from "@/test/external-fixture";
import { ContractBulk, ContractDocuments, contractViews, testLink } from ".";
import { BUILTIN } from "./builtin";
import { parseContent } from "./content";
import { parseExternal, sameIdentity } from "./external-party";
import { contractDrafts, contractRevisions, contractSignatures } from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
afterEach(() => vi.unstubAllEnvs());
type Ctx = Awaited<ReturnType<typeof setupExternal>>;
const statusOf = async (id: string) =>
  (await t.db.select().from(contractDrafts).where(eq(contractDrafts.id, id)))[0].status;
const links = async (id: string) =>
  (await t.db.execute(sql`select * from econtract_links where document_id = ${id}::uuid`)).rows as {
    failures: number;
    token_hash: string;
    session_hash: string | null;
  }[];
async function sent(c: Ctx) {
  const id = await c.requestedBy();
  const token = await c.companySign(id);
  return { id, token };
}

it("외부인이 메일 링크와 본인 확인으로 계약서를 보고 서명하고 완료 PDF를 받는다", async () => {
  const c = await setupExternal(t.db);
  const id = await c.requestedBy();
  // 회사가 서명하기 전에는 링크가 없다.
  await c.notify("hrAll", id);
  expect(c.sent.map((m) => m.to)).toEqual([c.email("exec")]);
  expect(await links(id)).toEqual([]);
  const received = await c.as("exec", (tx) => c.signing.list(tx));
  expect(received.rows[0]).toMatchObject({ employeeName: "외주연", external: true });
  const token = await c.companySign(id);
  expect(c.sent.at(-1)?.to).toBe(PERSON.email);
  expect(JSON.stringify(c.sent)).not.toMatch(/외주연|7000000|7,000,000|합성 디자인|01012345678/);

  // 본인 확인 전에는 회사명과 서식 이름만 나온다.
  expect(await c.external.open(token)).toEqual({
    company: "회사",
    template: "프리랜서(업무위탁) 계약서",
    available: true,
  });
  await expect(c.external.view(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(c.enter(token, { notice: false })).rejects.toMatchObject({ code: "INPUT" });
  const session = await c.enter(token);
  const view = await c.external.view(session);
  expect(view).toMatchObject({ id, turn: true, party: "employee", name: "외주연", document: null });
  expect(view.snapshot.system).toMatchObject({ 상대방: "외주연", "상대방 구분": "개인" });
  expect(view.snapshot.values["계약 대금"]).toBe("7000000");
  // 저장된 링크와 인증 값은 해시다.
  expect(JSON.stringify(await links(id))).not.toMatch(new RegExp(`${token}|${session}`));

  await expect(c.sign(session, id, { consent: false })).rejects.toMatchObject({ code: "INPUT" });
  await expect(
    c.sign(session, id, { signature: { type: "typed", name: "다른이" } }),
  ).rejects.toMatchObject({ code: "INPUT" });
  await expect(c.sign(session, id, { phone: "010-0000-0000" })).rejects.toThrow("4번 더");
  expect(await statusOf(id)).toBe("company_signed");
  c.sent.length = 0;
  expect(await c.sign(session, id)).toEqual({ completed: true, mail: "mocked" });
  expect(await statusOf(id)).toBe("completed");
  expect(c.sent.map((m) => m.to)).toEqual([c.email("exec"), PERSON.email]);
  expect(c.sent.map((m) => m.attachments?.[0].name)).toEqual(
    Array(2).fill(expect.stringMatching(/^EC-\d{8}-[A-Z2-9]{8}\.pdf$/)),
  );
  // 완료 메일의 새 링크가 생겨도 지금 화면은 이어지고, 앞 링크는 못 쓴다.
  const { copy, number } = await c.external.download(session, id);
  expect(Buffer.from(copy.subarray(0, 5)).toString()).toBe("%PDF-");
  await expect(c.external.open(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(c.sign(session, id)).rejects.toMatchObject({ code: "CONFLICT" });

  const [signature] = (await t.db.select().from(contractSignatures)).filter(
    (s) => s.documentId === id && s.party === "employee",
  );
  expect(signature.signerId).toBeNull();
  const [round] = await c.as("hrAll", (tx) => c.signing.rounds(tx, id));
  expect(round.signatures[1]).toMatchObject({
    name: "외주연",
    checks: { password: false, link: true, secondFactor: false },
  });
  const documents = new ContractDocuments(() => c.contractKeys);
  expect((await c.as("hrAll", (tx) => documents.info(tx, id)))?.number).toBe(number);
  const history = await c.as("hrAll", (tx) => documents.history(tx, id));
  expect(history.downloads.map((d) => d.email)).toEqual(["계약 상대방(외부인)"]);
  const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, id));
  const outside = logs.filter((l) => !l.actorUserId).map((l) => l.action);
  for (const action of [
    "econtract.external.verify",
    "econtract.external.view",
    "econtract.sign",
    "econtract.document.create",
    "econtract.document.download",
  ])
    expect(outside).toContain(action);
  expect(JSON.stringify(logs)).not.toMatch(/외주연|1234-?5678|outside@/);
});

it("본인 확인을 5번 틀리면 링크가 잠기고 열린 화면도 끝나며, 다시 보내면 풀린다", async () => {
  const c = await setupExternal(t.db);
  const { id, token } = await sent(c);
  const session = await c.enter(token);
  for (const left of ["4번 더", "3번 더", "2번 더", "1번 더", "잠갔습니다"])
    await expect(c.enter(token, { name: "아무개" })).rejects.toThrow(left);
  for (const act of [() => c.enter(token), () => c.external.open(token)])
    await expect(act()).rejects.toThrow("잠갔습니다");
  await expect(c.external.view(session)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await c.as("hrAll", (tx) => contractViews.link(tx, id))).toMatchObject({ locked: true });
  await t.db.execute(
    sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
  );
  await c.notify("hrAll", id, true);
  const next = tokenOf(c.sent.at(-1));
  expect(next).not.toBe(token);
  await expect(c.external.open(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await c.external.view(await c.enter(next))).toMatchObject({ id });
  // 맞으면 틀린 횟수가 사라진다.
  await expect(c.enter(next, { phone: "1" })).rejects.toThrow("4번 더");
  await c.enter(next);
  expect((await links(id))[0].failures).toBe(0);
});

it("다른 창에서 다른 계약을 열면 앞 화면으로는 서명·거절·내려받기를 할 수 없다", async () => {
  const c = await setupExternal(t.db);
  const first = await sent(c);
  const second = await sent(c);
  await c.enter(first.token);
  // 브라우저의 쿠키는 나중에 연 계약의 것으로 바뀐다.
  const session = await c.enter(second.token);
  for (const act of [
    () => c.sign(session, first.id),
    () => c.sign(session, "", { phone: "1" }),
    () => c.external.decline(session, first.id, 1, "합성"),
    () => c.external.decline(session, undefined, 1, "합성"),
    () => c.external.download(session, first.id),
  ])
    await expect(act()).rejects.toThrow("다른 창에서");
  expect([await statusOf(first.id), await statusOf(second.id)]).toEqual([
    "company_signed",
    "company_signed",
  ]);
  expect((await links(second.id))[0].failures).toBe(0);
  expect(await c.sign(session, second.id)).toMatchObject({ completed: true });
  // 완료 뒤 잠긴 링크는 회사 쪽 메일만 실패했어도 외부인에게 새로 보낸다.
  const final = tokenOf(c.sent.at(-1));
  for (let i = 0; i < 5; i++) await expect(c.enter(final, { phone: "1" })).rejects.toThrow();
  await t.db.execute(sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes',
    status = case when party = 'company' then 'failed' else status end where document_id = ${second.id}::uuid`);
  c.sent.length = 0;
  await c.notify("hrAll", second.id, true);
  expect(c.sent.map((m) => m.to)).toEqual([c.email("exec"), PERSON.email]);
  await c.enter(tokenOf(c.sent.at(-1)));
});

it("구독이 끝나거나 고객사를 보관하면 외부인도 들어올 수 없다", async () => {
  const c = await setupExternal(t.db);
  const { token } = await sent(c);
  const session = await c.enter(token);
  await t.db.execute(sql`update module_subscriptions set end_date = '2026-10-29', start_date = '2026-10-01'
    where tenant_id = ${c.tenantId}::uuid and module = 'econtract'`);
  await expect(c.external.open(token)).rejects.toThrow();
  await expect(c.external.view(session)).rejects.toThrow();
  await t.db.execute(sql`update module_subscriptions set end_date = null
    where tenant_id = ${c.tenantId}::uuid and module = 'econtract'`);
  await c.external.view(session);
  await t.db.execute(sql`update tenants set archived_at = now() where id = ${c.tenantId}::uuid`);
  await expect(c.external.open(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(c.external.view(session)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("인증은 30분 뒤 끝나고, 새로 인증하면 앞 화면은 끝나며, 닫으면 바로 끝난다", async () => {
  const c = await setupExternal(t.db);
  const { token } = await sent(c);
  const first = await c.enter(token);
  const second = await c.enter(token);
  await expect(c.external.view(first)).rejects.toMatchObject({ code: "NOT_FOUND" });
  c.advance(29 * 60);
  expect((await c.external.view(second)).turn).toBe(true);
  c.advance(60);
  await expect(c.external.view(second)).rejects.toMatchObject({ code: "NOT_FOUND" });
  const third = await c.enter(token);
  await c.external.leave(third);
  await expect(c.external.view(third)).rejects.toMatchObject({ code: "NOT_FOUND" });
  for (const bad of ["", "x", null, undefined, 1, `${token}a`, "A".repeat(43)]) {
    await expect(c.external.open(bad)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(c.external.view(bad)).rejects.toMatchObject({ code: "NOT_FOUND" });
  }
});

it("기한이 지나거나 취소·거절되면 링크가 끝나고, 완료 뒤에는 30일 동안만 열린다", async () => {
  const c = await setupExternal(t.db);
  const late = await sent(c);
  const session = await c.enter(late.token);
  await c.as("hrAll", (tx) => c.signing.recall(tx, late.id, 1, "합성 취소"));
  await expect(c.external.view(session)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(c.external.open(late.token)).rejects.toMatchObject({ code: "NOT_FOUND" });

  const declined = await sent(c);
  const other = await c.enter(declined.token);
  await expect(c.external.decline(other, declined.id, 1, " ")).rejects.toMatchObject({
    code: "INPUT",
  });
  await c.external.decline(other, declined.id, 1, "금액이 다릅니다");
  expect(await statusOf(declined.id)).toBe("declined");
  const [round] = await c.as("hrAll", (tx) => c.signing.rounds(tx, declined.id));
  expect(round.closure).toMatchObject({ kind: "declined", reason: "금액이 다릅니다" });
  await expect(c.external.view(other)).rejects.toMatchObject({ code: "NOT_FOUND" });

  const done = await sent(c);
  await c.sign(await c.enter(done.token), done.id);
  const final = tokenOf(c.sent.at(-1));
  // 서명 시각은 DB 시각이라 완료한 날을 시험 날짜에 맞춘다.
  await t.db.execute(sql`update econtract_signatures set signed_at = ${c.now().toISOString()}::timestamptz
    where document_id = ${done.id}::uuid`);
  c.advance(30 * 86400);
  await c.external.download(await c.enter(final), done.id);
  c.advance(86400);
  await expect(c.external.open(final)).rejects.toMatchObject({ code: "NOT_FOUND" });

  const expired = await sent(c);
  c.advance(8 * 86400);
  await expect(c.external.open(expired.token)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("외부 계약은 전사 HR 전체와 작성자만 보고, 다른 역할과 범위 HR은 볼 수 없다", async () => {
  const c = await setupExternal(t.db);
  const mine = await c.requestedBy("hrSales");
  const theirs = await c.requestedBy("hrAll");
  const seen = async (user: Parameters<typeof c.as>[0]) =>
    (await c.as(user, (tx) => contractViews.list(tx, {}))).rows.map((r) => r.id).sort();
  expect(await seen("hrAll")).toEqual([mine, theirs].sort());
  expect(await seen("hrSales")).toEqual([mine]);
  expect(await seen("lead2")).toEqual([]);
  expect(
    (await c.as("hrAll", (tx) => contractViews.list(tx, { query: "외주" }))).rows,
  ).toHaveLength(2);
  for (const user of ["lead2", "admin", "a1", "exec"] as const) {
    await expect(c.as(user, (tx) => c.drafts.get(tx, mine))).rejects.toThrow();
    expect(await c.as(user, (tx) => tx.select().from(contractRevisions))).toEqual([]);
  }
  await expect(c.as("hrSales", (tx) => c.signing.recall(tx, theirs, 1, "합성"))).rejects.toThrow();
  await expect(c.as("lead2", (tx) => c.signing.recall(tx, mine, 1, "합성"))).rejects.toThrow();
  const other = await setupExternal(t.db);
  await expect(other.as("hrAll", (tx) => other.drafts.get(tx, mine))).rejects.toThrow();
  await c.as("hrSales", (tx) => c.signing.recall(tx, mine, 1, "합성"));
  // 끝난 요청은 상대방 정보를 고쳐 새 판으로 다시 요청한다(W8).
  await c.as("hrSales", (tx) =>
    c.drafts.revise(tx, mine, 1, freelanceContent(), null, { ...PERSON, phone: "01055556666" }),
  );
  await c.as("hrSales", (tx) => c.drafts.request(tx, mine, 2, 7));
  const token = await c.companySign(mine, 2);
  await expect(c.enter(token)).rejects.toThrow("4번 더");
  const session = await c.enter(token, { phone: "010 5555 6666" });
  expect((await c.external.view(session)).revision).toBe(2);
});

it("상대와 서식이 맞아야 만들 수 있고, 법인 정보는 계약서에 들어간다", async () => {
  const c = await setupExternal(t.db);
  const create = (over: object) =>
    c.as("hrAll", (tx) => c.drafts.create(tx, { ...c.outside, ...over }));
  const { id } = await create({ external: COMPANY });
  const draft = await c.as("hrAll", (tx) => c.drafts.get(tx, id));
  expect(draft.snapshot.system).toMatchObject({
    상대방: "합성스튜디오",
    "상대방 구분": "사업자등록번호 123-45-67890, 대표자 대표합",
    "상대방 서명자": "담당합",
  });
  expect(draft.summary).toMatchObject({ employeeName: "합성스튜디오 (담당합)", empNo: null });
  const stored = await t.db
    .select()
    .from(contractRevisions)
    .where(eq(contractRevisions.documentId, id));
  expect(JSON.stringify(stored)).not.toMatch(/1234567890|studio@|01098765432/);
  await expect(
    create({ external: undefined, employeeId: c.people.a1, employeeUserId: c.users.a1 }),
  ).rejects.toMatchObject({ code: "INPUT" });
  await expect(create({ employeeId: c.people.a1, employeeUserId: c.users.a1 })).rejects.toThrow();
  await expect(create({ template: c.parties.template })).rejects.toMatchObject({ code: "INPUT" });
  await expect(create({ external: undefined })).rejects.toThrow();
  const executive = { template: { id: null, kind: "executive", revision: 1 }, content: null };
  await expect(create({ ...executive, external: COMPANY })).rejects.toThrow("개인과만");
  const internal = await c.requested();
  await c.as("hrAll", (tx) => c.signing.recall(tx, internal, 1, "합성"));
  await expect(
    c.as("hrAll", (tx) => c.drafts.revise(tx, internal, 1, syntheticContent(), null, PERSON)),
  ).rejects.toThrow();
  const bulk = new ContractBulk(() => c.contractKeys);
  await expect(c.as("hrAll", (tx) => bulk.sheet(tx, "freelance"))).rejects.toMatchObject({
    code: "INPUT",
  });
});

it("입력 형식을 확인하고 기본 초안은 서식 규칙을 지킨다", () => {
  expect(parseExternal(PERSON)).toEqual({ ...PERSON, phone: "01012345678" });
  for (const over of [
    { type: "other" },
    { name: " " },
    { name: "가\n나" },
    { email: "a@b" },
    { email: "a@b.c, d@e.f" },
    { email: "a@b.c\r\nBcc: x@y.z" },
    { phone: "02-123-4567" },
    { phone: null },
  ])
    expect(() => parseExternal({ ...PERSON, ...over }), JSON.stringify(over)).toThrow();
  expect(() => parseExternal({ ...COMPANY, bizNo: "123" })).toThrow("10자리");
  const external = parseExternal(PERSON);
  expect(sameIdentity(external, { name: "외 주연", phone: "010.1234.5678" })).toBe(true);
  for (const phone of ["+82 10-1234-5678", "+82 010-1234-5678"])
    expect(sameIdentity(external, { name: "외주연", phone })).toBe(true);
  expect(sameIdentity(external, { name: "외주연", phone: "" })).toBe(false);
  for (const kind of ["freelance", "service"] as const)
    expect(parseContent(kind, BUILTIN[kind]).clauses).toHaveLength(BUILTIN[kind].clauses.length);
});

it("시험용 링크는 관리하는 HR이 시험 환경에서만 만들고, 운영에서는 외부인도 인증할 수 없다", async () => {
  const c = await setupExternal(t.db);
  const { id, token } = await sent(c);
  for (const user of ["exec", "admin", "a1", "hrSales"] as const)
    await expect(c.as(user, (tx) => testLink(tx, id))).rejects.toThrow();
  const { path } = await c.as("hrAll", (tx) => testLink(tx, id));
  await expect(c.external.open(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
  const fresh = path.replace("/sign#token=", "");
  expect((await c.external.open(fresh)).available).toBe(true);
  vi.stubEnv("NODE_ENV", "production");
  await expect(c.as("hrAll", (tx) => testLink(tx, id))).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await c.external.open(fresh)).available).toBe(false);
  await expect(c.enter(fresh)).rejects.toMatchObject({ code: "CONFLICT" });
  vi.unstubAllEnvs();
  const mail = contractLinkEmail("a@synthetic.test", {
    id: "x",
    kind: "turn",
    company: "합성",
    link: "T",
  });
  expect(mail.text).toContain("/sign#token=T");
});

it("직접 SQL로도 링크를 읽거나, 인증 없이 들어가거나, 다른 계약에 서명할 수 없다", async () => {
  const c = await setupExternal(t.db);
  const { id, token } = await sent(c);
  const internal = await c.requested();
  const session = await c.enter(token);
  const [link] = await links(id);
  const system = <T>(fn: (tx: Tx) => Promise<T>) =>
    withContext(t.db, c.tenantId, { kind: "system" }, fn, { now: c.now() });
  for (const query of [
    sql`select token_hash from econtract_links`,
    sql`update econtract_links set failures = 0`,
    sql`select app_econtract_external()`,
    sql`select app_econtract_link_alive(${id}::uuid, 1)`,
  ]) {
    await expect(c.as("hrAll", (tx) => tx.execute(query))).rejects.toThrow();
    await expect(system((tx) => tx.execute(query))).rejects.toThrow();
  }
  const enter = (hash: string) =>
    sql`select * from app_econtract_enter(${hash}, ${c.now().toISOString()}::timestamptz)`;
  // 로그인한 사용자는 외부인으로 들어갈 수 없고, 링크 해시만으로도 들어갈 수 없다.
  expect((await c.as("hrAll", (tx) => tx.execute(enter(link.session_hash ?? "")))).rows).toEqual(
    [],
  );
  expect((await system((tx) => tx.execute(enter(link.token_hash)))).rows).toEqual([]);
  const sealed = JSON.stringify({ keyVersion: "x", nonce: "", tag: "", ciphertext: "" });
  await system(async (tx) => {
    expect((await tx.execute(enter(link.session_hash ?? ""))).rows).toHaveLength(1);
    const visible = await tx.execute(sql`select id from app_econtract_received(null, 50, 0)`);
    expect(visible.rows).toEqual([{ id }]);
    for (const [target, party] of [
      [internal, "employee"],
      [internal, "company"],
      [id, "company"],
    ])
      expect(
        (
          await tx.execute(
            sql`select app_econtract_sign(${target}::uuid, 1, ${party}, ${sealed}::jsonb) as ok`,
          )
        ).rows,
      ).toEqual([{ ok: false }]);
    expect(await tx.select().from(contractDrafts)).toEqual([]);
  });
  // 감사 없이 서명하면 커밋되지 않는다.
  await expect(
    system(async (tx) => {
      await tx.execute(enter(link.session_hash ?? ""));
      await tx.execute(
        sql`select app_econtract_sign(${id}::uuid, 1, 'employee', ${sealed}::jsonb)`,
      );
    }),
  ).rejects.toThrow();
  expect(await statusOf(id)).toBe("company_signed");
  // 회사 서명자의 계정이 중지되면 서명할 수 없다(S8).
  await c.as("admin", (tx) => disableUser(tx, c.users.exec));
  expect((await c.external.view(session)).signersOk).toBe(false);
  await expect(c.sign(session, id)).rejects.toMatchObject({ code: "CONFLICT" });
});
