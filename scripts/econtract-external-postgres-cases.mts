import assert from "node:assert/strict";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { contractDrafts, contractSignatures } from "@/modules/econtract/schema";
import { setupExternal, tokenOf } from "@/test/external-fixture";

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
}
