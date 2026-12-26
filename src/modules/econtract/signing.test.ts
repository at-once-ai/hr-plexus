import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Tx } from "@/db/client";
import {
  applyTrustedBrowser,
  disableUser,
  enableUser,
  recordAudit,
  rememberBrowser,
  removeRole,
} from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { afterAuditWrite } from "@/test/audit-interleave";
import { createTestDb } from "@/test/db";
import { syntheticContent } from "@/test/econtract-fixture";
import { setupSigning } from "@/test/signing-fixture";
import { clientOf, contractViews } from ".";
import {
  contractClosures,
  contractDrafts,
  contractRequests,
  contractRevisions,
  contractSignatures,
} from "./schema";
import { parseReason, parseSignature } from "./signature";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
const DRAWN = { type: "drawn", strokes: [[10, 10, 60, 80, 120, 40, 200, 150, 320, 60]] };
async function fresh() {
  const c = await setupSigning(t.db);
  const exec = await c.open("exec");
  const member = await c.open("a1");
  const { code } = await c.enroll(exec);
  const id = await c.requested();
  const company = (over: Record<string, unknown> = {}) =>
    exec.run((tx, s) =>
      c.signing.sign(tx, s, c.input(id, { signature: DRAWN, code: code(), ...over }), c.client),
    );
  const employee = (over: Record<string, unknown> = {}) =>
    member.run((tx, s) => c.signing.sign(tx, s, c.input(id, over), c.client));
  const stored = async () =>
    (await t.db.select().from(contractDrafts).where(eq(contractDrafts.id, id)))[0];
  const signatures = () =>
    t.db.select().from(contractSignatures).where(eq(contractSignatures.documentId, id));
  const shown = async () => (await c.as("hrAll", (tx) => contractViews.summary(tx, id)))?.status;
  return { ...c, exec, member, code, id, company, employee, stored, signatures, shown };
}

it("회사, 직원 순서로 서명해 완료하고 기록은 암호화한다", async () => {
  const c = await fresh();
  const mine = () => c.as("a1", (tx) => c.signing.list(tx));
  // 회사가 서명하기 전에는 직원에게 보이지 않는다.
  expect((await mine()).rows).toEqual([]);
  await expect(c.as("a1", (tx) => c.signing.get(tx, c.id))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(c.employee()).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await c.as("exec", (tx) => c.signing.get(tx, c.id))).toMatchObject({
    party: "company",
    name: "차대표",
    turn: true,
    status: "requested",
    signatures: [],
  });
  expect(await c.company()).toEqual({ id: c.id, completed: false });
  expect((await mine()).rows).toMatchObject([
    { id: c.id, party: "employee", turn: true, status: "company_signed" },
  ]);
  const opened = await c.as("a1", (tx) => c.signing.get(tx, c.id));
  expect(opened.snapshot.values["월 임금"]).toBe("3000000");
  expect(opened.signatures).toHaveLength(1);
  // 상대방의 접속 주소는 보이지 않는다.
  expect(JSON.stringify(opened)).not.toContain(c.client.ip);
  expect(await c.employee()).toEqual({ id: c.id, completed: true });
  expect(await c.stored()).toMatchObject({ status: "completed", revision: 1 });
  for (const user of ["a1", "exec"] as const)
    expect((await c.as(user, (tx) => c.signing.get(tx, c.id))).signatures).toHaveLength(2);

  const raw = JSON.stringify(await c.signatures());
  for (const value of ["나영업", "차대표", c.client.ip, "Chrome"]) expect(raw).not.toContain(value);
  const [round] = await c.as("hrAll", (tx) => c.signing.rounds(tx, c.id));
  expect(round.signatures).toMatchObject([
    {
      party: "company",
      signature: DRAWN,
      ip: c.client.ip,
      checks: { password: true, phone: "mock", secondFactor: true },
    },
    { party: "employee", name: "나영업", checks: { secondFactor: false } },
  ]);
  expect(round.signatures[0].hash).toMatch(/^[0-9a-f]{64}$/);
  expect(round.signatures[1].hash).toBe(round.signatures[0].hash);
  const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, c.id));
  expect(logs.filter((l) => l.action === "econtract.sign").map((l) => l.detail)).toEqual([
    { revision: 1, party: "company" },
    { revision: 1, party: "employee" },
  ]);
});

