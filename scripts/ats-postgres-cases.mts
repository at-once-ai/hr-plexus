// 2-3a 채용 공고: 실제 PostgreSQL에서 동시 처리와 최소 권한을 확인한다.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { atsKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import {
  CareerIntake,
  createPosting,
  deleteDraft,
  moveApplicants,
  movePosting,
  type PostingInput,
  purgeUnconfirmedApplications,
  retentionSetting,
  setCareer,
  setRetention,
  updatePosting,
  viewPosting,
} from "@/modules/ats";
import { NOTICE_VERSION } from "@/modules/ats/client";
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

  // 5) 접수(2-3b): 접수와 공고 종료, 두 번 누른 확인이 겹쳐도 결과가 하나다.
  const keys = atsKeys({
    ATS_ACTIVE_KEY_VERSION: "v1",
    ATS_ENCRYPTION_KEYS: JSON.stringify({ v1: randomBytes(32).toString("base64") }),
    ATS_LOOKUP_KEY: randomBytes(32).toString("base64"),
  });
  const slug = `pg-${randomBytes(4).toString("hex")}`;
  await c.as("hrAll", (tx) => setCareer(tx, { slug, open: true, version: 1, confirmed: false }));
  const intake = new CareerIntake(db, { today: TODAY, sender: async () => "mocked", keys });
  const { id: open } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, open, 1, "publish", 60));
  const entry = (n: number) => ({
    postingId: open,
    version: 2,
    ticket: randomBytes(32).toString("base64url"),
    consent: true,
    notice: NOTICE_VERSION,
    application: {
      name: "합성지원자",
      email: `pg${n}@example.com`,
      phone: "010-0000-0000",
      career: "",
      education: "",
      coverLetter: "",
      answers: [],
    },
  });
  const link = async (n: number) => {
    const request = entry(n);
    await intake.apply(slug, `192.0.2.${n}`, request);
    const sent = await intake.finish(slug, request.ticket, request.application.email, 0);
    return String(sent.testPath).split("#token=")[1];
  };
  const received = async () => (await c.as("exec", (tx) => viewPosting(tx, open))).received;

  // 같은 표로 동시에 다섯 번 내도 지원서는 하나다.
  const twin = entry(1);
  await Promise.allSettled(
    Array.from({ length: 5 }, (_, i) => intake.apply(slug, `192.0.2.1${i}`, twin)),
  );
  const rows = await db.execute(
    sql`select count(*)::int as n from ats_applications where posting_id = ${open}`,
  );
  assert.equal((rows.rows[0] as { n: number }).n, 1);

  const twice = await link(2);
  const confirmed = await Promise.all(Array.from({ length: 5 }, () => intake.confirm(slug, twice)));
  assert.equal(confirmed.length, 5);
  assert.equal(await received(), 1);
  const audits = await db.execute(
    sql`select count(*)::int as n from audit_logs where action = 'ats.application.receive' and detail->>'postingId' = ${open}`,
  );
  assert.equal((audits.rows[0] as { n: number }).n, 1);

  // 종료가 먼저 끝나면 기다리던 확인은 접수되지 않는다.
  const { id: ending } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, ending, 1, "publish", 60));
  const late = { ...entry(3), postingId: ending };
  await intake.apply(slug, "192.0.2.3", late);
  const lateSent = await intake.finish(slug, late.ticket, late.application.email, 0);
  const lateLink = String(lateSent.testPath).split("#token=")[1];
  await c.as("hrAll", (tx) => movePosting(tx, ending, 2, "close"));
  const race = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await movePosting(tx, ending, 3, "end");
        ready();
        await gate;
      }),
    (mark) =>
      withContext(
        db,
        c.tenantId,
        { kind: "system" },
        async (tx) => {
          await mark(tx);
          await tx.execute(
            sql`update ats_applications set status = 'received' where posting_id = ${ending}`,
          );
        },
        { today: TODAY },
      ),
  );
  assert.equal(race[0].status, "fulfilled");
  assert.equal(race[1].status, "rejected");
  await assert.rejects(intake.confirm(slug, lateLink), /접수가 끝났거나/);

  // 실제 확인 요청과 종료를 함께 보내도 하나만 되고, 진 쪽은 알아볼 수 있는 안내를 받는다.
  for (let n = 5; n < 9; n++) {
    const { id: both } = await c.as("hrAll", (tx) => createPosting(tx, input));
    await c.as("hrAll", (tx) => movePosting(tx, both, 1, "publish", 60));
    const one = { ...entry(n), postingId: both };
    await intake.apply(slug, `192.0.2.${n}`, one);
    const mail = await intake.finish(slug, one.ticket, one.application.email, 0);
    await c.as("hrAll", (tx) => movePosting(tx, both, 2, "close"));
    const [confirmed, ended] = await Promise.allSettled([
      intake.confirm(slug, String(mail.testPath).split("#token=")[1]),
      c.as("hrAll", (tx) => movePosting(tx, both, 3, "end")),
    ]);
    assert.notEqual(confirmed.status, ended.status);
    const lost = [confirmed, ended].find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.match(String(lost.reason), /접수가 끝났거나|종료할 수 없습니다/);
  }

  // 확인이 먼저 끝나면 기다리던 종료는 막힌다.
  const { id: kept } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, kept, 1, "publish", 60));
  const early = { ...entry(4), postingId: kept };
  await intake.apply(slug, "192.0.2.4", early);
  await intake.finish(slug, early.ticket, early.application.email, 0);
  await c.as("hrAll", (tx) => movePosting(tx, kept, 2, "close"));
  const reverse = await blockedRace(
    (ready, gate) =>
      withContext(
        db,
        c.tenantId,
        { kind: "system" },
        async (tx) => {
          await tx.execute(
            sql`update ats_applications set status = 'received' where posting_id = ${kept}`,
          );
          ready();
          await gate;
        },
        { today: TODAY },
      ),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        await movePosting(tx, kept, 3, "end");
      }),
  );
  assert.equal(reverse[0].status, "fulfilled");
  assert.equal(reverse[1].status, "rejected");
  assert.equal(await purgeUnconfirmedApplications(db), 0);

  // 7) 두 HR이 같은 지원자들을 서로 다른 순서로 함께 옮겨도 멈추지 않고 한쪽만 된다.
  const { id: busy } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, busy, 1, "publish", 60));
  for (let n = 20; n < 26; n++) {
    const one = { ...entry(n), postingId: busy };
    await intake.apply(slug, `192.0.2.${n}`, one);
    const mail = await intake.finish(slug, one.ticket, one.application.email, 0);
    await intake.confirm(slug, String(mail.testPath).split("#token=")[1]);
  }
  const stagesNow = async () =>
    (
      await c.as("hrAll", (tx) =>
        tx.execute(
          sql`select id, stage, stage_version as version from ats_applications where posting_id = ${busy} order by id`,
        ),
      )
    ).rows as { id: string; stage: string; version: number }[];
  const people = await stagesNow();
  assert.equal(people.length, 6);
  for (const [version, stages] of [
    [0, ["document", "interview"]],
    [1, ["final", "rejected"]],
  ] as const) {
    const targets = people.map(({ id }) => ({ id, version }));
    const moves = await Promise.allSettled([
      c.as("hrAll", (tx) => moveApplicants(tx, busy, targets, stages[0])),
      c.as("hrSales", (tx) => moveApplicants(tx, busy, [...targets].reverse(), stages[1])),
    ]);
    assert.deepEqual(moves.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    const lost = moves.find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.match(String(lost.reason), /그사이/);
    // 진 쪽이 옮긴 사람이 섞여 남지 않는다.
    const after = await stagesNow();
    assert.equal(new Set(after.map((a) => `${a.stage}:${a.version}`)).size, 1);
    assert.equal(after[0].version, version + 1);
  }

  // 8) 보관 점검 역할은 회사 ID만 읽는다.
  const asOwner = (statement: ReturnType<typeof sql>) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      return tx.execute(statement);
    });
  for (const table of [
    sql`ats_settings`,
    sql`ats_postings`,
    sql`ats_posting_revisions`,
    sql`ats_applications`,
    sql`ats_career_slugs`,
    sql`ats_application_events`,
  ]) {
    const found = await asOwner(
      sql`select 1 from public.${table} where tenant_id = ${c.tenantId}::uuid`,
    );
    assert.ok(found.rows.length > 0);
    await assert.rejects(
      asOwner(sql`select * from public.${table}`),
      (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501",
    );
  }
  console.log(
    "채용 공고 실제 잠금 경합4종(게시·삭제·마감·보관 기간)·접수 경합4종(중복 제출·중복 확인·종료 선후)·지원자 단계 동시 이동·보관 역할 최소 권한 통과",
  );
}
