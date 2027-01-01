import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withContext } from "@/modules/auth";
import type { Tx } from "@/modules/core-hr";
import type { TransactionalEmail } from "@/modules/email/sender";
import { interviewIcs } from "@/modules/email/templates";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  assignInterviewers,
  CareerIntake,
  createPosting,
  hoursDesk,
  InterviewLink,
  keepsHours,
  moveApplicants,
  movePosting,
  myInterviewTimes,
  proposeTimes,
  saveHours,
  scheduleDesk,
  setCareer,
  setInterviewPlan,
  stageEditor,
  undoMove,
} from ".";
import { DEFAULT_FORM, NO_CRITERIA, NOTICE_VERSION, SECTION_KEYS } from "./labels";
import { addMinutes, clashing, freeStarts, SCHEDULE } from "./times";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let seq = 0;
type Who = Parameters<typeof c.as>[0];
const as = <T>(who: string, fn: (tx: Tx) => Promise<T>) => c.as(who as Who, fn);
const raw = async <T>(query: ReturnType<typeof sql>) => (await t.db.execute(query)).rows as T[];

// 다음 주 월요일부터 쓰면 실행하는 날과 시각에 상관없이 늘 앞날이다.
const now = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const monday = addMinutes(
  `${now}T00:00`,
  (7 - ((new Date(`${now}T00:00Z`).getUTCDay() + 6) % 7)) * 1440,
).slice(0, 10);
const at = (day: number, time: string) =>
  `${addMinutes(`${monday}T00:00`, day * 1440).slice(0, 10)}T${time}`;

async function publish() {
  const id = await as("hrAll", async (tx) => {
    const made = await createPosting(tx, {
      orgId: c.orgs.team1,
      jobCodeId: null,
      title: "영업 담당자",
      tagline: "",
      sections: SECTION_KEYS,
      teamIntro: "",
      spaceIntro: "",
      criteria: NO_CRITERIA,
      employmentType: "regular",
      headcount: 2,
      workLocation: "서울",
      summary: "신규 고객",
      responsibilities: ["상담"],
      requirements: ["경력"],
      preferred: [],
      conditions: "연봉 4,000만원",
      process: "",
      closesOn: null,
      form: { ...DEFAULT_FORM, career: "off", education: "off", questions: [] },
    });
    await movePosting(tx, made.id, 1, "publish", 90);
    await setInterviewPlan(tx, made.id, 0, {
      items: [{ name: "협업", guide: "", questions: [], anchors: ["", "", ""], skip: [] }],
    });
    return made.id;
  });
  return id;
}
async function person(posting: string, name: string, staff: string[], confirm = true) {
  const n = ++seq;
  const ticket = randomBytes(32).toString("base64url");
  const email = `s${n}@example.com`;
  const intake = new CareerIntake(t.db, { today: TODAY, sender: async () => "mocked" });
  await intake.apply("schedule-co", `c${n}`, {
    postingId: posting,
    version: 2,
    ticket,
    consent: true,
    notice: NOTICE_VERSION,
    application: {
      name,
      email,
      phone: `010-0000-${String(n).padStart(4, "0")}`,
      career: "",
      education: "",
      coverLetter: "",
      answers: [],
    },
  });
  const done = await intake.finish("schedule-co", ticket, email, 0);
  if (confirm) await intake.confirm("schedule-co", String(done.testPath).split("#token=")[1]);
  const [row] = await raw<{ id: string }>(
    sql`select id from ats_applications where posting_id = ${posting} order by created_at desc, id limit 1`,
  );
  const { stages } = await as("hrAll", (tx) => stageEditor(tx, posting));
  const talk = String(stages.find((x) => x.kind === "interview")?.id);
  await as("hrAll", (tx) =>
    moveApplicants(tx, posting, [{ id: row.id, version: 0 }], talk, "", false),
  );
  if (staff.length > 0) {
    await as("hrAll", (tx) =>
      assignInterviewers(tx, posting, { round: 1, userIds: staff, applicationIds: [row.id] }),
    );
  }
  return { id: row.id, email };
}
type Over = Partial<Parameters<typeof proposeTimes>[2]>;
async function propose(
  posting: string,
  people: string[],
  starts: string[],
  over: Over = {},
  who = "hrAll",
  sender?: Parameters<typeof proposeTimes>[3],
) {
  const desk = await as("hrAll", (tx) => scheduleDesk(tx, posting, 1));
  const targets = people.map((id) => {
    const p = desk?.people.find((x) => x.id === id);
    const status = p?.schedule?.status ?? "";
    return {
      id,
      version: p?.version ?? 0,
      seen: p?.seen ?? "",
      status: status === "late" ? "proposed" : status,
    };
  });
  const done = await proposeTimes(
    (fn) => as(who, fn),
    posting,
    {
      round: 1,
      targets,
      minutes: 60,
      starts,
      replyDays: 3,
      place: "본사 3층",
      message: "신분증을 가져와 주세요.",
      outside: starts,
      unconfirmed: false,
      ...over,
    },
    sender ?? (async () => "mocked"),
  );
  // 링크는 지원서 id 순으로 온다. 시험에서는 넘긴 사람 순서로 맞춘다.
  const tokens = people.map((id) => {
    const name = desk?.people.find((x) => x.id === id)?.name;
    return String(done.links.find((x) => x.name === name)?.path.split("#token=")[1]);
  });
  return { ...done, tokens };
}
const mails: TransactionalEmail[] = [];
const link = () =>
  new InterviewLink(t.db, {
    today: TODAY,
    sender: async (mail) => {
      mails.push(mail);
      return "mocked";
    },
  });

