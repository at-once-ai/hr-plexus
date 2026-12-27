import assert from "node:assert/strict";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { contractAccess, contractViews } from "@/modules/econtract";
import { BUILTIN, BUILTIN_REVISION } from "@/modules/econtract/builtin";
import { defaults } from "@/modules/econtract/content";
import { contractDrafts, contractSignatures } from "@/modules/econtract/schema";
import { convertPdf } from "@/modules/econtract/upload-pages";
import { PERSON, setupExternal, tokenOf } from "@/test/external-fixture";
import { MARKS, syntheticPdf } from "@/test/pdf-fixture";

// 외부인은 자기 연결을 열어 처리하므로 여러 연결에서 동시에 불러 결과를 확인한다.
export async function econtractExternalPostgresCases(db: Db) {
  const c = await setupExternal(db);
  const statusOf = async (id: string) =>
    (await db.select().from(contractDrafts).where(eq(contractDrafts.id, id)))[0].status;
  const signed = (id: string) =>
    db
      .select()
      .from(contractSignatures)
      .where(and(eq(contractSignatures.documentId, id), eq(contractSignatures.party, "employee")));
  const kinds = (results: PromiseSettledResult<unknown>[]) => results.map((r) => r.status).sort();

  // 같은 화면에서 두 번 누르면 한 번만 서명된다.
  const twice = await c.requestedBy();
  const session = await c.enter(await c.companySign(twice));
  assert.deepEqual(
    kinds(await Promise.allSettled([c.sign(session, twice), c.sign(session, twice)])),
    ["fulfilled", "rejected"],
  );
  assert.equal((await signed(twice)).length, 1);
  assert.equal(await statusOf(twice), "completed");

  // 서명과 HR의 취소가 겹치면 하나만 남는다.
  for (let i = 0; i < 3; i++) {
    const id = await c.requestedBy();
    const mine = await c.enter(await c.companySign(id));
    const raced = await Promise.allSettled([
      c.sign(mine, id),
      c.as("hrAll", (tx) => c.signing.recall(tx, id, 1, "동시 취소")),
    ]);
    assert.deepEqual(kinds(raced), ["fulfilled", "rejected"]);
    const won = raced[0].status === "fulfilled";
    assert.equal(await statusOf(id), won ? "completed" : "recalled");
    assert.equal((await signed(id)).length, won ? 1 : 0);
  }

  // 여러 곳에서 동시에 틀려도 5번에서 잠기고, 그 뒤에는 맞아도 열리지 않는다.
  const guessed = await c.requestedBy();
  const token = await c.companySign(guessed);
  const wrong = await Promise.allSettled(
    Array.from({ length: 12 }, () => c.enter(token, { phone: "01000000000" })),
  );
  assert.ok(wrong.every((r) => r.status === "rejected"));
  const [link] = (
    await db.execute(sql`select failures from econtract_links where document_id = ${guessed}::uuid`)
  ).rows as { failures: number }[];
  assert.equal(link.failures, 5);
  await assert.rejects(c.enter(token), /잠갔습니다/);

  // 서명과 링크 다시 보내기가 겹쳐도 멈추지 않으며, 살아 있는 링크는 하나다.
  const resent = await c.requestedBy();
  const old = await c.companySign(resent);
  const open = await c.enter(old);
  await db.execute(
    sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
  );
  await Promise.allSettled([c.sign(open, resent), c.notify("hrAll", resent, true)]);
  await assert.rejects(c.external.open(old));
  assert.ok(["completed", "company_signed"].includes(await statusOf(resent)));
  const latest = await Promise.allSettled(
    c.sent
      .slice(-3)
      .map(tokenOf)
      .filter(Boolean)
      .map((value) => c.external.open(value)),
  );
  assert.equal(latest.filter((r) => r.status === "fulfilled").length, 1);

  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select token_hash from econtract_links`);
    }),
  );
  console.log(
    "전자계약 PG20 외부인 이중서명·서명/취소·동시추측 잠금·재발송 경합과 운영사 열람 거부 통과",
  );

  // 업무 계약: 권한을 주는 일과 거두는 일이 겹쳐도 감사와 결과가 맞고, HR과 서로 보이지 않는다.
  await c.as("admin", (tx) => contractAccess.grant(tx, c.users.lead1, "author"));
  const { fields } = BUILTIN["business-nda"];
  const values = Object.fromEntries(
    fields.map((f) => [f.name, f.value || (f.type === "date" ? "2026-12-31" : "합성")]),
  );
  const business = await c.requestedBy("lead1", {
    template: { id: null, kind: "business-nda", revision: BUILTIN_REVISION },
    content: {
      values: {
        ...defaults(BUILTIN["business-nda"]).values,
        ...values,
        "회사 서명자 직함": "대표",
      },
      confirmed: false,
    },
  });
  for (const user of ["hrAll", "hrSales", "admin", "exec"] as const) {
    await assert.rejects(c.as(user, (tx) => c.drafts.get(tx, business)));
    assert.deepEqual(
      (await c.as(user, (tx) => contractViews.list(tx, { area: "business" }))).rows,
      [],
    );
  }
  await assert.rejects(c.as("lead1", (tx) => c.drafts.get(tx, resent)));
  await Promise.allSettled([
    c.as("admin", (tx) => contractAccess.revoke(tx, c.users.lead1)),
    c.as("admin", (tx) => contractAccess.grant(tx, c.users.lead1, "manager")),
    c.as("admin", (tx) => contractAccess.revoke(tx, c.users.lead1)),
  ]);
  const { rows } = await db.execute(
    sql`select action from audit_logs where not (action like '%grant' and detail->>'before' is not null) and target_id = ${c.users.lead1}::uuid
      and action like 'econtract.business.%' order by at desc, id`,
  );
  const level = await c.as("lead1", (tx) => contractAccess.mine(tx));
  const count = (kind: string) => rows.filter((r) => String(r.action).endsWith(kind)).length;
  assert.equal(count("grant") - count("revoke"), level ? 1 : 0);
  await assert.rejects(
    c.as("lead1", (tx) =>
      tx.execute(sql`insert into econtract_business_access (user_id, level, granted_by)
        values (${c.users.lead1}::uuid, 'manager', ${c.users.lead1}::uuid)`),
    ),
  );
  console.log("전자계약 PG21 업무 계약 구역 분리·권한 주기/거두기 경합·직접SQL 거부 통과");

  // 올린 PDF: 파일 교체와 칸 저장이 겹쳐도 한 판만 남고, 요청한 뒤에는 쪽을 더할 수 없다.
  if (!level) await c.as("admin", (tx) => contractAccess.grant(tx, c.users.lead1, "author"));
  const file = await convertPdf(await syntheticPdf(2), { tenant: "t", user: "u" });
  const info = { title: "합성 거래 계약", signerTitle: "대표", external: PERSON as unknown };
  const { id: uploaded } = await c.as("lead1", (tx) =>
    c.drafts.createUpload(tx, { ...info, companySignerId: c.users.exec }, file),
  );
  const marked = { ...info, marks: MARKS, confirmed: true };
  assert.deepEqual(
    kinds(
      await Promise.allSettled([
        c.as("lead1", (tx) => c.drafts.reviseUpload(tx, uploaded, 1, info, file)),
        c.as("lead1", (tx) => c.drafts.reviseUpload(tx, uploaded, 1, marked)),
      ]),
    ),
    ["fulfilled", "rejected"],
  );
  await c.as("lead1", (tx) => c.drafts.reviseUpload(tx, uploaded, 2, marked));
  await c.as("lead1", (tx) => c.drafts.request(tx, uploaded, 3, 7));
  const upload = (await c.as("lead1", (tx) => c.drafts.get(tx, uploaded))).snapshot.upload;
  assert.ok(upload);
  await assert.rejects(
    c.as("lead1", (tx) =>
      tx.execute(sql`insert into econtract_upload_pages (document_id, upload_id, page, sealed, created_by)
        values (${uploaded}::uuid, ${upload.id}::uuid, 3, '{}'::jsonb, ${c.users.lead1}::uuid)`),
    ),
  );
  for (const statement of [
    sql`select sealed from econtract_upload_pages`,
    sql`update econtract_upload_pages set page = 4`,
    sql`delete from econtract_upload_pages`,
  ])
    await assert.rejects(c.as("lead1", (tx) => tx.execute(statement)));
  const pageOf = sql`select sealed from app_econtract_page(${uploaded}::uuid, ${upload.id}::uuid, 1)`;
  for (const [user, count] of [
    ["lead1", 1],
    ["exec", 1],
    ["hrAll", 0],
    ["admin", 0],
  ] as const)
    assert.equal((await c.as(user, (tx) => tx.execute(pageOf))).rows.length, count, user);
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select sealed from econtract_upload_pages`);
    }),
  );
  const guest = await c.enter(await c.companySign(uploaded, 3));
  assert.ok((await c.external.page(guest, uploaded, 2)).equals(file.pages[1].image));
  await c.sign(guest, uploaded, { expectedRevision: 3 });
  assert.equal(await statusOf(uploaded), "completed");
  console.log("전자계약 PG22 PDF 올리기 교체 경합·쪽 열람 권한·직접SQL 거부·완료 통과");
}