it("완료한 계약은 고치거나 취소하거나 거절하거나 다시 서명할 수 없다", async () => {
  const c = await fresh();
  await c.company();
  await c.employee();
  c.advance(30);
  for (const act of [
    () => c.employee(),
    () => c.company(),
    () => c.as("a1", (tx) => c.signing.decline(tx, c.id, 1, "늦은 거절")),
    () => c.as("hrAll", (tx) => c.signing.recall(tx, c.id, 1, "늦은 취소")),
    () => c.as("hrAll", (tx) => c.drafts.revise(tx, c.id, 1, syntheticContent())),
    () => c.as("hrAll", (tx) => c.drafts.cancel(tx, c.id, 1)),
    () => c.as("hrAll", (tx) => c.drafts.request(tx, c.id, 1, 7)),
  ])
    await expect(act()).rejects.toMatchObject({ code: "CONFLICT" });
  // 기한이 지나도 완료는 만료로 바뀌지 않는다.
  c.advance(40 * 86400);
  expect(await c.shown()).toBe("completed");
});

it("동의·서명·비밀번호·휴대폰·인증 앱 번호가 모두 있어야 회사가 서명한다", async () => {
  const c = await fresh();
  for (const [over, code] of [
    [{ consent: "true" }, "INPUT"],
    [{ signature: null }, "INPUT"],
    [{ signature: { type: "typed", name: "다른 사람" } }, "INPUT"],
    [{ phoneCheck: false }, "INPUT"],
    [{ expectedRevision: 2 }, "CONFLICT"],
    [{ password: "wrong-pass-1" }, "WRONG_PASSWORD"],
    [{ code: "000" }, "SECOND_FACTOR_FAILED"],
  ] as const)
    await expect(c.company(over), JSON.stringify(over)).rejects.toMatchObject({ code });
  // 번호를 넣은 지 10분이 지나면 새 번호 없이 서명할 수 없다.
  c.advance(10 * 60);
  for (const code of [null, "", 123456])
    await expect(c.company({ code })).rejects.toMatchObject({ code: "INPUT" });
  expect(await c.signatures()).toEqual([]);
  const used = c.code();
  await c.company({ code: used });
  const next = await c.requested();
  await expect(c.company({ id: next, code: used })).rejects.toMatchObject({
    code: "SECOND_FACTOR_FAILED",
  });
  for (const mode of ["disabled", "오타"]) {
    vi.stubEnv("ECONTRACT_IDENTITY_MODE", mode);
    await expect(c.employee(), mode).rejects.toMatchObject({ code: "CONFLICT" });
  }
  vi.unstubAllEnvs();
  await c.employee();
});

it("번호를 넣은 로그인에서만 10분 동안 이어서 서명한다", async () => {
  const c = await fresh();
  c.advance(9 * 60);
  // 다른 로그인이나 기억한 브라우저로는 이어지지 않는다.
  const other = await c.open("exec");
  const token = await c.exec.run((tx, s) => rememberBrowser(tx, s, c.now()));
  await applyTrustedBrowser(t.db, other.session, token, { now: c.now() });
  const input = c.input(c.id, { signature: DRAWN });
  await expect(other.run((tx, s) => c.signing.sign(tx, s, input, c.client))).rejects.toMatchObject({
    code: "INPUT",
  });
  // 비밀번호는 매번 확인한다.
  await expect(c.company({ code: null, password: "wrong-pass-1" })).rejects.toMatchObject({
    code: "WRONG_PASSWORD",
  });
  await c.company({ code: null });
  const [round] = await c.as("hrAll", (tx) => c.signing.rounds(tx, c.id));
  expect(round.signatures[0].checks.secondFactor).toBe(true);
});

it("2단계 인증을 등록하지 않은 회사 서명자는 서명할 수 없다", async () => {
  const c = await setupSigning(t.db);
  const exec = await c.open("exec");
  const id = await c.requested();
  await expect(
    exec.run((tx, s) =>
      c.signing.sign(tx, s, c.input(id, { signature: DRAWN, code: "123456" }), c.client),
    ),
  ).rejects.toMatchObject({ code: "SECOND_FACTOR_SETUP" });
});