beforeAll(async () => {
  vi.stubEnv("ATS_ACTIVE_KEY_VERSION", "v1");
  vi.stubEnv("ATS_ENCRYPTION_KEYS", JSON.stringify({ v1: randomBytes(32).toString("base64") }));
  vi.stubEnv("ATS_LOOKUP_KEY", randomBytes(32).toString("base64"));
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  await withContext(
    t.db,
    c.tenantId,
    { kind: "system" },
    (tx) => startSubscription(tx, { module: "ats", startDate: TODAY, basis: "면접 시간 시험" }),
    { today: TODAY },
  );
  await c.as("hrAll", (tx) =>
    setCareer(tx, { slug: "schedule-co", open: true, version: 0, confirmed: false }),
  );
}, 120_000);
beforeEach(async () => {
  mails.length = 0;
  // 앞 시험에서 정한 면접이 같은 면접관의 시간을 막지 않게 한다.
  await t.db.execute(sql`delete from ats_schedules`);
  await t.db.execute(sql`alter table ats_interview_hours disable trigger user`);
  await t.db.execute(sql`delete from ats_interview_hours`);
  await t.db.execute(sql`alter table ats_interview_hours enable trigger user`);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.client.close();
});

describe("모두 비는 시간 계산", () => {
  const hours = (user: string, ...times: string[]) =>
    times.map((time) => ({ user, start: at(0, time) }));
  it("면접관 모두의 30분 칸이 이어진 시간만 남기고 다른 면접을 뺀다", () => {
    const list = [
      ...hours("a", "10:00", "10:30", "11:00", "14:00"),
      ...hours("b", "10:30", "11:00", "11:30", "14:00", "14:30"),
    ];
    expect(freeStarts(["a", "b"], list, [], 60)).toEqual([at(0, "10:30")]);
    expect(freeStarts(["a", "b"], list, [], 30)).toEqual([
      at(0, "10:30"),
      at(0, "11:00"),
      at(0, "14:00"),
    ]);
    expect(freeStarts([], list, [], 30)).toEqual([]);
    const busy = [{ user: "a", start: at(0, "11:00"), end: at(0, "12:00"), applicationId: "x" }];
    expect(freeStarts(["a", "b"], list, busy, 30)).toEqual([at(0, "10:30"), at(0, "14:00")]);
    // 시간을 바꾸려는 본인의 지금 면접은 걸림돌이 아니다.
    expect(freeStarts(["a", "b"], list, busy, 60, ["x"])).toEqual([at(0, "10:30")]);
    // 끝나는 시각에 바로 시작하는 것은 겹치지 않는다.
    expect(clashing(at(0, "12:00"), 60, ["a"], busy)).toEqual([]);
    expect(clashing(at(0, "11:30"), 60, ["a", "b"], busy)).toEqual(["a"]);
  });
});

