import { eq, sql } from "drizzle-orm";
import { PDFDocument, PDFName } from "pdf-lib";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Tx } from "@/db/client";
import { auditLogs } from "@/modules/auth/schema";
import { createTestDb } from "@/test/db";
import { PERSON, setupExternal } from "@/test/external-fixture";
import {
  imagePdf,
  lyingJpegPdf,
  MARKS,
  rawPdf,
  syntheticPdf,
  truncatedPdf,
} from "@/test/pdf-fixture";
import { ContractDocuments, ContractTemplates, contractAccess, contractViews } from ".";
import { contractRevisions, contractUploadPages } from "./schema";
import { parseMarks, parseTitle } from "./upload";
import { type Converted, convertPdf as convert } from "./upload-pages";

let t: Awaited<ReturnType<typeof createTestDb>>;
let file: Converted;
const owner = () => ({ tenant: crypto.randomUUID(), user: crypto.randomUUID() });
const convertPdf = (bytes: Uint8Array) => convert(bytes, owner());
beforeAll(async () => {
  t = await createTestDb();
  file = await convertPdf(await syntheticPdf(2));
}, 60_000);
afterAll(async () => {
  await t?.client.close();
});

async function setup() {
  const c = await setupExternal(t.db);
  await c.as("admin", (tx) => contractAccess.grant(tx, c.users.lead1, "author"));
  await c.as("admin", (tx) => contractAccess.grant(tx, c.users.divHead, "manager"));
  const info = { title: "합성 거래 계약", signerTitle: "대표이사", external: PERSON as unknown };
  const create = (user: Parameters<typeof c.as>[0] = "lead1", over: object = {}) =>
    c.as(user, (tx) =>
      c.drafts.createUpload(tx, { ...info, companySignerId: c.users.exec, ...over }, file),
    );
  const place = (id: string, revision = 1, over: object = {}) =>
    c.as("lead1", (tx) =>
      c.drafts.reviseUpload(tx, id, revision, { ...info, marks: MARKS, confirmed: true, ...over }),
    );
  const requested = async () => {
    const { id } = await create();
    await place(id);
    await c.as("lead1", (tx) => c.drafts.request(tx, id, 2, 7));
    return id;
  };
  return { ...c, info, create, place, requestedUpload: requested };
}

it("PDF를 쪽마다 JPEG로 바꾸고 스크립트가 든 파일도 그림만 남긴다", async () => {
  expect(file.fileHash).toMatch(/^[0-9a-f]{64}$/);
  expect(file.pages.map((p) => [p.width, p.height])).toEqual([
    [1240, 1755],
    [1240, 1755],
  ]);
  for (const { image } of file.pages) expect(image.subarray(0, 3).toString("hex")).toBe("ffd8ff");
  const script = await convertPdf(
    rawPdf("/OpenAction 6 0 R ", ["<< /S /JavaScript /JS (app.alert\\(1\\)) >>"]),
  );
  expect(script.pages).toHaveLength(1);
  expect(script.pages[0].image.toString("latin1")).not.toMatch(/JavaScript|app\.alert/);
}, 60_000);

