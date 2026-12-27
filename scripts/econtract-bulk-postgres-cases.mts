import assert from "node:assert/strict";
import { eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { AuthError } from "@/modules/auth";
import { contractBatchViews, notifyBatchEmployees } from "@/modules/econtract";
import { contractBatches, contractDrafts, contractSignatures } from "@/modules/econtract/schema";
import { addStaff, fillSheet, line, setupBulk } from "@/test/bulk-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;
type Act = (tx: Tx) => Promise<unknown>;
const drawn = { type: "drawn", strokes: [[10, 10, 60, 80, 120, 40, 200, 150, 320, 60]] };

// 200명 한 묶음의 실제 처리 시간. 결과는 그대로 이어지는 검증에 쓴다.
export async function measureBulk(db: Db, size = 200) {
  const c = await setupBulk(db);
  const staff = await addStaff(c, size);
  const times: Record<string, number> = {};
  const time = async <T,>(label: string, fn: () => Promise<T>) => {
    const from = performance.now();
    const result = await fn();
    times[label] = Math.round(performance.now() - from);
    return result;
  };
  const file = await fillSheet(
    c.blank,
    staff.map((p, i) => line(p.empNo, p.name, 3_000_000 + i * 1000)),
  );
  const checked = await time("검사", () => c.check(file));
  assert.ok(checked.ok);
  const { id } = await time("등록·요청", () =>
    c.as("hrAll", (tx) =>
      c.bulk.request(tx, file, c.options, {
        digest: checked.digest,
        amounts: true,
        duplicates: false,
      }),
    ),
  );
  const exec = await c.open("exec");
  const { code } = await c.enroll(exec);
  const { digest } = await time("서명 화면", () => c.as("exec", (tx) => c.signing.batch(tx, id)));
  const input = { ...c.input(id, { signature: drawn, code: code() }), digest };
  const done = await time("회사 서명", () =>
    exec.run((tx, s) => c.signing.signBatch(tx, s, input, c.client)),
  );
  assert.equal(done.signed, size);
  const mails = await time("직원 메일", () =>
    notifyBatchEmployees((fn) => c.as("exec", fn), id, { sender: async () => "mocked" }),
  );
  assert.deepEqual(mails, { sent: size, failed: 0 });
  const view = await time("HR 화면", () => c.as("hrAll", (tx) => contractBatchViews.get(tx, id)));
  assert.ok(view.rows.every((r) => r.status === "company_signed" && r.mail === "mocked"));
  return times;
}

export async function econtractBulkPostgresCases(db: Db, race: Race) {
  const times = await measureBulk(db);
  console.log(
    `전자계약 PG18 200명 묶음: ${Object.entries(times)
      .map(([label, ms]) => `${label} ${ms}ms`)
      .join(" / ")}`,
  );

  const c = await setupBulk(db);
  const exec = await c.open("exec");
  const { code } = await c.enroll(exec);
  const pair = (
    first: [Parameters<typeof c.as>[0], Act],
    second: [Parameters<typeof c.as>[0], Act],
  ) =>
    race(
      (ready, gate) =>
        c.as(first[0], async (tx) => {
          await first[1](tx);
          ready();
          await gate;
        }),
      (mark) =>
        c.as(second[0], async (tx) => {
          await mark(tx);
          return second[1](tx);
        }),
    );
  const refused = (raced: PromiseSettledResult<unknown>[], expected: string) => {
    assert.equal(raced[0].status, "fulfilled");
    assert.equal(raced[1].status, "rejected");
    if (raced[1].status === "rejected") assert.equal(raced[1].reason.code, expected);
  };
  const batches = () =>
    db.select().from(contractBatches).where(eq(contractBatches.tenantId, c.tenantId));
  const documents = (id: string) =>
    db.select().from(contractDrafts).where(eq(contractDrafts.batchId, id));

  // 단추를 두 번 누르거나 두 HR이 같은 파일을 올려도 한 묶음만 생긴다.
  const file = await fillSheet(c.blank, c.lines);
  const checked = await c.check(file);
  assert.ok(checked.ok);
  const request: Act = (tx) =>
    c.bulk.request(tx, file, c.options, {
      digest: checked.digest,
      amounts: true,
      duplicates: true,
    });
  refused(await pair(["hrAll", request], ["hrAll", request]), "CONFLICT");
  const [{ id }] = await batches();
  assert.equal((await batches()).length, 1);
  assert.equal((await documents(id)).length, 3);

  const { digest } = await c.as("exec", (tx) => c.signing.batch(tx, id));
  const sign =
    (value: string): Act =>
    async (tx) => {
      const result = await c.signing.signBatch(
        tx,
        exec.session,
        { ...c.input(id, { signature: drawn, code: value }), digest },
        c.client,
      );
      if (result instanceof AuthError) throw result;
      return result;
    };
  const [first] = await documents(id);
  // 서명하는 사이 한 건이 취소되면 본 목록과 달라 아무것도 서명하지 않는다.
  refused(
    await pair(
      ["hrAll", (tx) => c.signing.recall(tx, first.id, 1, "한 건 취소")],
      ["exec", sign(code())],
    ),
    "CONFLICT",
  );
  assert.deepEqual((await documents(id)).map((d) => d.status).sort(), [
    "recalled",
    "requested",
    "requested",
  ]);
  c.advance(30);
  const now = await c.as("exec", (tx) => c.signing.batch(tx, id));
  const signNow: Act = (tx) =>
    c.signing.signBatch(
      tx,
      exec.session,
      { ...c.input(id, { signature: drawn, code: code() }), digest: now.digest },
      c.client,
    );
  refused(await pair(["exec", signNow], ["exec", signNow]), "CONFLICT");
  const signatures = await db
    .select()
    .from(contractSignatures)
    .where(eq(contractSignatures.tenantId, c.tenantId));
  assert.equal(signatures.length, 2);
  // 두 곳에서 함께 보내도 직원마다 한 통이다.
  const sent: string[] = [];
  const sender = async (message: { to: string }) => {
    sent.push(message.to);
    return "mocked" as const;
  };
  await Promise.all(
    (["exec", "hrAll"] as const).map((user) =>
      notifyBatchEmployees((fn) => c.as(user, fn), id, { sender }),
    ),
  );
  assert.equal(sent.length, 2);
  assert.equal(new Set(sent).size, 2);
  for (const query of [
    sql`select company_signer_id from econtract_batches`,
    sql`select status from econtract_batch_deliveries`,
  ])
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_archive_check_owner`);
        await tx.execute(query);
      }),
    );
  console.log("전자계약 PG19 실제잠금대기 이중등록·서명/취소·이중서명·동시메일은 하나만 통과");
}
