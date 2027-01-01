// 2-3a 채용 공고: 실제 PostgreSQL에서 동시 처리와 최소 권한을 확인한다.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { atsKeys } from "@/config/env";
import type { Db, Tx } from "@/db/client";
import {
  addPhoto,
  assignInterviewers,
  CareerIntake,
  changeInterviewer,
  createPosting,
  deleteDraft,
  endAssignment,
  hoursDesk,
  InterviewLink,
  moveApplicants,
  movePosting,
  normalizePicture,
  type PostingInput,
  proposeTimes,
  purgeUnconfirmedApplications,
  recordDirectNotice,
  retentionSetting,
  saveDraft,
  saveHours,
  saveNoticeTemplate,
  saveTemplate,
  scheduleDesk,
  sendNotices,
  setBrand,
  setCareer,
  setCover,
  setInterviewPlan,
  setPostingInterviewers,
  setRetention,
  setStages,
  stageEditor,
  submitEvaluation,
  undoMove,
  updatePosting,
  viewPosting,
} from "@/modules/ats";
import { addMinutes, NO_CRITERIA, NOTICE_VERSION } from "@/modules/ats/client";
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
    tagline: "",
    sections: ["company", "team", "benefits", "space"],
    teamIntro: "",
    spaceIntro: "",
    criteria: NO_CRITERIA,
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

  // 2-3h-4) 대표 이미지와 회사 꾸미기를 처음 저장하는 두 요청이 겹쳐도 한 번만 반영된다.
  const { id: dressed } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await loses(
    (tx) => setCover(tx, dressed, 0, { preset: 2 }),
    (tx) => setCover(tx, dressed, 0, { preset: 3 }),
  );
  const dressing = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await setBrand(tx, {
          color: "#2f5bea",
          intro: "",
          benefits: [{ icon: "flexible", name: "", detail: "" }],
          version: 0,
        });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        await setBrand(tx, { color: "#0f7b5f", intro: "", benefits: [], version: 0 });
      }),
  );
  assert.equal(dressing[0].status, "fulfilled");
  assert.match(String((dressing[1] as PromiseRejectedResult).reason), /그사이/);
  // 화면에서 본 회사 꾸미기가 옛것이면 게시하지 않고, 게시하면 그때의 복지를 고정한다.
  await assert.rejects(
    c.as("hrAll", (tx) => movePosting(tx, dressed, 1, "publish", 60, 0)),
    /복지 설정이 바뀌었습니다/,
  );
  await c.as("hrAll", (tx) => movePosting(tx, dressed, 1, "publish", 60, 1));
  const look = await c.as("exec", (tx) => viewPosting(tx, dressed));
  assert.deepEqual([look.shared.benefits[0].name, look.cover.preset], ["유연한 출퇴근", 2]);
  assert.deepEqual(look.flow, ["서류", "면접", "최종", "최종 합격"]);

  // 2-3h-5) 사진: 같은 화면에서 겹친 올리기는 하나만 남고, 직접 넣어도 20장을 넘지 못한다.
  const image = await normalizePicture(
    "photo",
    await sharp({ create: { width: 40, height: 30, channels: 3, background: "#456" } })
      .png()
      .toBuffer(),
  );
  const space = { section: "space", image };
  const { id: album } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await loses(
    (tx) => addPhoto(tx, album, 0, space),
    (tx) => addPhoto(tx, album, 0, space),
  );
  await c.as("hrAll", async (tx) => {
    for (let n = 1; n < 19; n++) await addPhoto(tx, album, n, space);
  });
  const put = (tx: Tx) =>
    tx.execute(
      sql`insert into ats_posting_photos (posting_id, section, position, image) values (${album}, 'space', 50, ${image})`,
    );
  const twentieth = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await put(tx);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        await put(tx);
      }),
  );
  assert.deepEqual(
    twentieth.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  assert.equal((await c.as("hrAll", (tx) => viewPosting(tx, album))).photos.length, 20);
  // 아직 저장이 끝나지 않은 회사 소개는 게시에 섞이지 않는다. 화면에서 본 내용으로 고정하고 다르다고 알린다.
  await c.as("hrAll", async (tx) => {
    await setBrand(tx, { color: "#2f5bea", intro: "새 소개", benefits: [], version: 1 });
    await c.as("hrAll", (other) => movePosting(other, album, 1, "publish", 60, 1));
  });
  const fixed = await c.as("hrAll", (tx) => viewPosting(tx, album));
  assert.deepEqual(
    [fixed.shared.companyIntro, fixed.shared.benefits.length, fixed.sharedOutdated],
    ["", 1, true],
  );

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
  await c.as("hrAll", (tx) => movePosting(tx, open, 1, "publish", 60, 2));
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
  const submit = (one: ReturnType<typeof entry>) =>
    intake.finish(slug, one.ticket, one.application.email, 0);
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

  // 내기를 동시에 다섯 번 눌러도 접수는 하나이고 메일은 세 번까지다. 확인이 겹쳐도 한 번만 남는다.
  const twice = entry(2);
  await intake.apply(slug, "192.0.2.2", twice);
  const pressed = await Promise.allSettled(Array.from({ length: 5 }, () => submit(twice)));
  const sent = pressed.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  assert.deepEqual(sent.map((r) => r.left).sort(), [0, 1, 2]);
  assert.equal(await received(), 1);
  const link = String(sent.find((r) => r.left === 0)?.testPath).split("#token=")[1];
  const confirmed = await Promise.all(Array.from({ length: 5 }, () => intake.confirm(slug, link)));
  assert.equal(confirmed.length, 5);
  assert.equal(await received(), 1);
  const audits = await db.execute(
    sql`select count(*)::int as n from audit_logs where action = 'ats.application.receive' and detail->>'postingId' = ${open}`,
  );
  assert.equal((audits.rows[0] as { n: number }).n, 1);

  // 종료가 먼저 끝나면 기다리던 제출은 접수되지 않는다.
  const { id: ending } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, ending, 1, "publish", 60, 2));
  const late = { ...entry(3), postingId: ending };
  await intake.apply(slug, "192.0.2.3", late);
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
            sql`update ats_applications set status = 'received', link_hash = repeat('a', 64) where posting_id = ${ending}`,
          );
        },
        { today: TODAY },
      ),
  );
  assert.equal(race[0].status, "fulfilled");
  assert.equal(race[1].status, "rejected");
  await assert.rejects(submit(late), /접수가 끝났거나/);

  // 실제 제출과 종료를 함께 보내도 하나만 되고, 진 쪽은 알아볼 수 있는 안내를 받는다.
  for (let n = 5; n < 9; n++) {
    const { id: both } = await c.as("hrAll", (tx) => createPosting(tx, input));
    await c.as("hrAll", (tx) => movePosting(tx, both, 1, "publish", 60, 2));
    const one = { ...entry(n), postingId: both };
    await intake.apply(slug, `192.0.2.${n}`, one);
    await c.as("hrAll", (tx) => movePosting(tx, both, 2, "close"));
    const [submitted, ended] = await Promise.allSettled([
      submit(one),
      c.as("hrAll", (tx) => movePosting(tx, both, 3, "end")),
    ]);
    assert.notEqual(submitted.status, ended.status);
    const lost = [submitted, ended].find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.match(String(lost.reason), /접수가 끝났거나|종료할 수 없습니다/);
  }

  // 제출이 먼저 끝나면 기다리던 종료는 막힌다.
  const { id: kept } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, kept, 1, "publish", 60, 2));
  const early = { ...entry(4), postingId: kept };
  await intake.apply(slug, "192.0.2.4", early);
  await c.as("hrAll", (tx) => movePosting(tx, kept, 2, "close"));
  const reverse = await blockedRace(
    (ready, gate) =>
      withContext(
        db,
        c.tenantId,
        { kind: "system" },
        async (tx) => {
          await tx.execute(
            sql`update ats_applications set status = 'received', link_hash = repeat('b', 64) where posting_id = ${kept}`,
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
  await c.as("hrAll", (tx) => movePosting(tx, busy, 1, "publish", 60, 2));
  for (let n = 20; n < 26; n++) {
    const one = { ...entry(n), postingId: busy };
    await intake.apply(slug, `192.0.2.${n}`, one);
    await submit(one);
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

  // 8) 면접(2-3c-2): 배정·기준 변경·단계 이동·평가가 겹쳐도 규칙이 깨지지 않는다.
  const { id: talk } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, talk, 1, "publish", 60, 2));
  const guests: string[] = [];
  for (let n = 30; n < 33; n++) {
    const one = { ...entry(n), postingId: talk };
    await intake.apply(slug, `192.0.2.${n}`, one);
    await submit(one);
  }
  const guestRows = await db.execute(
    sql`select id from ats_applications where posting_id = ${talk} order by id`,
  );
  for (const { id: guest } of guestRows.rows as { id: string }[]) {
    guests.push(guest);
    await c.as("hrAll", (tx) => moveApplicants(tx, talk, [{ id: guest, version: 0 }], "interview"));
  }
  const plan = { items: [{ name: "직무", guide: "" }] };
  await c.as("hrAll", (tx) => setInterviewPlan(tx, talk, 0, plan));
  const PEOPLE: Record<string, string> = {
    나영업: c.users.a1,
    김일팀: c.users.lead1,
    바마케: c.users.m2,
    강본부: c.users.divHead,
  };
  const assign = (tx: Tx, person: string, applicationId: string, posting = talk) =>
    assignInterviewers(tx, posting, {
      round: 1,
      userIds: [PEOPLE[person]],
      applicationIds: [applicationId],
    });
  const rejected = (result: PromiseSettledResult<unknown>, pattern: RegExp) => {
    assert.equal(result.status, "rejected");
    assert.match(String((result as PromiseRejectedResult).reason), pattern);
  };
  await c.as("hrAll", (tx) => assign(tx, "나영업", guests[0]));
  // 단계 이동이 먼저 끝나면 기다리던 배정은 막힌다.
  const moveRace = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await moveApplicants(tx, talk, [{ id: guests[1], version: 1 }], "final");
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        await assign(tx, "나영업", guests[1]);
      }),
  );
  assert.equal(moveRace[0].status, "fulfilled");
  rejected(moveRace[1], /그사이/);
  // 지원자 이동이 먼저 끝나면 기다리던, 그 단계 지우기는 막힌다.
  const editStages = async (tx: Tx, task: boolean) => {
    const { version, stages } = await stageEditor(tx, talk);
    const rest = stages.filter((s) => s.kind !== "task");
    await setStages(tx, talk, version, [
      ...rest,
      ...(task ? [{ id: "", name: "과제", kind: "task" }] : []),
    ]);
  };
  await c.as("hrAll", (tx) => editStages(tx, true));
  const task = (await c.as("hrAll", (tx) => stageEditor(tx, talk))).stages.at(-1)?.id ?? "";
  const stageRace = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await moveApplicants(tx, talk, [{ id: guests[1], version: 2 }], task);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        await editStages(tx, false);
      }),
  );
  assert.equal(stageRace[0].status, "fulfilled");
  rejected(stageRace[1], /그사이/);
  // 단계 지우기가 먼저 끝나면 기다리던, 그 단계로의 이동은 막힌다.
  await c.as("hrAll", (tx) => undoMove(tx, talk, { id: guests[1], version: 3 }, false));
  const removeRace = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await editStages(tx, false);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        await moveApplicants(tx, talk, [{ id: guests[1], version: 4 }], task);
      }),
  );
  assert.equal(removeRace[0].status, "fulfilled");
  rejected(removeRace[1], /그사이/);
  // 두 HR이 같은 사람을 함께 배정해도 배정은 하나다.
  const both = await Promise.allSettled([
    c.as("hrAll", (tx) => assign(tx, "나영업", guests[2])),
    c.as("hrSales", (tx) => assign(tx, "나영업", guests[2])),
  ]);
  assert.deepEqual(both.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  const assignmentOf = async (application: string) =>
    (
      (
        await db.execute(
          sql`select id from ats_interview_assignments where application_id = ${application}`,
        )
      ).rows as { id: string }[]
    ).map((x) => x.id);
  const evaluate = (tx: Tx, assignment: string, version = 2) =>
    tx.execute(
      sql`insert into ats_evaluations (assignment_id, posting_id, items_version, sealed) values (${assignment}, ${talk}, ${version}, '{}')`,
    );
  // 배정 종료가 먼저 끝나면 기다리던 평가는 저장되지 않는다.
  const [endedId, ...extra] = await assignmentOf(guests[2]);
  assert.equal(extra.length, 0);
  const endRace = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await endAssignment(tx, talk, endedId);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        await evaluate(tx, endedId);
      }),
  );
  assert.equal(endRace[0].status, "fulfilled");
  assert.equal(endRace[1].status, "rejected");
  const lost = (endRace[1] as PromiseRejectedResult).reason;
  assert.equal(lost.cause?.code ?? lost.code, "42501");
  // 항목 변경이 먼저 끝나면 기다리던, 옛 항목으로 쓴 평가는 저장되지 않는다.
  const [keptId] = await assignmentOf(guests[0]);
  const itemRace = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await setInterviewPlan(tx, talk, 1, { ...plan, items: [{ name: "협업", guide: "" }] });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        await evaluate(tx, keptId, 1);
      }),
  );
  assert.equal(itemRace[0].status, "fulfilled");
  assert.equal(itemRace[1].status, "rejected");
  const stale = (itemRace[1] as PromiseRejectedResult).reason;
  assert.equal(stale.cause?.constraint ?? stale.constraint, "ats_evaluation_items_changed");
  // 평가가 먼저 끝나면 기다리던 항목 변경은 저장하지 않고 먼저 묻는다.
  const { id: solo } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, solo, 1, "publish", 60, 2));
  const last = { ...entry(33), postingId: solo };
  await intake.apply(slug, "192.0.2.33", last);
  await submit(last);
  const [soloGuest] = (
    await db.execute(sql`select id from ats_applications where posting_id = ${solo}`)
  ).rows as { id: string }[];
  await c.as("hrAll", async (tx) => {
    await moveApplicants(tx, solo, [{ id: soloGuest.id, version: 0 }], "interview");
    await setInterviewPlan(tx, solo, 0, plan);
    await assign(tx, "나영업", soloGuest.id, solo);
  });
  const [soloId] = await assignmentOf(soloGuest.id);
  const lockRace = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        await evaluate(tx, soloId, 1);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        await setInterviewPlan(tx, solo, 1, { ...plan, items: [{ name: "늦음", guide: "" }] });
      }),
  );
  assert.equal(lockRace[0].status, "fulfilled");
  rejected(lockRace[1], /확인이 필요/);
  // 임시 저장과 제출·배정 종료가 겹쳐도 교착이 없고, 낸 뒤에는 초안이 남지 않는다.
  const writer = randomUUID();
  const written = { itemsVersion: 1, scores: [{ score: 3, note: "근거" }], comment: "" };
  const seat = async (who: "lead1" | "m2" | "divHead", person: string) => {
    await c.as("hrAll", (tx) => assign(tx, person, soloGuest.id, solo));
    const { rows } = await db.execute(
      sql`select id from ats_interview_assignments where application_id = ${soloGuest.id} and user_id = ${c.users[who]}`,
    );
    const { id } = rows[0] as { id: string };
    const save = (tx: Tx) => saveDraft(tx, id, { version: 0, writer, ...written }, keys);
    await c.as(who, save);
    return { id, save };
  };
  const draftsOf = async (id: string) =>
    (await db.execute(sql`select 1 from ats_evaluation_drafts where assignment_id = ${id}`)).rows
      .length;
  const sooner = await seat("lead1", "김일팀");
  const draftFirst = await blockedRace(
    (ready, gate) =>
      c.as("lead1", async (tx) => {
        await sooner.save(tx);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("lead1", async (tx) => {
        await mark(tx);
        await submitEvaluation(tx, sooner.id, written, keys);
      }),
  );
  assert.deepEqual(
    draftFirst.map((x) => x.status),
    ["fulfilled", "fulfilled"],
  );
  assert.equal(await draftsOf(sooner.id), 0);
  const tardy = await seat("m2", "바마케");
  const submitFirst = await blockedRace(
    (ready, gate) =>
      c.as("m2", async (tx) => {
        await submitEvaluation(tx, tardy.id, written, keys);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("m2", async (tx) => {
        await mark(tx);
        await tardy.save(tx);
      }),
  );
  assert.equal(submitFirst[0].status, "fulfilled");
  rejected(submitFirst[1], /이미 평가를 냈습니다/);
  assert.equal(await draftsOf(tardy.id), 0);
  const gone = await seat("divHead", "강본부");
  const endFirst = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await endAssignment(tx, solo, gone.id);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("divHead", async (tx) => {
        await mark(tx);
        await gone.save(tx);
      }),
  );
  assert.equal(endFirst[0].status, "fulfilled");
  rejected(endFirst[1], /배정이 끝났거나/);
  await c.as("hrAll", (tx) =>
    saveTemplate(tx, solo, { planVersion: 1, name: "경합 서식", overwrite: false }),
  );

  // 평가가 먼저 끝나면 단계 이동이 기다렸다가 되고, 평가는 남고 배정은 끝난다.
  const keepRace = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        await evaluate(tx, keptId);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        await moveApplicants(tx, talk, [{ id: guests[0], version: 1 }], "final");
      }),
  );
  assert.deepEqual(
    keepRace.map((x) => x.status),
    ["fulfilled", "fulfilled"],
  );
  const left = await db.execute(
    sql`select m.ended_at is not null as ended, e.assignment_id is not null as evaluated
      from ats_interview_assignments m left join ats_evaluations e on e.assignment_id = m.id
      where m.id = ${keptId}`,
  );
  assert.deepEqual(left.rows, [{ ended: true, evaluated: true }]);

  // 배정이 먼저면 단계 이동이 기다렸다가 되고, 방금 한 배정도 끝난다.
  const lateRace = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await assign(tx, "나영업", guests[2]);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        await moveApplicants(tx, talk, [{ id: guests[2], version: 1 }], "final");
      }),
  );
  assert.deepEqual(
    lateRace.map((x) => x.status),
    ["fulfilled", "fulfilled"],
  );
  const alive = await db.execute(
    sql`select 1 from ats_interview_assignments where application_id = ${guests[2]} and ended_at is null`,
  );
  assert.equal(alive.rows.length, 0);

  // 내는 중인 평가가 있으면 되돌리기가 기다렸다가, 이유가 없다고 거절된다.
  const lateGuest = { ...entry(34), postingId: talk };
  await intake.apply(slug, "192.0.2.34", lateGuest);
  await submit(lateGuest);
  const [fresh] = (
    await db.execute(
      sql`select id from ats_applications where posting_id = ${talk} order by created_at desc limit 1`,
    )
  ).rows as { id: string }[];
  await c.as("hrAll", async (tx) => {
    await moveApplicants(tx, talk, [{ id: fresh.id, version: 0 }], "interview");
    await assign(tx, "나영업", fresh.id);
  });
  const [freshId] = await assignmentOf(fresh.id);
  const undoRace = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        await evaluate(tx, freshId);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        await undoMove(tx, talk, { id: fresh.id, version: 1 }, false);
      }),
  );
  assert.equal(undoRace[0].status, "fulfilled");
  rejected(undoRace[1], /이유/);

  // 2-3h-3 명단·교체·항목 변경이 겹쳐도 면접관이 사라지거나 옛 항목의 평가가 남지 않는다.
  const { id: duo } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, duo, 1, "publish", 60, 2));
  const duoEntry = { ...entry(35), postingId: duo };
  await intake.apply(slug, "192.0.2.35", duoEntry);
  await submit(duoEntry);
  const [duoGuest] = (
    await db.execute(sql`select id from ats_applications where posting_id = ${duo}`)
  ).rows as { id: string }[];
  const { a1, lead1, m2 } = c.users;
  await c.as("hrAll", async (tx) => {
    await setInterviewPlan(tx, duo, 0, plan);
    await setPostingInterviewers(tx, duo, { rounds: [1], before: [], after: [a1] });
  });
  const live = async () =>
    (
      await db.execute(
        sql`select id, user_id from ats_interview_assignments where application_id = ${duoGuest.id} and ended_at is null`,
      )
    ).rows as { id: string; user_id: string }[];
  // 명단 바꾸기가 먼저면 기다리던 이동은 새 명단으로 배정한다.
  const staffRace = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await setPostingInterviewers(tx, duo, { rounds: [1], before: [a1], after: [a1, lead1] });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        await moveApplicants(tx, duo, [{ id: duoGuest.id, version: 0 }], "interview");
      }),
  );
  assert.deepEqual(
    staffRace.map((x) => x.status),
    ["fulfilled", "fulfilled"],
  );
  const seats = new Map((await live()).map((x) => [x.user_id, x.id]));
  assert.deepEqual([...seats.keys()].sort(), [a1, lead1].sort());
  const leaving = (tx: Tx, user: string, kind = "leave", to = "") =>
    changeInterviewer(tx, seats.get(user) ?? "", { kind, to, reason: "출장" }, keys);
  // HR이 남은 면접관의 배정을 끝내는 중이면 빠지기가 기다렸다가 거절된다.
  const lastRace = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await endAssignment(tx, duo, seats.get(lead1) ?? "");
        ready();
        await gate;
      }),
    (mark) =>
      c.as("a1", async (tx) => {
        await mark(tx);
        await leaving(tx, a1);
      }),
  );
  assert.equal(lastRace[0].status, "fulfilled");
  rejected(lastRace[1], /마지막 면접관/);
  await c.as("hrAll", (tx) => assign(tx, "김일팀", duoGuest.id, duo));
  // 두 면접관이 함께 빠져도 한 명은 남는다.
  const leaveRace = await blockedRace(
    (ready, gate) =>
      c.as("a1", async (tx) => {
        await leaving(tx, a1);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("lead1", async (tx) => {
        await mark(tx);
        await leaving(tx, lead1);
      }),
  );
  assert.equal(leaveRace[0].status, "fulfilled");
  rejected(leaveRace[1], /마지막 면접관/);
  // 쓰기 시작한 것이 먼저면 기다리던 교체는 막힌다.
  const leadSeat = seats.get(lead1) ?? "";
  const startRace = await blockedRace(
    (ready, gate) =>
      c.as("lead1", async (tx) => {
        await saveDraft(tx, leadSeat, { version: 0, writer, ...written }, keys);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        await leaving(tx, lead1, "replace", m2);
      }),
  );
  assert.equal(startRace[0].status, "fulfilled");
  rejected(startRace[1], /쓰기 시작한/);
  // 항목 바꾸기가 먼저면 기다리던 임시 저장은 옛 항목의 초안을 되살리지 않는다.
  const draftRace = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await setInterviewPlan(
          tx,
          duo,
          1,
          { items: [{ name: "협업", guide: "" }] },
          { drafts: 1, submitted: 0 },
        );
        ready();
        await gate;
      }),
    (mark) =>
      c.as("lead1", async (tx) => {
        await mark(tx);
        await saveDraft(tx, leadSeat, { version: 1, writer, ...written }, keys);
      }),
  );
  assert.equal(draftRace[0].status, "fulfilled");
  rejected(draftRace[1], /평가 항목이 바뀌었습니다/);
  assert.equal(await draftsOf(leadSeat), 0);
  // 넘기기가 먼저면 기다리던 제출은 저장되지 않는다.
  const handRace = await blockedRace(
    (ready, gate) =>
      c.as("lead1", async (tx) => {
        await leaving(tx, lead1, "replace", m2);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("lead1", async (tx) => {
        await mark(tx);
        await submitEvaluation(tx, leadSeat, { ...written, itemsVersion: 2 }, keys);
      }),
  );
  assert.equal(handRace[0].status, "fulfilled");
  assert.equal(handRace[1].status, "rejected");
  assert.deepEqual(
    (await live()).map((x) => x.user_id),
    [m2],
  );

  // 두 HR이 같은 두 사람을 반대 순서로 골라 함께 배정해도 교착이 없다.
  const pair = (userIds: string[]) => (tx: Tx) =>
    assignInterviewers(tx, duo, { round: 1, userIds, applicationIds: [duoGuest.id] });
  const crossed = await Promise.allSettled([
    c.as("hrAll", pair([a1, lead1])),
    c.as("hrSales", pair([lead1, a1])),
  ]);
  assert.deepEqual(crossed.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  rejected(crossed.find((x) => x.status === "rejected") as PromiseRejectedResult, /모두 이미/);

  // 8-2) 안내 메일(2-3d-1): 두 HR이 반대 순서로 함께 보내도 교착 없이 한 번만 나가고, 보내는 결과는 바뀌지 않는다.
  const { id: told } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, told, 1, "publish", 60, 2));
  for (const n of [90, 91]) {
    const one = { ...entry(n), postingId: told };
    await intake.apply(slug, `192.0.2.${n}`, one);
    await submit(one);
  }
  const losers = (
    await db.execute<{ id: string }>(
      sql`select id from ats_applications where posting_id = ${told} order by id`,
    )
  ).rows.map((x) => ({ id: x.id, version: 0 }));
  await c.as("hrAll", (tx) => moveApplicants(tx, told, losers, "rejected"));
  const targets = losers.map((x) => ({ ...x, version: 1, seen: "" }));
  let mails = 0;
  const tell = (who: "hrAll" | "hrSales", list: typeof targets) =>
    sendNotices(
      (fn) => c.as(who, fn),
      told,
      { kind: "rejected", targets: list, subject: "결과", body: "{이름} 님", unconfirmed: true },
      async () => {
        mails++;
        return "mocked";
      },
      keys,
    );
  const twoSends = await Promise.allSettled([
    tell("hrAll", targets),
    tell("hrSales", [...targets].reverse()),
  ]);
  assert.deepEqual(twoSends.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  rejected(twoSends.find((x) => x.status === "rejected") as PromiseRejectedResult, /그사이/);
  assert.equal(mails, 2);
  // 보내는 중인 결과를 바꾸려 하면 기다렸다가 막힌다.
  const { id: mid } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, mid, 1, "publish", 60, 2));
  const waiting = { ...entry(92), postingId: mid };
  await intake.apply(slug, "192.0.2.92", waiting);
  await submit(waiting);
  const [guest] = (
    await db.execute<{ id: string }>(sql`select id from ats_applications where posting_id = ${mid}`)
  ).rows;
  await c.as("hrAll", (tx) => moveApplicants(tx, mid, [{ id: guest.id, version: 0 }], "rejected"));
  const held = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await tx.execute(
          sql`insert into ats_notices (application_id, kind, stage_version, sealed) values (${guest.id}, 'rejected', 1, '{}')`,
        );
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        await undoMove(tx, mid, { id: guest.id, version: 1 }, false);
      }),
  );
  assert.equal(held[0].status, "fulfilled");
  rejected(held[1] as PromiseRejectedResult, /이미 알린 결과/);
  // 한 HR은 메일을 보내고 다른 HR은 직접 알렸음을 남기면 먼저 잡은 쪽만 된다.
  const { id: phone } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, phone, 1, "publish", 60, 2));
  const caller = { ...entry(94), postingId: phone };
  await intake.apply(slug, "192.0.2.94", caller);
  await submit(caller);
  const [callee] = (
    await db.execute<{ id: string }>(
      sql`select id from ats_applications where posting_id = ${phone}`,
    )
  ).rows;
  await c.as("hrAll", (tx) =>
    moveApplicants(tx, phone, [{ id: callee.id, version: 0 }], "rejected"),
  );
  const same = { id: callee.id, version: 1, seen: "", kind: "rejected" };
  const directRace = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await recordDirectNotice(tx, phone, { ...same, memo: "전화" }, keys);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        await tx.execute(
          sql`insert into ats_notices (application_id, kind, stage_version, sealed) values (${callee.id}, 'rejected', 1, '{}')`,
        );
      }),
  );
  assert.equal(directRace[0].status, "fulfilled");
  const beaten = (directRace[1] as PromiseRejectedResult).reason;
  assert.equal(beaten?.cause?.code ?? beaten?.code, "23505");
  await c.as("hrAll", (tx) =>
    saveNoticeTemplate(tx, "delay", { subject: "지연", body: "안내", version: 0 }),
  );

  // 8-2) 면접 시간(2-3d-2): 같은 시간을 두 사람이 고르면 한 사람만, 재제안과 선택은 선후대로
  const { id: meet } = await c.as("hrAll", (tx) => createPosting(tx, input));
  await c.as("hrAll", (tx) => movePosting(tx, meet, 1, "publish", 60, 2));
  await c.as("hrAll", (tx) =>
    setInterviewPlan(tx, meet, 0, {
      items: [{ name: "협업", guide: "", questions: [], anchors: ["", "", ""], skip: [] }],
    }),
  );
  for (const n of [95, 96]) {
    const one = { ...entry(n), postingId: meet };
    await intake.apply(slug, `192.0.2.${n}`, one);
    await submit(one);
  }
  const invited = (
    await db.execute<{ id: string }>(
      sql`select id from ats_applications where posting_id = ${meet}`,
    )
  ).rows.map((x) => x.id);
  const talkStage = (await c.as("hrAll", (tx) => stageEditor(tx, meet))).stages.find(
    (x) => x.kind === "interview",
  );
  await c.as("hrAll", (tx) =>
    moveApplicants(
      tx,
      meet,
      invited.map((id) => ({ id, version: 0 })),
      String(talkStage?.id),
    ),
  );
  await c.as("hrAll", (tx) =>
    assignInterviewers(tx, meet, { round: 1, userIds: [c.users.lead1], applicationIds: invited }),
  );
  const week = (await c.as("lead1", (tx) => hoursDesk(tx, ""))).weeks[1];
  const slot = (day: number, time: string) =>
    `${addMinutes(`${week}T00:00`, day * 1440).slice(0, 10)}T${time}`;
  await c.as("lead1", (tx) =>
    saveHours(tx, { week, hours: [slot(0, "10:00"), slot(0, "10:30"), slot(1, "10:00")] }),
  );
  const offer = async (ids: string[], starts: string[]) => {
    const desk = await c.as("hrAll", (tx) => scheduleDesk(tx, meet, 1, keys));
    return proposeTimes(
      (fn) => c.as("hrAll", fn),
      meet,
      {
        round: 1,
        targets: ids.map((id) => {
          const p = desk?.people.find((x) => x.id === id);
          return {
            id,
            version: p?.version ?? 0,
            seen: p?.seen ?? "",
            status: p?.schedule?.status ?? "",
          };
        }),
        minutes: 60,
        starts,
        replyDays: 3,
        place: "회의실",
        message: "",
        outside: starts,
        unconfirmed: true,
      },
      async () => "mocked",
      keys,
    );
  };
  const tokens = (made: Awaited<ReturnType<typeof offer>>) =>
    made.links.map((x) => x.path.split("#token=")[1]);
  const guestLink = new InterviewLink(db, { today: TODAY, sender: async () => "mocked", keys });
  for (let round = 0; round < 5; round++) {
    const pair = tokens(await offer(invited, [slot(0, "10:00"), slot(1, "10:00")]));
    const both = await Promise.allSettled(pair.map((x) => guestLink.book(x, slot(0, "10:00"))));
    assert.deepEqual(both.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
    rejected(both.find((x) => x.status === "rejected") as PromiseRejectedResult, /방금 다른 분/);
  }
  // HR의 재제안, 지원자의 선택, 면접관의 시간 빼기가 한꺼번에 와도 서로 기다리다 멈추지 않는다.
  for (let round = 0; round < 8; round++) {
    const pair = tokens(await offer(invited, [slot(0, "10:00"), slot(1, "10:00")]));
    const mixed = await Promise.allSettled([
      guestLink.book(pair[0], slot(0, "10:00")),
      offer(invited, [slot(0, "10:00")]),
      guestLink.ask(pair[1], "다른 시간"),
      c.as("lead1", (tx) => saveHours(tx, { week, hours: [slot(1, "10:00")] })),
    ]);
    for (const x of mixed) {
      if (x.status === "fulfilled") continue;
      const code = x.reason?.cause?.code ?? x.reason?.code;
      assert.notEqual(code, "40P01", "교착 상태");
      assert.match(String(x.reason?.message), /그사이|쓸 수 없는 링크|뺄 수 없습니다|이미/);
    }
    const live = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from ats_schedules where posting_id = ${meet} and status <> 'canceled' group by application_id having count(*) > 1`,
    );
    assert.equal(live.rows.length, 0);
  }

  // 되돌리기가 면접 시간을 되살리는 동안 지원자가 고르고 HR이 다시 제안해도 멈추지 않고, 정한 시간은 살아난다.
  for (let round = 0; round < 5; round++) {
    const pair = tokens(await offer(invited, [slot(2, "10:00"), slot(3, "10:00")]));
    await guestLink.book(pair[0], slot(2, "10:00"));
    const [first] = (
      await db.execute<{ id: string; version: number }>(
        sql`select a.id, a.stage_version as version from ats_applications a join ats_schedules s on s.application_id = a.id
          where a.posting_id = ${meet} and s.status = 'booked'`,
      )
    ).rows;
    const rest = invited.filter((id) => id !== first.id);
    await c.as("hrAll", (tx) => moveApplicants(tx, meet, [first], "rejected"));
    const [undone, ...others] = await Promise.allSettled([
      c.as("hrAll", (tx) =>
        undoMove(tx, meet, { id: first.id, version: first.version + 1 }, false),
      ),
      guestLink.book(pair[1], slot(3, "10:00")),
      offer(rest, [slot(4, "10:00")]),
    ]);
    assert.equal(undone.status, "fulfilled");
    for (const x of others) {
      if (x.status === "rejected") {
        assert.match(String(x.reason?.message), /그사이|쓸 수 없는 링크|이미/);
      }
    }
    assert.equal((await guestLink.view(pair[0])).status, "booked");
  }

  // 9) 보관 점검 역할은 회사 ID만 읽는다.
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
    sql`ats_posting_stages`,
    sql`ats_brand`,
    sql`ats_posting_looks`,
    sql`ats_posting_photos`,
    sql`ats_interview_plans`,
    sql`ats_interview_assignments`,
    sql`ats_evaluations`,
    sql`ats_evaluation_templates`,
    sql`ats_evaluation_drafts`,
    sql`ats_posting_interviewers`,
    sql`ats_interviewer_changes`,
    sql`ats_interview_plan_revisions`,
    sql`ats_notice_templates`,
    sql`ats_notices`,
    sql`ats_interview_hours`,
    sql`ats_schedules`,
    sql`ats_schedule_slots`,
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
    "면접 시간 경합3종(같은 시간·재제안과 선택·되돌리기)·채용 공고 실제 잠금 경합4종(게시·삭제·마감·보관 기간)·꾸미기 경합2종(대표 이미지·회사 공통)·접수 경합4종(중복 저장·중복 제출과 확인·종료 선후)·지원자 단계 동시 이동·면접 경합11종(항목·단계 이동·단계 지우기 선후·되돌리기·중복 배정·평가 선후)·임시 저장 경합3종(제출 선후·배정 종료)·면접관 경합7종(명단과 이동·배정 끝내기와 빠지기·반대 순서 배정·함께 빠지기·쓰기와 교체·항목 바꾸기와 임시 저장·교체와 제출)·안내 메일 경합3종(함께 보내기·보내는 중 결과 바꾸기·직접 알렸음과 보내기)·보관 역할 최소 권한 통과",
  );
}