it("암호·전자서명·쪽수 초과·PDF가 아닌 파일은 까닭을 알려 주고 받지 않는다", async () => {
  const encrypted = rawPdf(
    "",
    [
      `<< /Filter /Standard /V 1 /R 2 /Length 40 /P -44 /O <${"28".repeat(32)}> /U <${"11".repeat(32)}> >>`,
    ],
    "/Encrypt 6 0 R /ID [<00> <00>] ",
  );
  for (const [bytes, message] of [
    [encrypted, "암호나 사용 제한"],
    [rawPdf("/AcroForm << /SigFlags 3 /Fields [] >> "), "전자서명"],
    [rawPdf("", ["<< /Type /Sig /ByteRange [0 1 2 3] >>"]), "전자서명"],
    // SigFlags가 없고 이름을 다르게 적은 서명 칸
    [
      rawPdf(
        "/AcroForm << /Fields [6 0 R] >> ",
        [
          "<< /Type /Annot /Subtype /Widget /FT /S#69g /T (s) /Rect [60 60 200 120] /V 7 0 R >>",
          "<< /Type /Sig >>",
        ],
        "",
        { page: "/Annots [6 0 R]" },
      ),
      "전자서명",
    ],
    // 쪽 중간에서 오류가 나 뒤가 잘리는 파일
    [
      rawPdf("", ["<< /Type /XObject /Subtype /None /Length 0 >>\nstream\n\nendstream"], "", {
        xobject: "/X 6 0 R",
        draw: "/X Do BT /F1 24 Tf 60 500 Td (after) Tj ET",
      }),
      "읽을 수 없는 내용",
    ],
    [imagePdf(6100, 1), "그림이 너무 크거나"],
    [lyingJpegPdf(), "그림이 너무 크거나"],
    [truncatedPdf(), "읽을 수 없는 내용"],
    [rawPdf("", ["<< /ByteRange 7 0 R >>", "[0 10 20 30]"]), "전자서명"],
    [imagePdf(8, 1, true), "읽을 수 없는 내용"],
    [await syntheticPdf(31), "30쪽까지"],
    [Buffer.from("<html><script>1</script>"), "읽을 수 없습니다"],
    [Buffer.from("%PDF-1.7 깨진 파일"), "읽을 수 없습니다"],
    [Buffer.alloc(0), "10MB까지"],
    [Buffer.alloc(10 * 1024 * 1024 + 1), "10MB까지"],
  ] as const)
    await expect(convertPdf(bytes), message).rejects.toMatchObject({
      code: "INPUT",
      message: expect.stringContaining(message),
    });
}, 120_000);

it("동시에 많이 올리면 차례를 기다리고, 너무 많으면 거절한다", async () => {
  const small = rawPdf();
  const results = await Promise.allSettled(Array.from({ length: 9 }, () => convertPdf(small)));
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(6);
  for (const r of results) if (r.status === "rejected") expect(r.reason.code).toBe("CONFLICT");
  expect((await convertPdf(small)).pages).toHaveLength(1);
}, 120_000);

it("큰 그림을 많이 넣은 작은 파일은 메모리 한도에서 끊는다", async () => {
  const bomb = imagePdf(5900, 14);
  expect(bomb.length).toBeLessThan(3_000_000);
  await expect(convertPdf(bomb)).rejects.toMatchObject({
    code: "INPUT",
    message: expect.stringContaining("그림이 너무 크거나"),
  });
}, 120_000);

it("한 사람은 하나, 한 회사는 둘까지만 바꾸고, 그만두면 자리를 바로 내준다", async () => {
  const small = rawPdf();
  const me = owner();
  const colleague = { ...owner(), tenant: me.tenant };
  const third = { ...owner(), tenant: me.tenant };
  const mine = convert(small, me);
  const theirs = convert(small, colleague);
  await expect(convert(small, me)).rejects.toThrow("앞서 올린 PDF");
  await expect(convert(small, third)).rejects.toMatchObject({ code: "CONFLICT" });
  // 다른 회사는 기다렸다가 바꾼다. 기다리다 그만두면 뒤에 줄 선 일이 막히지 않는다.
  const leave = new AbortController();
  const left = convert(small, owner(), leave.signal);
  const waiting = convertPdf(small);
  leave.abort();
  await expect(left).rejects.toThrow("멈췄습니다");
  expect((await Promise.all([mine, theirs, waiting])).map((r) => r.pages.length)).toEqual([
    1, 1, 1,
  ]);
  // 바꾸는 도중에 그만둔다.
  const cancel = new AbortController();
  const working = convert(small, me, cancel.signal);
  setTimeout(() => cancel.abort(), 100);
  await expect(working).rejects.toThrow("멈췄습니다");
  await expect(convert(small, me, cancel.signal)).rejects.toThrow("멈췄습니다");
  expect((await convert(small, me)).pages).toHaveLength(1);
}, 120_000);