it("거절하면 요청이 끝나고 HR만 사유를 보며, 고친 새 판에는 옛 서명이 붙지 않는다", async () => {
  const c = await fresh();
  await c.company();
  for (const reason of ["", " ", "가".repeat(501), 1])
    await expect(c.as("a1", (tx) => c.signing.decline(tx, c.id, 1, reason))).rejects.toMatchObject({
      code: "INPUT",
    });
  // 차례가 아닌 사람은 거절할 수 없다.
  await expect(
    c.as("exec", (tx) => c.signing.decline(tx, c.id, 1, "차례 아님")),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await c.as("a1", (tx) => c.signing.decline(tx, c.id, 1, "합성 거절 사유"));
  expect(await c.shown()).toBe("declined");
  for (const user of ["a1", "exec"] as const)
    expect((await c.as(user, (tx) => c.signing.list(tx))).rows).toEqual([]);
  expect(JSON.stringify(await t.db.select().from(contractClosures))).not.toContain("합성 거절");
  const read = () => c.as("hrAll", (tx) => c.signing.rounds(tx, c.id));
  expect((await read())[0].closure).toMatchObject({ kind: "declined", reason: "합성 거절 사유" });

  await c.as("hrAll", (tx) =>
    c.drafts.revise(tx, c.id, 1, syntheticContent({ "월 임금": "3200000" })),
  );
  expect(await c.stored()).toMatchObject({ status: "draft", revision: 2 });
  await c.as("hrAll", (tx) => c.drafts.request(tx, c.id, 2, 7));
  expect((await c.as("a1", (tx) => c.signing.list(tx))).rows).toEqual([]);
  const again = await c.as("exec", (tx) => c.signing.get(tx, c.id));
  expect([again.revision, again.signatures, again.snapshot.values["월 임금"]]).toEqual([
    2,
    [],
    "3200000",
  ]);
  c.advance(30);
  await c.company({ expectedRevision: 2 });
  const rounds = await read();
  expect(rounds.map((r) => [r.revision, r.signatures.length, r.closure?.kind])).toEqual([
    [2, 1, undefined],
    [1, 1, "declined"],
  ]);
  expect(rounds[0].signatures[0].hash).not.toBe(rounds[1].signatures[0].hash);
});

it("HR은 완료 전까지 사유를 적어 요청을 취소하고, 범위 밖이면 취소할 수 없다", async () => {
  const c = await fresh();
  await c.company();
  for (const user of ["lead2", "a1", "exec", "admin"] as const)
    await expect(
      c.as(user, (tx) => c.signing.recall(tx, c.id, 1, "권한 없음")),
      user,
    ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(c.as("hrAll", (tx) => c.signing.recall(tx, c.id, 1, ""))).rejects.toMatchObject({
    code: "INPUT",
  });
  await c.as("hrSales", (tx) => c.signing.recall(tx, c.id, 1, "합성 취소 사유"));
  expect(await c.shown()).toBe("recalled");
  await expect(c.employee()).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await c.as("lead2", (tx) => c.signing.rounds(tx, c.id))).length).toBe(0);
});

