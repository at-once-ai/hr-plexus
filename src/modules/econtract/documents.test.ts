import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Tx } from "@/db/client";
import { disableUser } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { addPersonnelAction } from "@/modules/core-hr";
import type { TransactionalEmail } from "@/modules/email/sender";
import { contractLinkEmail } from "@/modules/email/templates";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { syntheticContent } from "@/test/econtract-fixture";
import { setupSigning } from "@/test/signing-fixture";
import { ContractDocuments, notifyContract } from ".";
import { BUILTIN } from "./builtin";
import { MAIL_FILE_MAX } from "./mail";
import { contractPdf, maskIp, requirePrintable } from "./pdf";
import {
  contractDeliveries,
  contractDownloads,
  contractDrafts,
  contractSignatures,
} from "./schema";
import type { Snapshot } from "./snapshot";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
const DRAWN = { type: "drawn", strokes: [[10, 10, 60, 80, 120, 40, 200, 150, 320, 60]] };
const VIEWER = { email: "viewer@synthetic.test", at: "2026-10-30 12:00:00" };
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function fresh(complete = true) {
  const c = await setupSigning(t.db);
  const documents = new ContractDocuments(() => c.contractKeys);
  const exec = await c.open("exec");
  const member = await c.open("a1");
  const { code } = await c.enroll(exec);
  const id = await c.requested();
  const company = () =>
    exec.run((tx, s) =>
      c.signing.sign(tx, s, c.input(id, { signature: DRAWN, code: code() }), c.client),
    );
  const employee = (over: object = {}) =>
    member.run((tx, s) => c.signing.sign(tx, s, c.input(id, { ...over }), c.client));
  if (complete) {
    await company();
    await employee();
  }
  const stored = async () =>
    (
      await t.db.execute(
        sql`select number, pdf_hash, sealed::text as sealed from econtract_documents where document_id=${id}`,
      )
    ).rows as { number: string; pdf_hash: string; sealed: string }[];
  const download = async (user: Parameters<typeof c.as>[0], reason: unknown = null) => {
    const { pdf } = await c.as(user, (tx) => documents.original(tx, id));
    const copy = await documents.copy(pdf, VIEWER);
    await c.as(user, (tx) => documents.record(tx, id, copy, reason));
    return copy;
  };
  return { ...c, documents, id, company, employee, stored, download };
}

it("마지막 서명과 함께 PDF를 한 번 만들고 암호화해 보관한다", async () => {
  const c = await fresh(false);
  await c.company();
  expect(await c.stored()).toEqual([]);
  expect(await c.as("exec", (tx) => c.documents.info(tx, c.id))).toBeNull();
  await expect(c.as("exec", (tx) => c.documents.original(tx, c.id))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await c.employee();
  const [row, ...rest] = await c.stored();
  expect(rest).toEqual([]);
  expect(row.number).toMatch(/^EC-\d{8}-[A-HJ-NP-Z2-9]{8}$/);
  expect(row.sealed).not.toContain("나영업");
  const { number, pdf } = await c.as("a1", (tx) => c.documents.original(tx, c.id));
  expect([number, sha(pdf)]).toEqual([row.number, row.pdf_hash]);
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  expect(doc.getPageCount()).toBeGreaterThanOrEqual(2);
  // 문서 정보에 이름을 넣지 않는다.
  expect([doc.getTitle(), doc.getAuthor()]).toEqual([`전자계약 ${number}`, ""]);
  expect(await c.stored()).toHaveLength(1);
});

it("앞 단계에서 완료해 PDF가 없는 계약은 처음 열 때 한 번 만든다", async () => {
  const c = await fresh();
  await t.db.execute(sql`delete from econtract_documents where document_id=${c.id}`);
  expect((await c.as("hrAll", (tx) => c.documents.info(tx, c.id)))?.number).toBeNull();
  const first = await c.as("hrAll", (tx) => c.documents.original(tx, c.id));
  const second = await c.as("a1", (tx) => c.documents.original(tx, c.id));
  expect(second.number).toBe(first.number);
  expect(sha(second.pdf)).toBe(sha(first.pdf));
});

it("사본은 원본과 다르며 받은 사람을 남기고, 가진 파일이 같은지 확인할 수 있다", async () => {
  const c = await fresh();
  const other = await fresh();
  const [{ pdf_hash }] = await c.stored();
  const copy = await c.download("a1");
  expect(sha(copy)).not.toBe(pdf_hash);
  expect((await PDFDocument.load(copy)).getPageCount()).toBeGreaterThanOrEqual(2);
  const verify = (user: Parameters<typeof c.as>[0], hash: string) =>
    c.as(user, (tx) => c.documents.verify(tx, hash));
  expect(await verify("hrAll", sha(copy))).toMatchObject({
    id: c.id,
    role: "hr",
    copiedBy: c.email("a1"),
  });
  // 상대방에게는 누가 받은 사본인지 알리지 않는다.
  expect(await verify("exec", sha(copy))).toMatchObject({ role: "company", copiedBy: null });
  expect(await verify("a1", pdf_hash)).toMatchObject({ role: "employee", copiedAt: null });
  const changed = Buffer.from(copy);
  changed[changed.length - 10] ^= 1;
  expect(await verify("hrAll", sha(changed))).toBeNull();
  for (const user of ["admin", "lead2", "m2"] as const)
    expect(await verify(user, sha(copy)), user).toBeNull();
  expect(await other.as("hrAll", (tx) => other.documents.verify(tx, sha(copy)))).toBeNull();
  await expect(verify("a1", "x")).rejects.toMatchObject({ code: "INPUT" });
  const { downloads } = await c.as("hrAll", (tx) => c.documents.history(tx, c.id));
  expect(downloads).toMatchObject([{ email: c.email("a1"), reason: null }]);
  const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, c.id));
  expect(logs.find((l) => l.action === "econtract.document.download")?.detail).toEqual({
    role: "employee",
    onBehalf: false,
  });
});