it("그림에 들어가지 않는 메모·층·첨부를 알려 준다", async () => {
  expect(file.omitted).toEqual([]);
  const note = (flags: number, more = "") =>
    `<< /Type /Annot /Subtype /Square /Rect [60 60 200 120] /F ${flags} ${more} >>`;
  const page = { page: "/Annots [6 0 R]" };
  expect((await convertPdf(rawPdf("", [note(0)], "", page))).omitted).toEqual([
    "1쪽의 메모나 인쇄하지 않는 글상자",
  ]);
  expect(
    (await convertPdf(rawPdf("", [note(4, "/Contents (memo)")], "", page))).omitted,
  ).toHaveLength(1);
  expect((await convertPdf(rawPdf("", [note(4)], "", page))).omitted).toEqual([]);
  const files = rawPdf("/Names << /EmbeddedFiles << /Names [(a.txt) 6 0 R] >> >> ", [
    "<< /Type /Filespec /F (a.txt) /EF << /F 7 0 R >> >>",
    "<< /Type /EmbeddedFile /Length 1 >>\nstream\na\nendstream",
  ]);
  expect((await convertPdf(files)).omitted).toEqual(["PDF에 첨부된 파일"]);
  const layer = rawPdf(
    "/OCProperties << /OCGs [6 0 R] /D << /Order [6 0 R] /AS [<< /Event /Print /Category [/Print] /OCGs [6 0 R] >>] >> >> ",
    ["<< /Type /OCG /Name (screen) /Usage << /Print << /PrintState /OFF >> >> >>"],
  );
  expect((await convertPdf(layer)).omitted).toEqual(["화면에만 보이고 인쇄하지 않는 층"]);
}, 120_000);

it("한 계약에서 파일은 10개까지 올릴 수 있다", async () => {
  const c = await setup();
  const { id } = await c.create();
  const small = await convertPdf(rawPdf());
  const swap = (revision: number) =>
    c.as("lead1", (tx) => c.drafts.reviseUpload(tx, id, revision, c.info, small));
  for (let revision = 1; revision < 10; revision++) await swap(revision);
  await expect(swap(10)).rejects.toThrow("10개까지");
  await c.place(id, 10, {
    marks: MARKS.map((m) => ({ ...m, page: 1, y: m.y - (m.page === 1 ? 600 : 0) })),
  });
});

it("칸과 쪽 확인을 마쳐야 요청할 수 있고, 파일을 바꾸면 처음부터 다시 한다", async () => {
  const c = await setup();
  const { id } = await c.create();
  const get = () => c.as("lead1", (tx) => c.drafts.get(tx, id));
  expect((await get()).missing).toEqual(["회사 서명 칸", "상대방 서명 칸", "모든 쪽 확인"]);
  await expect(c.as("lead1", (tx) => c.drafts.request(tx, id, 1, 7))).rejects.toMatchObject({
    code: "INPUT",
  });
  await c.place(id, 1, { confirmed: false, signerTitle: "" });
  expect((await get()).missing).toEqual(["회사 서명자 직함", "모든 쪽 확인"]);
  await c.place(id, 2);
  expect((await get()).missing).toEqual([]);
  // 다른 파일로 바꾸면 칸과 확인이 사라진다. 화면이 확인했다고 보내도 받지 않는다.
  const other = await convertPdf(rawPdf());
  await c.as("lead1", (tx) =>
    c.drafts.reviseUpload(tx, id, 3, { ...c.info, marks: MARKS, confirmed: true }, other),
  );
  const replaced = await get();
  expect(replaced.missing).toEqual(["회사 서명 칸", "상대방 서명 칸", "모든 쪽 확인"]);
  expect(replaced.snapshot.upload).toMatchObject({ fileHash: other.fileHash, marks: [] });
  await expect(c.place(id, 4)).rejects.toMatchObject({ code: "INPUT" });
  // 서식 계약의 고치기로는 고칠 수 없고, 반대도 같다.
  await expect(
    c.as("lead1", (tx) => c.drafts.revise(tx, id, 4, { values: {}, confirmed: true })),
  ).rejects.toMatchObject({ code: "INPUT" });
  const hr = await c.requestedBy("hrAll");
  await c.as("hrAll", (tx) => c.signing.recall(tx, hr, 1, "합성"));
  await expect(
    c.as("hrAll", (tx) => c.drafts.reviseUpload(tx, hr, 1, { ...c.info, marks: MARKS })),
  ).rejects.toThrow();
});