it("마지막 날까지 서명할 수 있고 다음 날부터 만료되며 새 판으로 다시 요청한다", async () => {
  const c = await fresh();
  // 기한 2026-11-06, 회사 시간 23:59:30
  c.clock.now = new Date("2026-11-06T14:59:30Z");
  const exec = await c.open("exec");
  await exec.run((tx, s) =>
    c.signing.sign(tx, s, c.input(c.id, { signature: DRAWN, code: c.code() }), c.client),
  );
  c.clock.now = new Date("2026-11-06T15:00:00Z");
  const member = await c.open("a1");
  expect(await c.shown()).toBe("expired");
  expect((await c.as("a1", (tx) => c.signing.list(tx))).rows[0]).toMatchObject({
    status: "expired",
    turn: false,
  });
  await expect(
    member.run((tx, s) => c.signing.sign(tx, s, c.input(c.id), c.client)),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(c.as("a1", (tx) => c.signing.decline(tx, c.id, 1, "늦음"))).rejects.toMatchObject({
    code: "CONFLICT",
  });
  const listed = (status: "expired" | "company_signed") =>
    c.as("hrAll", (tx) => contractViews.list(tx, { status }));
  expect((await listed("expired")).rows).toHaveLength(1);
  expect((await listed("company_signed")).rows).toEqual([]);
  await c.as("hrAll", (tx) => c.drafts.revise(tx, c.id, 1, syntheticContent()));
  expect((await c.as("hrAll", (tx) => c.drafts.request(tx, c.id, 2, 3))).dueOn).toBe("2026-11-10");
});

it("서명자 계정이 중지되면 서명을 막고 HR에게 표시하며, 다시 쓰면 이어진다", async () => {
  const c = await fresh();
  await c.company();
  await c.as("admin", (tx) => disableUser(tx, c.users.exec));
  await expect(c.employee()).rejects.toThrow("계정을 쓸 수 없어");
  expect((await c.as("hrAll", (tx) => contractViews.summary(tx, c.id)))?.partiesOk).toBe(false);
  await c.as("admin", (tx) => enableUser(tx, c.users.exec));
  await c.employee();
});

it("당사자가 아닌 사람과 다른 회사는 받은 계약과 서명 기록을 볼 수 없다", async () => {
  const c = await fresh();
  const other = await fresh();
  await c.company();
  for (const user of ["hrAll", "hrSales", "admin", "lead1", "divHead", "m2"] as const) {
    expect((await c.as(user, (tx) => c.signing.list(tx))).rows, user).toEqual([]);
    await expect(
      c.as(user, (tx) => c.signing.get(tx, c.id)),
      user,
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  }
  for (const user of ["exec", "a1", "hrAll"] as const)
    await expect(
      other.as(user, (tx) => c.signing.get(tx, c.id)),
      user,
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  // 당사자도 표를 직접 읽지는 못한다.
  for (const user of ["a1", "exec", "admin", "lead2"] as const)
    for (const table of [
      contractDrafts,
      contractRevisions,
      contractRequests,
      contractSignatures,
      contractClosures,
    ])
      expect(await c.as(user, (tx) => tx.select().from(table)), user).toEqual([]);
  // HR 역할을 잃어도 당사자가 아니면 볼 수 없다.
  await c.as("admin", (tx) => removeRole(tx, c.users.hrAll, "hr"));
  expect(await c.as("hrAll", (tx) => c.signing.rounds(tx, c.id))).toEqual([]);
});

it("직접 SQL로 서명 없이 상태를 바꾸거나 서명을 지어내거나 고칠 수 없다", async () => {
  const c = await fresh();
  const to = (tx: Tx, status: "company_signed" | "completed" | "declined" | "recalled" | "draft") =>
    tx.update(contractDrafts).set({ status }).where(eq(contractDrafts.id, c.id));
  const audit = (tx: Tx, action: string) =>
    recordAudit(tx, {
      action,
      targetType: "econtract",
      targetId: c.id,
      detail: { revision: 1 },
    });
  const sealed = { keyVersion: "x", nonce: "", tag: "", ciphertext: "" };
  const call = (tx: Tx, party: string) =>
    tx.execute(
      sql`select app_econtract_sign(${c.id}::uuid, 1, ${party}, ${JSON.stringify(sealed)}::jsonb) as ok`,
    );
  for (const [status, action] of [
    ["company_signed", "econtract.sign"],
    ["completed", "econtract.sign"],
    ["declined", "econtract.decline"],
    ["recalled", "econtract.recall"],
    ["draft", "econtract.revise"],
  ] as const)
    await expect(
      c.as("hrAll", async (tx) => {
        await audit(tx, action);
        await to(tx, status);
      }),
      status,
    ).rejects.toThrow();
  const record = {
    documentId: c.id,
    revision: 1,
    party: "company" as const,
    signerId: c.users.exec,
    sealed,
  };
  for (const user of ["hrAll", "exec"] as const)
    await expect(
      c.as(user, (tx) => tx.insert(contractSignatures).values(record)),
    ).rejects.toThrow();
  // 차례가 아니거나 역할을 속이면 함수가 거부한다.
  for (const [user, party] of [
    ["hrAll", "company"],
    ["a1", "employee"],
    ["exec", "employee"],
  ] as const)
    expect((await c.as(user, (tx) => call(tx, party))).rows[0].ok, `${user} ${party}`).toBe(false);
  // 감사 기록이 없으면 커밋되지 않는다.
  await expect(c.as("exec", (tx) => call(tx, "company"))).rejects.toThrow();
  await expect(
    c.as("exec", (tx) => tx.execute(sql`select app_econtract_turn(${c.id}::uuid, 1)`)),
  ).rejects.toThrow();
  expect([(await c.stored()).status, await c.signatures()]).toEqual(["requested", []]);
  await c.company();
  for (const work of [
    (tx: Tx) => tx.update(contractSignatures).set({ sealed }),
    (tx: Tx) => tx.delete(contractSignatures),
    (tx: Tx) => tx.delete(contractClosures),
  ])
    await expect(c.as("hrAll", work)).rejects.toThrow();
  expect(await c.signatures()).toHaveLength(1);
});

it("앞사람이 서명한 내용과 저장된 내용이 다르면 서명을 받지 않는다", async () => {
  const c = await fresh();
  await c.company();
  // DB 소유자 권한으로 두 번째 문서의 서명 기록을 바꿔 넣어도 암호문이 열리지 않는다.
  const second = await c.requested();
  c.advance(30);
  await c.exec.run((tx, s) =>
    c.signing.sign(tx, s, c.input(second, { signature: DRAWN, code: c.code() }), c.client),
  );
  const [other] = await t.db
    .select()
    .from(contractSignatures)
    .where(eq(contractSignatures.documentId, second));
  await t.db
    .update(contractSignatures)
    .set({ sealed: other.sealed })
    .where(eq(contractSignatures.documentId, c.id));
  await expect(c.employee()).rejects.toMatchObject({ code: "CRYPTO" });
});

it("서명 도중 실패하면 서명·감사·상태를 모두 되돌린다", async () => {
  const c = await fresh();
  await c.exec.run((tx, s) =>
    expect(
      c.signing.sign(
        afterAuditWrite(tx, async () => {
          throw new Error("합성 실패");
        }),
        s,
        c.input(c.id, { signature: DRAWN, code: c.code() }),
        c.client,
      ),
    ).rejects.toThrow("합성 실패"),
  );
  expect([(await c.stored()).status, await c.signatures()]).toEqual(["requested", []]);
});

it("서명과 사유의 형식을 확인한다", () => {
  expect(parseSignature({ type: "typed", name: " 나영업 " }, "나영업")).toEqual({
    type: "typed",
    name: "나영업",
  });
  expect(parseSignature(DRAWN, "나영업")).toEqual(DRAWN);
  for (const strokes of [
    [],
    [[1, 1]],
    [[1, 1, 2, 2, 3, 3, 4, 4, 5, 5]],
    [[10, 10, 60, 80, 120, 40, 200, 150, 320]],
    [[10, 10, 60, 80, 120, 40, 200, 150, 320, 451]],
    [[10, 10, 60, 80, 120, 40, 200, 150, 1.5, 60]],
    [["10", 10, 60, 80, 120, 40, 200, 150, 320, 60]],
    [Array.from({ length: 8002 }, (_, i) => i % 300)],
    Array.from({ length: 101 }, () => [10, 10, 300, 200]),
  ])
    expect(() => parseSignature({ type: "drawn", strokes }, "나영업")).toThrow();
  expect(parseReason(" 첫 줄\n둘째 줄 ")).toBe("첫 줄\n둘째 줄");
  expect(() => parseReason("제어\u0007문자")).toThrow();
});

it("접속 정보는 형식이 맞는 주소와 브라우저 종류만 남긴다", () => {
  const of = (headers: Record<string, string>) => clientOf(new Headers(headers));
  expect(
    of({
      "x-forwarded-for": "203.0.113.7, 10.0.0.1",
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0",
    }),
  ).toEqual({ ip: "203.0.113.7", browser: "Edge · Windows" });
  expect(of({ "x-forwarded-for": "<script>", "user-agent": "x" })).toEqual({
    ip: null,
    browser: "알 수 없는 브라우저 · 알 수 없는 기기",
  });
});