it("당사자와 범위 안 HR만 내려받고, 직접 SQL로는 문서를 읽거나 기록을 지어낼 수 없다", async () => {
  const c = await fresh();
  const other = await fresh();
  for (const user of ["hrAll", "hrSales", "exec", "a1"] as const)
    expect((await c.as(user, (tx) => c.documents.info(tx, c.id)))?.number, user).toBeTruthy();
  for (const user of ["admin", "lead1", "lead2", "divHead", "m2"] as const) {
    expect(await c.as(user, (tx) => c.documents.info(tx, c.id)), user).toBeNull();
    await expect(
      c.as(user, (tx) => c.documents.original(tx, c.id)),
      user,
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      c.as(user, (tx) => c.documents.record(tx, c.id, Buffer.from("x"), null)),
      user,
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const { downloads, deliveries } = await c.as(user, (tx) => c.documents.history(tx, c.id));
    expect([downloads, deliveries]).toEqual([[], []]);
  }
  await expect(other.as("hrAll", (tx) => other.documents.original(tx, c.id))).rejects.toMatchObject(
    { code: "NOT_FOUND" },
  );
  const works: ((tx: Tx) => Promise<unknown>)[] = [
    (tx) => tx.execute(sql`select sealed from econtract_documents`),
    (tx) => tx.execute(sql`delete from econtract_downloads`),
    (tx) =>
      tx.insert(contractDownloads).values({
        id: c.id,
        documentId: c.id,
        userId: c.users.a1,
        copyHash: "0".repeat(64),
      }),
    // 감사 없이 내려받기 기록만 남길 수 없다.
    (tx) =>
      tx.execute(
        sql`select app_econtract_log_download(${c.id}::uuid, ${c.id}::uuid, ${"0".repeat(64)}, null)`,
      ),
  ];
  for (const work of works) await expect(c.as("hrAll", work)).rejects.toThrow();
  expect(
    await t.db.select().from(contractDownloads).where(eq(contractDownloads.documentId, c.id)),
  ).toEqual([]);
});

it("직원이 문서함을 볼 수 없게 되면 HR은 사유를 적어야 대신 내려받는다", async () => {
  const c = await fresh();
  await c.download("hrAll");
  await c.as("admin", (tx) => disableUser(tx, c.users.a1));
  expect(await c.as("hrAll", (tx) => c.documents.info(tx, c.id))).toMatchObject({
    reasonRequired: true,
  });
  await expect(c.as("a1", (tx) => c.documents.original(tx, c.id))).rejects.toThrow();
  for (const reason of [null, " "])
    await expect(c.download("hrAll", reason)).rejects.toMatchObject({ code: "INPUT" });
  await c.download("hrAll", "합성 퇴사자 전달");
  const { downloads } = await c.as("hrAll", (tx) => c.documents.history(tx, c.id));
  expect(downloads.map((d) => d.reason)).toEqual(["합성 퇴사자 전달", null]);
  const raw = await t.db.select().from(contractDownloads);
  expect(JSON.stringify(raw)).not.toContain("합성 퇴사자");
});

it("퇴사 처리된 직원의 완료 문서도 전사 HR과 퇴사 때 소속의 담당 HR이 사유를 적고 받는다", async () => {
  const c = await fresh();
  await c.run((tx) =>
    approved(tx, "2026-10-01", (change) =>
      addPersonnelAction(tx, change, c.people.a1, { status: "terminated" }),
    ),
  );
  await expect(c.as("a1", (tx) => c.documents.original(tx, c.id))).rejects.toThrow();
  for (const user of ["hrAll", "hrSales"] as const) {
    await expect(c.download(user), user).rejects.toMatchObject({ code: "INPUT" });
    await c.download(user, "합성 퇴사자 전달");
  }
  await expect(c.download("lead2", "범위 밖")).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("보관한 파일이나 해시가 바뀌면 내주지 않는다", async () => {
  const c = await fresh();
  await t.db.execute(
    sql`update econtract_documents set pdf_hash=${"0".repeat(64)} where document_id=${c.id}`,
  );
  await expect(c.as("a1", (tx) => c.documents.original(tx, c.id))).rejects.toMatchObject({
    code: "CRYPTO",
  });
});

it("완료 문서에 넣을 수 없는 글자는 서명 전에 요청 단계에서 막는다", async () => {
  const c = await setupSigning(t.db);
  const { id } = await c.as("hrAll", (tx) =>
    c.drafts.create(tx, { ...c.parties, content: syntheticContent({ "담당 업무": "영업 🚀" }) }),
  );
  await expect(c.as("hrAll", (tx) => c.drafts.request(tx, id, 1, 7))).rejects.toMatchObject({
    code: "INPUT",
    message: expect.stringContaining("U+1F680"),
  });
});

it("차례에는 링크를, 완료되면 서명본 PDF를 보내고, 실패를 남기며 HR이 다시 보낸다", async () => {
  const c = await fresh(false);
  const sent: TransactionalEmail[] = [];
  const notify = (user: Parameters<typeof c.as>[0], fail: string | null = null, resend = false) =>
    notifyContract((fn) => c.as(user, fn), c.id, {
      resend,
      keys: () => c.contractKeys,
      sender: async (message) => {
        if (message.to === fail) throw new Error("합성 전송 실패");
        sent.push(message);
        return "mocked";
      },
    });
  expect(await notify("hrAll")).toBe("mocked");
  await c.company();
  expect(await notify("exec", c.email("a1"))).toBe("failed");
  expect(await notify("hrAll")).toBe("mocked");
  await c.employee();
  expect(await notify("a1")).toBe("mocked");
  const [exec, a1] = [c.email("exec"), c.email("a1")];
  expect(sent.map((m) => m.to)).toEqual([exec, a1, exec, a1]);
  // 서명 차례에는 첨부하지 않고, 완료되면 받는 사람을 표시한 사본을 각각 첨부한다.
  expect(sent.map((m) => m.attachments?.length ?? 0)).toEqual([0, 0, 1, 1]);
  const copies = sent.slice(2).map((m) => m.attachments?.[0]);
  const [{ number }] = await c.stored();
  expect(copies.map((f) => [f?.name, f?.type])).toEqual(
    Array(2).fill([`${number}.pdf`, "application/pdf"]),
  );
  const hashes = copies.map((f) => sha(f?.content ?? Buffer.alloc(0)));
  expect(hashes[0]).not.toBe(hashes[1]);
  const verify = (user: Parameters<typeof c.as>[0], hash: string) =>
    c.as(user, (tx) => c.documents.verify(tx, hash));
  expect(await verify("a1", hashes[1])).toMatchObject({ mailed: true, copiedBy: "계약 상대방" });
  expect(await verify("exec", hashes[1])).toMatchObject({ mailed: true, copiedBy: null });
  expect(await verify("hrAll", hashes[0])).toMatchObject({ mailed: true, copiedBy: "회사 서명자" });
  expect(await verify("m2", hashes[0])).toBeNull();
  const all = JSON.stringify(sent.map(({ attachments: _, ...text }) => text));
  for (const secret of ["나영업", "차대표", "3000000", "3,000,000", "합성 사업장"])
    expect(all).not.toContain(secret);
  expect(all).toContain(`/econtract/received/${c.id}`);
  const rows = await t.db
    .select()
    .from(contractDeliveries)
    .where(eq(contractDeliveries.documentId, c.id));
  expect(rows.map((r) => `${r.kind}:${r.party}:${r.status}:${r.attachment}`).sort()).toEqual([
    "completed:company:mocked:attached",
    "completed:employee:mocked:attached",
    "turn:company:mocked:null",
    "turn:employee:failed:null",
    "turn:employee:mocked:null",
  ]);
  // 당사자가 아니면 받을 사람도 알 수 없다.
  expect(await notify("m2")).toBeNull();
  await expect(notify("hrAll", null, true)).rejects.toThrow("1분 뒤");
  const later = () =>
    t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
  for (const user of ["a1", "exec", "lead2"] as const)
    await expect(notify(user, null, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
  // 한 사람에게만 실패했으면 그 사람에게만 다시 보낸다.
  await later();
  expect(await notify("hrAll", exec, true)).toBe("failed");
  await later();
  sent.length = 0;
  expect(await notify("hrAll", null, true)).toBe("mocked");
  expect(sent.map((m) => m.to)).toEqual([exec]);
});

it("직원이 정한 메일로 서명본을 보내고, 주소는 담당 HR에게만 보인다", async () => {
  const c = await fresh(false);
  await c.company();
  for (const deliverTo of [
    "",
    "a@b..test",
    "a@b.test.",
    "a\u202e@b.test",
    "=?utf-8?q?a?=@b.test",
    "주소아님",
    "a@b.test\r\nBcc: x@y.test",
    "a@b.test,c@d.test",
    1,
  ])
    await expect(c.employee({ deliverTo }), String(deliverTo)).rejects.toMatchObject({
      code: "INPUT",
    });
  await c.employee({ deliverTo: " private@synthetic.test " });
  const sent: TransactionalEmail[] = [];
  const send = (user: Parameters<typeof c.as>[0], resend = false) =>
    notifyContract((fn) => c.as(user, fn), c.id, {
      resend,
      keys: () => c.contractKeys,
      sender: async (message) => {
        sent.push(message);
        return "mocked";
      },
    });
  await send("a1");
  await t.db.execute(
    sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
  );
  await send("hrAll", true);
  const to = [c.email("exec"), "private@synthetic.test"];
  expect(sent.map((m) => m.to)).toEqual([...to, ...to]);
  const [round] = await c.as("hrAll", (tx) => c.signing.rounds(tx, c.id));
  expect(round.signatures.map((s) => s.deliverTo)).toEqual([undefined, "private@synthetic.test"]);
  expect(JSON.stringify(await c.as("exec", (tx) => c.signing.get(tx, c.id)))).not.toContain(
    "private@",
  );
  const saved = await t.db
    .select()
    .from(contractSignatures)
    .where(eq(contractSignatures.documentId, c.id));
  expect(JSON.stringify(saved)).not.toContain("private@");
  const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, c.id));
  expect(JSON.stringify(logs)).not.toContain("private@");
  const notice = logs.filter((l) => l.action === "econtract.notify").at(-1);
  expect(notice?.detail).toMatchObject({ kind: "completed", attached: true });
});

it("계정이 중지된 직원은 따로 정한 메일로만 보내고, 없으면 보낼 수 없다고 알린다", async () => {
  for (const deliverTo of ["private@synthetic.test", null, "login"]) {
    const c = await fresh(false);
    const login = c.email("a1");
    await c.company();
    await c.employee({ deliverTo: deliverTo === "login" ? login : deliverTo });
    const sent: string[] = [];
    const send = (user: Parameters<typeof c.as>[0], resend: boolean, fail = "") =>
      notifyContract((fn) => c.as(user, fn), c.id, {
        resend,
        keys: () => c.contractKeys,
        sender: async (message) => {
          if (message.to === fail) throw new Error("합성 전송 실패");
          sent.push(message.to);
          return "mocked";
        },
      });
    const personal = deliverTo === "private@synthetic.test";
    expect(await send("a1", false, personal ? "private@synthetic.test" : login)).toBe("failed");
    await c.as("admin", (tx) => disableUser(tx, c.users.a1));
    await t.db.execute(
      sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
    );
    sent.length = 0;
    // 이미 받은 회사 서명자에게 또 보내지 않는다.
    expect(await send("hrAll", true)).toBe(personal ? "mocked" : "unreachable");
    expect(sent).toEqual(personal ? ["private@synthetic.test"] : []);
  }
});

it("직원의 메일을 풀지 못하면 그 사람만 실패로 남긴다", async () => {
  const c = await fresh();
  const other = await fresh();
  const [sealed] = await t.db
    .select()
    .from(contractSignatures)
    .where(eq(contractSignatures.documentId, other.id));
  await t.db
    .update(contractSignatures)
    .set({ sealed: sealed.sealed })
    .where(and(eq(contractSignatures.documentId, c.id), eq(contractSignatures.party, "employee")));
  expect(
    await notifyContract((fn) => c.as("a1", fn), c.id, {
      keys: () => c.contractKeys,
      sender: async () => "mocked",
    }),
  ).toBe("failed");
  const rows = await t.db
    .select()
    .from(contractDeliveries)
    .where(eq(contractDeliveries.documentId, c.id));
  expect(rows.map((r) => `${r.party}:${r.status}`).sort()).toEqual([
    "company:mocked",
    "employee:failed",
  ]);
});

it("서명본을 읽지 못하면 링크만 보내지 않고 실패로 남긴다", async () => {
  const c = await fresh();
  await t.db.execute(
    sql`update econtract_documents set pdf_hash = repeat('0', 64) where document_id = ${c.id}`,
  );
  const sender = vi.fn();
  expect(
    await notifyContract((fn) => c.as("a1", fn), c.id, { keys: () => c.contractKeys, sender }),
  ).toBe("failed");
  expect(sender).not.toHaveBeenCalled();
  const rows = await t.db
    .select()
    .from(contractDeliveries)
    .where(eq(contractDeliveries.documentId, c.id));
  expect(rows.map((r) => [r.status, r.attachment])).toEqual([
    ["failed", null],
    ["failed", null],
  ]);
});

it("큰 서명본은 첨부하지 않고 링크만 보내며, 첨부 기록은 자기 시도에만 한 번 남긴다", async () => {
  const c = await fresh();
  const big = vi
    .spyOn(ContractDocuments.prototype, "copy")
    .mockResolvedValue(Buffer.alloc(MAIL_FILE_MAX + 1));
  const sent: TransactionalEmail[] = [];
  const result = await notifyContract((fn) => c.as("a1", fn), c.id, {
    keys: () => c.contractKeys,
    sender: async (message) => {
      sent.push(message);
      return "mocked";
    },
  });
  big.mockRestore();
  expect(result).toBe("mocked");
  expect(sent.map((m) => [m.attachments, m.text.includes("첨부하지 못했습니다")])).toEqual([
    [undefined, true],
    [undefined, true],
  ]);
  const rows = await t.db
    .select()
    .from(contractDeliveries)
    .where(eq(contractDeliveries.documentId, c.id));
  expect(rows.map((r) => [r.attachment, r.copyHash])).toEqual(Array(2).fill(["too_large", null]));
  // 끝난 시도, 남의 시도, 서명 차례 안내에는 첨부 기록을 남길 수 없다.
  const attempt = crypto.randomUUID();
  const attach = (user: Parameters<typeof c.as>[0], id: string) =>
    c.as(user, async (tx) => {
      const { rows } = await tx.execute(
        sql`select app_econtract_attach_delivery(${id}::uuid, ${"a".repeat(64)}) as ok`,
      );
      return rows[0].ok;
    });
  expect(await attach("a1", rows[0].id)).toBe(false);
  await c.as("a1", (tx) =>
    tx.execute(
      sql`select app_econtract_start_delivery(${attempt}::uuid, ${c.id}::uuid, 1, 'completed', 'employee')`,
    ),
  );
  for (const user of ["exec", "hrAll", "m2"] as const)
    expect(await attach(user, attempt)).toBe(false);
  expect(await attach("a1", attempt)).toBe(true);
  expect(await attach("a1", attempt)).toBe(false);
  await expect(
    c.as("hrAll", (tx) => tx.update(contractDeliveries).set({ copyHash: null })),
  ).rejects.toThrow();
});

it("실제 메일이 켜져 있어도 시험용 계약 메일은 만들지 않는다", () => {
  const input = { id: "x", kind: "turn", company: '<b>"합성"</b>\r\nBcc: x' } as const;
  const { html, subject } = contractLinkEmail("a@synthetic.test", input);
  expect([html.includes("<b>"), /[\r\n]/.test(subject)]).toEqual([false, false]);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("EMAIL_FROM", "hr@synthetic.test");
  vi.stubEnv("APP_ORIGIN", "https://synthetic.test");
  for (const mode of ["ses", "disabled"]) {
    vi.stubEnv("EMAIL_DELIVERY_MODE", mode);
    expect(() => contractLinkEmail("a@synthetic.test", input), mode).toThrow("NOT_ALLOWED");
  }
  vi.unstubAllEnvs();
});

it("PDF를 만들지 못하면 마지막 서명도 남지 않는다", async () => {
  const c = await fresh(false);
  await c.company();
  vi.spyOn(ContractDocuments.prototype, "create").mockRejectedValueOnce(new Error("합성 PDF 실패"));
  await expect(c.employee()).rejects.toThrow("합성 PDF 실패");
  const [draft] = await t.db.select().from(contractDrafts).where(eq(contractDrafts.id, c.id));
  const signatures = await t.db
    .select()
    .from(contractSignatures)
    .where(eq(contractSignatures.documentId, c.id));
  const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, c.id));
  expect([
    draft.status,
    signatures.map((s) => s.party),
    logs.filter((l) => l.action === "econtract.sign").length,
  ]).toEqual(["company_signed", ["company"], 1]);
  await c.employee();
  expect(await c.stored()).toHaveLength(1);
});

it("회사 서명자를 겸한 HR도 퇴사자의 문서는 사유를 적어야 받는다", async () => {
  const c = await fresh();
  await t.db.execute(
    sql`insert into user_roles (tenant_id,user_id,role,scope) values (${c.tenantId},${c.users.exec},'hr','all')`,
  );
  expect(await c.as("exec", (tx) => c.documents.info(tx, c.id))).toMatchObject({
    role: "company",
    reasonRequired: false,
  });
  await c.as("admin", (tx) => disableUser(tx, c.users.a1));
  await expect(c.download("exec")).rejects.toMatchObject({ code: "INPUT" });
  await c.download("exec", "합성 전달");
});

it("아주 긴 직함과 내용도 PDF로 만들고 보이지 않는 글자는 막지 않는다", async () => {
  const long = "가".repeat(200);
  const snapshot = {
    format: 2,
    kind: "employment",
    template: { id: null, name: "합성", revision: 1 },
    content: BUILTIN.employment,
    system: {
      회사명: "합성회사",
      "직원 이름": "나영업",
      사번: "T3",
      소속: "영업1팀",
      입사일: "2024-01-01",
      "회사 서명자": "차대표",
    },
    capturedOn: "2026-10-30",
    ...syntheticContent({
      "회사 서명자 직함": long,
      "담당 업무": `공백\u00a0전각\u3000폭없음\u200b끝 ${"긴 업무 설명 ".repeat(250)}`,
    }),
  } as Snapshot;
  await requirePrintable(snapshot);
  const base = { at: "2026-10-30 12:00:00", browser: "x", ip: null, secondFactor: false };
  const pdf = await contractPdf({
    snapshot,
    number: "EC-20261030-ABCDEFGH",
    hash: "0".repeat(64),
    signatures: [
      { ...base, party: "company", name: "차대표", title: long, signature: DRAWN as never },
      { ...base, party: "employee", name: "나영업", signature: DRAWN as never },
    ],
  });
  expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThanOrEqual(3);
});

it("끝난 요청에는 메일을 보내지 않는다", async () => {
  const c = await fresh(false);
  await c.as("hrAll", (tx) => c.signing.recall(tx, c.id, 1, "합성 취소"));
  await expect(
    notifyContract((fn) => c.as("hrAll", fn), c.id, { resend: true }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await notifyContract((fn) => c.as("hrAll", fn), c.id)).toBeNull();
});

it("PDF의 접속 주소는 뒷부분을 가린다", () => {
  expect(maskIp("203.0.113.7")).toBe("203.0.*.*");
  expect(maskIp("2001:db8::1")).toBe("2001:db8:*");
  expect(maskIp(null)).toBe("확인 안 됨");
});