it("회사와 외부인이 쪽을 보고 서명하면 서명이 든 완료 PDF가 만들어진다", async () => {
  const c = await setup();
  const id = await c.requestedUpload();
  const [first] = file.pages;
  expect((await c.as("lead1", (tx) => c.drafts.page(tx, id, 1))).equals(first.image)).toBe(true);
  const seen = await c.as("exec", (tx) => c.signing.page(tx, id, 2));
  expect(seen.image.equals(file.pages[1].image)).toBe(true);
  for (const page of [0, 3, 1.5, Number.NaN])
    await expect(c.as("exec", (tx) => c.signing.page(tx, id, page))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  for (const user of ["hrAll", "admin", "a1"] as const) {
    await expect(c.as(user, (tx) => c.drafts.page(tx, id, 1))).rejects.toThrow();
    await expect(c.as(user, (tx) => c.signing.page(tx, id, 1))).rejects.toThrow();
  }
  const token = await c.companySign(id, 2);
  const other = await c.requestedUpload();
  const session = await c.enter(token);
  expect((await c.external.page(session, id, 1)).equals(first.image)).toBe(true);
  await expect(c.external.page(session, other, 1)).rejects.toThrow("다른 창에서");
  await expect(c.external.page(token, id, 1)).rejects.toMatchObject({ code: "NOT_FOUND" });
  const view = await c.external.view(session);
  expect(view).toMatchObject({ timezone: "Asia/Seoul", turn: true });
  expect(view.snapshot.upload?.marks).toHaveLength(4);
  expect(await c.sign(session, id, { expectedRevision: 2 })).toMatchObject({ completed: true });

  const documents = new ContractDocuments(() => c.contractKeys);
  const { pdf } = await c.as("divHead", (tx) => documents.original(tx, id));
  const doc = await PDFDocument.load(pdf);
  // 올린 두 쪽과 서명 기록 한 쪽
  expect(doc.getPageCount()).toBe(3);
  const { width, height } = doc.getPage(0).getSize();
  expect([Math.round(width), Math.round(height)]).toEqual([595, 940]);
  expect(doc.catalog.get(PDFName.of("OpenAction"))).toBeUndefined();
  const { copy } = await c.external.download(session, id);
  expect(copy.length).toBeGreaterThan(pdf.length);
  const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, id));
  const pages = logs.filter((l) => l.action === "econtract.page.view");
  expect(pages.map((l) => (l.detail as { page: number }).page).sort()).toEqual([1, 1, 2]);
});

