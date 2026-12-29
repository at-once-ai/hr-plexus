// 2-3a 채용 공고: 실제 PostgreSQL에서 동시 처리와 최소 권한을 확인한다.
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import {
  createPosting,
  deleteDraft,
  movePosting,
  type PostingInput,
  retentionSetting,
  setRetention,
  updatePosting,
  viewPosting,
} from "@/modules/ats";
import { withContext } from "@/modules/auth";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (markPid: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;

export async function atsPostgresCases(db: Db, blockedRace: Race) {
  const c = await setupAuthCompany(db);
  await withContext(
    db,
    c.tenantId,
    { kind: "system" },
    (tx) => startSubscription(tx, { module: "ats", startDate: TODAY, basis: "채용 PG 시험" }),
    { today: TODAY },
  );
  const input: PostingInput = {
    orgId: c.orgs.team1,
    jobCodeId: null,
    title: "경합 공고",
    employmentType: "regular",
    headcount: 1,
    workLocation: "서울",
    summary: "소개",
    responsibilities: ["업무"],
    requirements: [],
    preferred: [],
    conditions: "주 40시간",
    process: "",
    closesOn: null,
    form: {
      career: "optional",
      education: "off",
      coverLetter: "off",
      attachments: "off",
      questions: [],
    },
  };
  const loses = async (
    first: (tx: Tx) => Promise<unknown>,
    second: (tx: Tx) => Promise<unknown>,
  ) => {
    const results = await blockedRace(
      (ready, gate) =>
        c.as("hrAll", async (tx) => {
          await first(tx);
          ready();
          await gate;
        }),
      (mark) =>
        c.as("hrSales", async (tx) => {
          await mark(tx);
          await second(tx);
        }),
    );
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].status, "rejected");
    assert.match(String((results[1] as PromiseRejectedResult).reason), /그사이/);
  };

  // 1) 게시와 수정, 2) 수정과 삭제, 3) 마감과 수정이 겹치면 먼저 끝난 쪽만 반영된다.
  const { id } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await loses(
    (tx) => movePosting(tx, id, 1, "publish", 90),
    (tx) => updatePosting(tx, id, 1, { ...input, title: "보지 못한 내용" }),
  );
  const { id: draft } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await loses(
    (tx) => updatePosting(tx, draft, 1, { ...input, title: "살아남은 초안" }),
    (tx) => deleteDraft(tx, draft, 1),
  );
  await loses(
    (tx) => movePosting(tx, id, 2, "close"),
    (tx) => updatePosting(tx, id, 2, { ...input, title: "늦음", reason: "늦음", fairChange: true }),
  );
  const seen = await c.as("exec", (tx) => viewPosting(tx, id));
  assert.equal(seen.content.title, "경합 공고");
  assert.deepEqual(
    seen.history.map((h) => h.kind),
    ["close", "publish"],
  );

  // 4) 보관 기간을 처음 저장하는 두 요청이 겹쳐도 한 번만 반영된다.
  const saved = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await setRetention(tx, 60, 0);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        await setRetention(tx, 120, 0);
      }),
  );
  assert.equal(saved[0].status, "fulfilled");
  assert.match(String((saved[1] as PromiseRejectedResult).reason), /그사이/);
  assert.equal((await c.as("exec", (tx) => retentionSetting(tx))).days, 60);

  // 5) 보관 점검 역할은 회사 ID만 읽는다.
  const asOwner = (statement: ReturnType<typeof sql>) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      return tx.execute(statement);
    });
  for (const table of [sql`ats_settings`, sql`ats_postings`, sql`ats_posting_revisions`]) {
    const found = await asOwner(
      sql`select 1 from public.${table} where tenant_id = ${c.tenantId}::uuid`,
    );
    assert.ok(found.rows.length > 0);
    await assert.rejects(
      asOwner(sql`select * from public.${table}`),
      (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
    );
  }
  console.log("채용 공고 실제 잠금 경합4종(게시·삭제·마감·보관 기간)·보관 역할 최소 권한 통과");
}