describe("일정 파일", () => {
  it("특수 글자를 바꾸고 한 줄을 75바이트 안으로 나눈다", () => {
    const text = interviewIcs({
      id: "x",
      title: "회사, 면접; 1차",
      place: `가\nEND:VEVENT\n${"나".repeat(200)}`,
      start: new Date("2027-01-05T05:00:00Z"),
      minutes: 60,
    });
    const lines = text.split("\r\n");
    expect(lines.every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    expect(lines.filter((l) => l === "END:VEVENT")).toHaveLength(1);
    expect(text).toContain("DTSTART:20270105T050000Z");
    expect(text).toContain("DTEND:20270105T060000Z");
    expect(text).toContain("SUMMARY:회사\\, 면접\\; 1차");
    expect(text.replace(/\r\n /g, "")).toContain("나".repeat(200));
  });
});

describe("면접관의 가능한 시간(2-3d-2)", () => {
  it("배정된 면접관만 표시하고, 본인 것만 보이며, 한 주씩 바꾼다", async () => {
    const posting = await publish();
    expect(await as("a1", keepsHours)).toBe(false);
    await expect(as("a1", (tx) => hoursDesk(tx, ""))).rejects.toThrow("면접관으로 정해진");
    await person(posting, "가하나", [c.users.lead1, c.users.lead2]);
    expect(await as("lead1", keepsHours)).toBe(true);
    await as("lead1", (tx) =>
      saveHours(tx, { week: monday, hours: [at(0, "10:00"), at(0, "10:30"), at(0, "10:30")] }),
    );
    await as("lead2", (tx) => saveHours(tx, { week: monday, hours: [at(1, "09:00")] }));
    expect((await as("lead1", (tx) => hoursDesk(tx, monday))).hours).toEqual([
      at(0, "10:00"),
      at(0, "10:30"),
    ]);
    await as("lead1", (tx) => saveHours(tx, { week: monday, hours: [at(0, "10:30")] }));
    expect((await as("lead1", (tx) => hoursDesk(tx, monday))).hours).toEqual([at(0, "10:30")]);
    const seen = await as("lead1", (tx) => tx.execute(sql`select 1 from ats_interview_hours`));
    expect(seen.rows).toHaveLength(1);
    for (const bad of [at(0, "10:10"), at(0, "22:00"), at(8, "10:00"), "엉뚱한 값"]) {
      await expect(
        as("lead1", (tx) => saveHours(tx, { week: monday, hours: [bad] })),
      ).rejects.toThrow("다시 선택");
    }
    await expect(
      as("lead1", (tx) => saveHours(tx, { week: "2020-01-06", hours: [] })),
    ).rejects.toThrow("주를 다시");
  });

  it("제안한 시간은 빼지 못하고, HR 화면에는 그 면접의 면접관 시간만 보인다", async () => {
    const posting = await publish();
    const a = await person(posting, "가두리", [c.users.lead1]);
    const other = await publish();
    await person(other, "가셋", [c.users.lead2]);
    await as("lead1", (tx) =>
      saveHours(tx, { week: monday, hours: [at(0, "10:00"), at(0, "10:30"), at(0, "15:00")] }),
    );
    await as("lead2", (tx) => saveHours(tx, { week: monday, hours: [at(0, "10:00")] }));
    const desk = await as("hrAll", (tx) => scheduleDesk(tx, posting, 1));
    // 공고 명단에 없이 직접 배정된 면접관도 이름이 보인다.
    expect(desk?.staff).toEqual([{ id: c.users.lead1, name: "김일팀", available: true }]);
    expect(new Set(desk?.hours.map((h) => h.user))).toEqual(new Set([c.users.lead1]));
    await propose(posting, [a.id], [at(0, "10:00")]);
    await expect(
      as("lead1", (tx) => saveHours(tx, { week: monday, hours: [at(0, "15:00")] })),
    ).rejects.toThrow("뺄 수 없습니다");
    await as("lead1", (tx) =>
      saveHours(tx, { week: monday, hours: [at(0, "10:00"), at(0, "10:30")] }),
    );
    expect((await as("lead1", (tx) => hoursDesk(tx, monday))).locked).toEqual([
      { at: at(0, "10:00"), kind: "proposed" },
      { at: at(0, "10:30"), kind: "proposed" },
    ]);
  });
});

describe("시간 제안과 지원자의 선택(2-3d-2)", () => {
  it("지원자가 고르면 확정 메일에 일정 파일이 붙고 HR과 면접관에게 보인다", async () => {
    const posting = await publish();
    const a = await person(posting, "나하나", [c.users.lead1]);
    const sent: TransactionalEmail[] = [];
    const { tokens } = await propose(
      posting,
      [a.id],
      [at(0, "10:00"), at(1, "14:00")],
      {},
      "hrAll",
      async (mail) => {
        sent.push(mail);
        return "mocked";
      },
    );
    expect(sent[0].to).toBe(a.email);
    expect(sent[0].text).toContain("#token=");
    // 장소는 링크 안에서만 보인다.
    expect(sent[0].text).not.toContain("본사 3층");
    const view = await link().view(tokens[0]);
    expect(view).toMatchObject({
      status: "proposed",
      slots: [at(0, "10:00"), at(1, "14:00")],
      place: "본사 3층",
    });
    // 면접관과 지원자 정보는 나가지 않는다.
    expect(JSON.stringify(view)).not.toMatch(/김일팀|나하나|example\.com/);
    await expect(link().book(tokens[0], at(2, "10:00"))).rejects.toThrow("다른 시간");
    const booked = await link().book(tokens[0], at(1, "14:00"));
    expect(booked).toMatchObject({ status: "booked", at: at(1, "14:00"), delivered: true });
    expect(mails[0].attachments?.[0]).toMatchObject({
      name: "interview.ics",
      type: "text/calendar",
    });
    // 다시 눌러도 메일은 한 번만 간다.
    await link().book(tokens[0], at(1, "14:00"));
    expect(mails).toHaveLength(1);
    await expect(link().book(tokens[0], at(0, "10:00"))).rejects.toThrow("이미 답한");
    const desk = await as("hrAll", (tx) => scheduleDesk(tx, posting, 1));
    expect(desk?.people[0].schedule).toMatchObject({ status: "booked", mail: "mocked" });
    const mine = await as("lead1", myInterviewTimes);
    expect([...mine.values()][0]).toMatchObject({ place: "본사 3층" });
    expect((await as("lead2", myInterviewTimes)).size).toBe(0);
    const rows = await raw<object>(sql`select sealed, link_hash from ats_schedules`);
    expect(JSON.stringify(rows)).not.toContain("본사");
    expect(JSON.stringify(rows)).not.toContain(tokens[0]);
  });

  it("같은 시간은 먼저 고른 사람이 차지하고, 다른 공고라도 면접관이 같으면 막는다", async () => {
    const posting = await publish();
    const a = await person(posting, "나두리", [c.users.lead1]);
    const b = await person(posting, "나셋", [c.users.lead2]);
    const { tokens } = await propose(posting, [a.id, b.id], [at(0, "10:00"), at(0, "13:00")]);
    const other = await publish();
    const d = await person(other, "나넷", [c.users.lead1]);
    const e = await person(other, "나닷", [c.users.lead2]);
    const away = await propose(other, [d.id], [at(0, "10:30"), at(0, "11:00")]);
    await link().book(tokens[0], at(0, "10:00"));
    expect((await link().view(tokens[1])).slots).toEqual([at(0, "13:00")]);
    await expect(link().book(tokens[1], at(0, "10:00"))).rejects.toThrow("방금 다른 분");
    // 이미 찬 시간은 HR이 직접 넣어도 보내지 않는다. 같은 면접은 면접관이 달라도 한 명씩이다.
    await expect(propose(other, [d.id], [at(0, "10:30")])).rejects.toThrow("다른 면접이 이미");
    await expect(propose(posting, [b.id], [at(0, "10:30")])).rejects.toThrow("다른 면접이 이미");
    const same = await as("hrAll", (tx) => scheduleDesk(tx, posting, 1));
    expect(clashing(at(0, "10:30"), 60, [c.users.lead2], same?.busy ?? [], [b.id])).toEqual([""]);
    expect((await link().view(away.tokens[0])).slots).toEqual([at(0, "11:00")]);
    // 면접관이 겹치지 않으면 같은 시간도 된다.
    const free = await propose(other, [e.id], [at(0, "10:30")]);
    expect((await link().view(free.tokens[0])).slots).toEqual([at(0, "10:30")]);
    // 다른 공고의 지원자가 누구인지는 내보내지 않는다.
    const desk = await as("hrAll", (tx) => scheduleDesk(tx, other, 1));
    expect(desk?.busy.find((x) => x.start === at(0, "10:00"))?.applicationId).toBeNull();
  });

  it("시간 변경은 부탁만 하고, HR이 다시 제안할 때까지 정한 시간을 지킨다", async () => {
    const posting = await publish();
    const a = await person(posting, "다하나", [c.users.lead1]);
    const first = await propose(posting, [a.id], [at(0, "10:00")]);
    await link().book(first.tokens[0], at(0, "10:00"));
    await expect(link().ask(first.tokens[0], "  ")).rejects.toThrow("적어 주세요");
    await expect(link().ask(first.tokens[0], "가".repeat(501))).rejects.toThrow();
    const asked = await link().ask(first.tokens[0], "화요일 오후가 좋습니다");
    expect(asked).toMatchObject({ status: "asked", at: at(0, "10:00") });
    await expect(link().ask(first.tokens[0], "한 번 더")).rejects.toThrow("이미 부탁");
    const desk = await as("hrAll", (tx) => scheduleDesk(tx, posting, 1));
    expect(desk?.people[0].schedule).toMatchObject({
      status: "asked",
      ask: "화요일 오후가 좋습니다",
    });
    expect((await as("lead1", myInterviewTimes)).size).toBe(1);
    const second = await propose(posting, [a.id], [at(1, "14:00")]);
    await expect(link().view(first.tokens[0])).rejects.toThrow("쓸 수 없는 링크");
    expect((await as("lead1", myInterviewTimes)).size).toBe(0);
    expect((await link().view(second.tokens[0])).slots).toEqual([at(1, "14:00")]);
  });

  it("기한이 지나면 고르지 못하고 부탁은 할 수 있다", async () => {
    const posting = await publish();
    const a = await person(posting, "다두리", [c.users.lead1]);
    const { tokens } = await propose(posting, [a.id], [at(0, "10:00")]);
    await t.db.execute(sql`alter table ats_schedules disable trigger user`);
    await t.db.execute(sql`update ats_schedules set reply_by = now() - interval '1 minute'`);
    await t.db.execute(sql`alter table ats_schedules enable trigger user`);
    expect(await link().view(tokens[0])).toMatchObject({ status: "late", slots: [] });
    await expect(link().book(tokens[0], at(0, "10:00"))).rejects.toThrow("기한이 지났습니다");
    expect((await link().ask(tokens[0], "목요일")).status).toBe("asked");
  });

  it("단계를 옮기면 링크가 끊기고 시간이 풀린다", async () => {
    const posting = await publish();
    const a = await person(posting, "다셋", [c.users.lead1]);
    const b = await person(posting, "다넷", [c.users.lead1]);
    const { tokens } = await propose(posting, [a.id, b.id], [at(0, "10:00")]);
    await link().book(tokens[0], at(0, "10:00"));
    await as("hrAll", (tx) =>
      moveApplicants(tx, posting, [{ id: a.id, version: 1 }], "rejected", "", false),
    );
    await expect(link().view(tokens[0])).rejects.toThrow("쓸 수 없는 링크");
    await expect(link().ask(tokens[0], "부탁")).rejects.toThrow("쓸 수 없는 링크");
    expect((await link().view(tokens[1])).slots).toEqual([at(0, "10:00")]);
  });

  it("잘못 옮긴 것을 되돌리면 정해진 시간과 링크가 되살아나고, 겹치면 HR에게 보인다", async () => {
    const posting = await publish();
    const a = await person(posting, "다닷", [c.users.lead1]);
    const b = await person(posting, "다엿", [c.users.lead1]);
    const { tokens } = await propose(posting, [a.id, b.id], [at(0, "10:00")]);
    await link().book(tokens[0], at(0, "10:00"));
    const moved = await as("hrAll", (tx) =>
      moveApplicants(tx, posting, [{ id: a.id, version: 1 }], "rejected", "", false),
    );
    expect(moved.lost).toBe(1);
    await link().book(tokens[1], at(0, "10:00"));
    const back = await as("hrAll", (tx) => undoMove(tx, posting, { id: a.id, version: 2 }, false));
    expect(back.revived).toBe(true);
    expect(await link().view(tokens[0])).toMatchObject({ status: "booked", at: at(0, "10:00") });
    expect((await as("lead1", myInterviewTimes)).size).toBe(2);
    const desk = await as("hrAll", (tx) => scheduleDesk(tx, posting, 1));
    expect(desk?.people.map((p) => p.schedule?.clash)).toEqual([true, true]);
  });

  it("다시 제안하면 앞 시간이 취소됐다고 알리고, 못 보냈으면 HR에게 이름을 알린다", async () => {
    const posting = await publish();
    const a = await person(posting, "다일곱", [c.users.lead1]);
    const first = await propose(posting, [a.id], [at(0, "10:00")]);
    await link().book(first.tokens[0], at(0, "10:00"));
    const sent: TransactionalEmail[] = [];
    await propose(posting, [a.id], [at(1, "10:00")], {}, "hrAll", async (mail) => {
      sent.push(mail);
      return "mocked";
    });
    expect(sent[0].text).toMatch(/앞서 정한 면접 시간\(.+10:00~11:00\)은 취소되었습니다/);
    const again = await propose(posting, [a.id], [at(2, "10:00")]);
    await link().book(again.tokens[0], at(2, "10:00"));
    const uid = mails.map((m) => /UID:(\S+)/.exec(String(m.attachments?.[0].content))?.[1]);
    expect(uid[0]).toBe(uid[1]);
    const broken = await propose(posting, [a.id], [at(3, "10:00")], {}, "hrAll", async () => {
      throw new Error("공급자 오류");
    });
    expect(broken.lost).toEqual(["다일곱"]);
    // 실패한 뒤 다시 보내는 메일에도 취소 안내가 들어간다.
    sent.length = 0;
    await propose(posting, [a.id], [at(3, "10:00")], {}, "hrAll", async (mail) => {
      sent.push(mail);
      return "mocked";
    });
    expect(sent[0].text).toContain("취소되었습니다");
    await propose(posting, [a.id], [at(3, "11:00")], {}, "hrAll", async (mail) => {
      sent.push(mail);
      return "mocked";
    });
    expect(sent[1].text).not.toContain("취소되었습니다");
  });

  it("확인 메일이 나가지 않으면 시간은 정해지고 HR 화면에 남는다", async () => {
    const posting = await publish();
    const a = await person(posting, "다여덟", [c.users.lead1]);
    const { tokens } = await propose(posting, [a.id], [at(0, "10:00")]);
    const broken = new InterviewLink(t.db, {
      today: TODAY,
      sender: async () => {
        throw new Error("공급자 오류");
      },
    });
    expect(await broken.book(tokens[0], at(0, "10:00"))).toMatchObject({
      status: "booked",
      delivered: false,
    });
    const desk = await as("hrAll", (tx) => scheduleDesk(tx, posting, 1));
    expect(desk?.people[0].schedule).toMatchObject({ status: "booked", bookedMail: "failed" });
  });

  it("화면을 본 뒤 면접관이 시간을 뺐으면 멈추고, HR이 알고 넣은 시간은 보낸다", async () => {
    const posting = await publish();
    const a = await person(posting, "다아홉", [c.users.lead1]);
    await as("lead1", (tx) =>
      saveHours(tx, { week: monday, hours: [at(0, "10:00"), at(0, "10:30")] }),
    );
    const good = { outside: [] };
    expect((await propose(posting, [a.id], [at(0, "10:00")], good)).mocked).toBe(1);
    await expect(propose(posting, [a.id], [at(0, "11:00")], good)).rejects.toThrow("그사이 면접관");
    expect((await propose(posting, [a.id], [at(0, "11:00")])).mocked).toBe(1);
  });

  it("화면을 본 뒤 지원자가 골랐으면 제안을 통째로 멈춘다", async () => {
    const posting = await publish();
    const a = await person(posting, "라하나", [c.users.lead1]);
    const b = await person(posting, "라두리", [c.users.lead1]);
    const first = await propose(posting, [a.id], [at(0, "10:00")]);
    const before = await as("hrAll", (tx) => scheduleDesk(tx, posting, 1));
    const targets = (before?.people ?? []).map((p) => ({
      id: p.id,
      version: p.version,
      seen: p.seen,
      status: p.schedule?.status ?? "",
    }));
    await link().book(first.tokens[0], at(0, "10:00"));
    await expect(propose(posting, [a.id, b.id], [at(1, "10:00")], { targets })).rejects.toThrow(
      "아무에게도 보내지 않았습니다",
    );
    expect(await raw(sql`select 1 from ats_schedules where application_id = ${b.id}`)).toEqual([]);
    expect((await link().view(first.tokens[0])).status).toBe("booked");
  });

  it("잘못된 내용과 확인하지 않은 이메일을 막는다", async () => {
    const posting = await publish();
    const a = await person(posting, "라셋", [], false);
    const good = [at(0, "10:00")];
    const yes = { unconfirmed: true };
    await expect(propose(posting, [a.id], good)).rejects.toThrow("이메일을 확인하지 않은");
    await expect(propose(posting, [a.id], [], yes)).rejects.toThrow("하나 이상");
    await expect(propose(posting, [], good, yes)).rejects.toThrow("지원자를 골라");
    await expect(
      propose(
        posting,
        [a.id],
        Array.from({ length: SCHEDULE.slots + 1 }, (_, i) => addMinutes(at(0, "08:00"), i * 30)),
        yes,
      ),
    ).rejects.toThrow("10개까지");
    await expect(propose(posting, [a.id], ["2020-01-01T10:00"], yes)).rejects.toThrow("지난 시간");
    await expect(propose(posting, [a.id], ["2027-02-30T10:00"], yes)).rejects.toThrow("다시 확인");
    await expect(propose(posting, [a.id], [at(0, "10:03")], yes)).rejects.toThrow("5분");
    await expect(propose(posting, [a.id], [at(100, "10:00")], yes)).rejects.toThrow("90일");
    await expect(propose(posting, [a.id], good, { ...yes, place: " " })).rejects.toThrow("장소");
    await expect(propose(posting, [a.id], good, { ...yes, minutes: 45 })).rejects.toThrow("걸리는");
    await expect(propose(posting, [a.id], good, { ...yes, replyDays: 30 })).rejects.toThrow("기한");
    // 면접관이 없어도 HR이 직접 넣은 시간은 보낼 수 있다.
    expect((await propose(posting, [a.id], good, yes)).mocked).toBe(1);
  });

  it("메일이 실패하면 HR에게 보이고 다시 제안할 수 있다", async () => {
    const posting = await publish();
    const a = await person(posting, "라넷", [c.users.lead1]);
    const broken = await propose(posting, [a.id], [at(0, "10:00")], {}, "hrAll", async () => {
      throw new Error("공급자 오류");
    });
    expect(broken).toMatchObject({ failed: 1, links: [] });
    const desk = await as("hrAll", (tx) => scheduleDesk(tx, posting, 1));
    expect(desk?.people[0].schedule?.mail).toBe("failed");
    expect((await propose(posting, [a.id], [at(0, "10:00")])).mocked).toBe(1);
  });

  it("권한이 없는 직원, 다른 회사, 엉뚱한 링크는 볼 수도 바꿀 수도 없다", async () => {
    const posting = await publish();
    const a = await person(posting, "마하나", [c.users.lead1]);
    await propose(posting, [a.id], [at(0, "10:00")]);
    for (const who of ["lead1", "a1", "admin"]) {
      await expect(propose(posting, [a.id], [at(1, "10:00")], {}, who)).rejects.toThrow();
      const rows = await as(who, (tx) => tx.execute(sql`select 1 from ats_schedules`));
      expect(rows.rows).toEqual([]);
      const slots = await as(who, (tx) => tx.execute(sql`select 1 from ats_schedule_slots`));
      expect(slots.rows).toEqual([]);
      const hours = await as(who, (tx) =>
        tx.execute(sql`select * from app_ats_round_hours(${posting}::uuid, 1)`),
      );
      expect(hours.rows).toEqual([]);
    }
    const other = await setupAuthCompany(t.db);
    const away = await other.as("hrAll", (tx) => tx.execute(sql`select 1 from ats_schedules`));
    expect(away.rows).toEqual([]);
    for (const bad of [undefined, "", "x".repeat(43), 3, "'; drop"]) {
      await expect(link().view(bad)).rejects.toThrow("쓸 수 없는 링크");
      await expect(link().book(bad, at(0, "10:00"))).rejects.toThrow("쓸 수 없는 링크");
    }
    // 직원 화면에서는 지원자용 함수가 아무것도 내보내지 않는다.
    const [{ link_hash }] = await raw<{ link_hash: string }>(
      sql`select link_hash from ats_schedules limit 1`,
    );
    const view = await as("hrAll", (tx) =>
      tx.execute(sql`select * from app_ats_schedule_view(${link_hash})`),
    );
    expect(view.rows).toEqual([]);
    await expect(
      as("hrAll", (tx) =>
        tx.execute(sql`select app_ats_schedule_answer(${link_hash}, now(), null)`),
      ),
    ).rejects.toThrow();
    // HR도 지원자 대신 시간을 정하지 못한다.
    await expect(
      as("hrAll", (tx) => tx.execute(sql`update ats_schedules set status = 'booked'`)),
    ).rejects.toThrow();
  });
});