it("그림은 암호화해 두고, 직접 SQL로 읽거나 바꾸거나 다른 계약에 넣을 수 없다", async () => {
  const c = await setup();
  const id = await c.requestedUpload();
  const [stored] = await t.db
    .select()
    .from(contractUploadPages)
    .where(eq(contractUploadPages.documentId, id));
  expect(JSON.stringify(stored).length).toBeGreaterThan(1000);
  expect(JSON.stringify(stored)).not.toContain(file.pages[0].image.toString("base64").slice(0, 60));
  const row = (over: object, by: string) => ({ ...stored, page: 9, createdBy: by, ...over });
  const acts: ((tx: Tx) => Promise<unknown>)[] = [
    (tx) => tx.select().from(contractUploadPages),
    (tx) => tx.update(contractUploadPages).set({ page: 5 }),
    (tx) => tx.delete(contractUploadPages),
    // 요청한 뒤에는 쪽을 더할 수 없다.
    (tx) => tx.insert(contractUploadPages).values(row({}, c.users.lead1)),
  ];
  for (const act of acts) await expect(c.as("lead1", act)).rejects.toThrow();
  const { id: draft } = await c.create();
  // 한 문장으로 넣어도 파일 수 제한을 넘을 수 없다.
  const many = (count: number) =>
    Array.from({ length: count }, () =>
      row({ documentId: draft, uploadId: crypto.randomUUID() }, c.users.lead1),
    ) as (typeof stored)[];
  await expect(
    c.as("lead1", (tx) => tx.insert(contractUploadPages).values(many(12))),
  ).rejects.toThrow();
  const upload = crypto.randomUUID();
  for (const [user, values] of [
    ["hrAll", row({ documentId: draft, uploadId: upload }, c.users.hrAll)],
    ["lead1", row({ documentId: draft, uploadId: upload }, c.users.divHead)],
    ["lead1", row({ documentId: draft, uploadId: upload, page: 31 }, c.users.lead1)],
  ] as const)
    await expect(
      c.as(user, (tx) => tx.insert(contractUploadPages).values(values as typeof stored)),
    ).rejects.toThrow();
  const call = sql`select sealed from app_econtract_page(${id}::uuid, ${stored.uploadId}::uuid, 1)`;
  for (const user of ["hrAll", "admin", "a1"] as const)
    expect((await c.as(user, (tx) => tx.execute(call))).rows).toEqual([]);
  // 저장된 그림이 바뀌면 보여 주지도, 요청하지도 않는다.
  await t.db.execute(sql`update econtract_upload_pages set sealed = (select sealed from econtract_upload_pages
    where document_id = ${draft}::uuid and page = 2) where document_id = ${draft}::uuid and page = 1`);
  await expect(c.as("lead1", (tx) => c.drafts.page(tx, draft, 1))).rejects.toMatchObject({
    code: "CRYPTO",
  });
  await c.place(draft);
  await expect(c.as("lead1", (tx) => c.drafts.request(tx, draft, 2, 7))).rejects.toMatchObject({
    code: "CRYPTO",
  });
});

it("업무 계약 권한이 있어야 올리고, 서식으로는 쓸 수 없다", async () => {
  const c = await setup();
  for (const user of ["hrAll", "admin", "exec"] as const)
    await expect(c.create(user)).rejects.toMatchObject({ code: "NOT_FOUND" });
  for (const over of [{ title: " " }, { title: "{이름}" }, { external: undefined }])
    await expect(c.create("lead1", over)).rejects.toMatchObject({ code: "INPUT" });
  const { id } = await c.create();
  const summary = await c.as("divHead", (tx) => contractViews.summary(tx, id));
  expect(summary).toMatchObject({ employeeName: "외주연", template: "business-upload-v2" });
  const revisions = await t.db
    .select()
    .from(contractRevisions)
    .where(eq(contractRevisions.documentId, id));
  expect(JSON.stringify(revisions)).not.toContain("합성 거래 계약");
  const templates = new ContractTemplates(() => c.contractKeys);
  await expect(
    c.as("divHead", (tx) => templates.read(tx, "business-upload")),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    c.as("divHead", (tx) =>
      templates.save(tx, {
        id: null,
        kind: "business-upload",
        expectedRevision: 1,
        name: "합성",
        content: { clauses: [], fields: [] },
      }),
    ),
  ).rejects.toMatchObject({ code: "INPUT" });
});

it("칸의 위치와 이름 형식을 확인한다", () => {
  expect(parseMarks(MARKS, 2)).toEqual(MARKS);
  const [mark] = MARKS;
  for (const over of [
    { page: 3 },
    { page: 0 },
    { x: -1 },
    { x: 9000 },
    { w: 100 },
    { y: 1.5 },
    { h: Number.NaN },
    { x: 0, w: 5001 },
    { h: 1501 },
    { party: "other" },
    { kind: "toString" },
  ])
    expect(() => parseMarks([{ ...mark, ...over }], 2), JSON.stringify(over)).toThrow();
  // 겹친 칸으로 내용을 가릴 수 없다.
  expect(() => parseMarks([mark, { ...mark, x: mark.x + 100 }], 2)).toThrow("1쪽에 겹친 칸");
  for (const bad of [null, {}, [null], Array(61).fill(mark)])
    expect(() => parseMarks(bad, 2)).toThrow();
  expect(parseTitle(" 합성 ")).toBe("합성");
});
