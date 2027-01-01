import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assignRole, createUser, disableUser, enableUser, withContext } from "@/modules/auth";
import { addPersonnelAction, type Tx } from "@/modules/core-hr";
import { startSubscription } from "@/modules/subscription";
import { PASSWORD, setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { syntheticPdf } from "@/test/pdf-fixture";
import {
  applicantBoard,
  applicantInterviews,
  applicantPage,
  assignInterviewers,
  CareerIntake,
  changeInterviewer,
  confirmChange,
  confirmItems,
  createPosting,
  deleteDraft,
  deleteTemplate,
  endAssignment,
  interviewAlerts,
  interviewerDirectory,
  interviewPlan,
  listApplicants,
  listPostings,
  listTemplates,
  moveApplicants,
  movePosting,
  myInterviewCount,
  myInterviews,
  openEvaluation,
  postingHead,
  saveDraft,
  saveTemplate,
  setCareer,
  setInterviewPlan,
  setPostingInterviewers,
  setStages,
  stageEditor,
  submitEvaluation,
  undoMove,
  viewApplicant,
  viewInterview,
} from ".";
import { DEFAULT_FORM, type InterviewItem, NO_CRITERIA, NOTICE_VERSION } from "./labels";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;
let seq = 0;
type Who = Parameters<typeof c.as>[0];
const as = <T>(who: string, fn: (tx: Tx) => Promise<T>) => c.as(who as Who, fn);
const raw = async <T>(query: ReturnType<typeof sql>) => (await t.db.execute(query)).rows as T[];
const intake = () => new CareerIntake(t.db, { today: TODAY, sender: async () => "mocked" });
const TWO = ["실무 면접", "임원 면접"];
const PLAN = {
  items: [
    { name: "직무 이해", guide: "맡을 일을 설명하는지 본다" },
    { name: "협업", guide: "" },
  ],
};
const GOOD = {
  itemsVersion: 1,
  scores: [
    { score: 4, note: "합성근거하나" },
    { score: 2, note: "합성근거둘" },
  ],
  comment: "합성의견",
};
const input = (orgId: string): Parameters<typeof createPosting>[1] => ({
  orgId,
  jobCodeId: null,
  title: "영업 담당자",
  tagline: "",
  sections: ["company", "team", "benefits", "space"],
  teamIntro: "",
  spaceIntro: "",
  criteria: { ...NO_CRITERIA, career: "experienced" as const, min: 3 },
  employmentType: "regular",
  headcount: 2,
  workLocation: "서울",
  summary: "신규 고객",
  responsibilities: ["상담"],
  requirements: [],
  preferred: [],
  conditions: "연봉 4,000만원",
  process: "",
  closesOn: null,
  form: { ...DEFAULT_FORM, questions: [{ label: "지원 동기", long: true, required: true }] },
});
const publish = (orgId = c.orgs.team1) =>
  c.as("hrAll", async (tx) => {
    const { id } = await createPosting(tx, input(orgId));
    await movePosting(tx, id, 1, "publish", 90);
    return id;
  });
async function receive(postingId: string, file = false) {
  const n = ++seq;
  const ticket = randomBytes(32).toString("base64url");
  const email = `i${n}@example.com`;
  await intake().apply("interview-co", `i${n}`, {
    postingId,
    version: 2,
    ticket,
    consent: true,
    notice: NOTICE_VERSION,
    application: {
      name: `합성${n}`,
      email,
      phone: `010-1000-${String(n).padStart(4, "0")}`,
      career: "합성경력",
      careerYears: "y1",
      education: "",
      coverLetter: "",
      answers: ["합성동기"],
    },
  });
  if (file) {
    const bytes = await syntheticPdf(1);
    await intake().attach("interview-co", `i${n}`, ticket, 1, async () => ({
      name: "이력서.pdf",
      bytes,
    }));
  }
  await intake().finish("interview-co", ticket, email, file ? 1 : 0);
  const [row] = await raw<{ id: string }>(
    sql`select id from ats_applications where posting_id = ${postingId} order by created_at desc, id limit 1`,
  );
  return row.id;
}
const move = (posting: string, id: string, version: number, to: string, reason?: string) =>
  c.as("hrAll", (tx) => moveApplicants(tx, posting, [{ id, version }], to, reason));
// 면접 단계를 이 이름들로 바꾼다. 서류와 최종은 그대로 두고, 첫 면접은 기본 단계(id "interview")를 고친다.
const interviews = (posting: string, names: string[]) =>
  c.as("hrAll", async (tx) => {
    const { version, stages } = await stageEditor(tx, posting);
    const old = stages.filter((s) => s.kind === "interview");
    const [first, last] = [stages[0], stages[stages.length - 1]];
    await setStages(tx, posting, version, [
      first,
      ...names.map((name, i) => ({ id: old[i]?.id ?? "", name, kind: "interview" })),
      last,
    ]);
  });
const stageOf = async (posting: string, name: string) =>
  (await c.as("hrAll", (tx) => stageEditor(tx, posting))).stages.find((s) => s.name === name)?.id ??
  "없음";
const plan = (
  posting: string,
  version = 0,
  input: { items: InterviewItem[] } = PLAN,
  who = "hrAll",
  agreed?: { drafts: number; submitted: number },
) => as(who, (tx) => setInterviewPlan(tx, posting, version, input, agreed));
// 이름이나 사번으로 계정을 찾는다. 계정이 없으면 없는 번호를 준다.
async function userOf(name: string) {
  const [row] = await raw<{ id: string }>(
    sql`select u.id from users u join employees e on e.id = u.employee_id where ${name} in (e.name, e.emp_no) and u.tenant_id = ${c.tenantId}`,
  );
  return row?.id ?? randomUUID();
}
const assign = async (
  posting: string,
  person: string,
  applicationId: string | string[],
  round = 1,
  who = "hrAll",
) => {
  const userIds = [await userOf(person)];
  return as(who, (tx) =>
    assignInterviewers(tx, posting, { round, userIds, applicationIds: [applicationId].flat() }),
  );
};
const mine = (who: string) => as(who, (tx) => myInterviews(tx));
const submit = (who: string, id: string, input = GOOD) =>
  as(who, (tx) => submitEvaluation(tx, id, input));
async function code(run: Promise<unknown>) {
  try {
    await run;
    return "성공";
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
}
// 면접 단계 지원자 한 명과 면접 기준을 갖춘 공고
async function ready(file = false) {
  const posting = await publish();
  const id = await receive(posting, file);
  await interviews(posting, TWO);
  await move(posting, id, 0, "interview");
  await plan(posting);
  return { posting, id };
}
// 그 지원자에게 그 사람을 배정하고 배정 번호를 돌려준다.
async function assigned(who: string, name: string, posting: string, id: string, round = 1) {
  await assign(posting, name, id, round);
  const [row] = await raw<{ id: string }>(
    sql`select id from ats_interview_assignments where application_id = ${id} and round = ${round} and user_id = ${c.users[who as Who]}`,
  );
  return row.id;
}

async function empNo(who: Who) {
  const [row] = await raw<{ emp_no: string }>(
    sql`select e.emp_no from users u join employees e on e.id = u.employee_id where u.id = ${c.users[who]}`,
  );
  return row.emp_no;
}

beforeAll(async () => {
  vi.stubEnv("ATS_ACTIVE_KEY_VERSION", "v1");
  vi.stubEnv("ATS_ENCRYPTION_KEYS", JSON.stringify({ v1: randomBytes(32).toString("base64") }));
  vi.stubEnv("ATS_LOOKUP_KEY", randomBytes(32).toString("base64"));
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  other = await setupAuthCompany(t.db);
  for (const company of [c, other]) {
    await withContext(
      t.db,
      company.tenantId,
      { kind: "system" },
      (tx) => startSubscription(tx, { module: "ats", startDate: TODAY, basis: "면접 시험" }),
      { today: TODAY },
    );
  }
  await c.as("hrAll", (tx) =>
    setCareer(tx, { slug: "interview-co", open: true, version: 0, confirmed: false }),
  );
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.client.close();
});

describe("면접 기준", () => {
  it("맡은 HR만 정하고, 잘못된 값과 묻지 않아야 할 항목을 막는다", async () => {
    const posting = await publish(c.orgs.marketing);
    for (const [input, message] of [
      [{ ...PLAN, items: [] }, "평가 항목을 하나"],
      [{ ...PLAN, items: [{ name: "", guide: "설명" }] }, "이름이 없는"],
      [{ ...PLAN, items: [{ name: "혼인 여부", guide: "" }] }, "만들 수 없습니다"],
      [{ ...PLAN, items: [{ name: "적응", guide: "결혼 계획을 묻는다" }] }, "만들 수 없습니다"],
    ] as const) {
      await expect(plan(posting, 0, { items: [...input.items] })).rejects.toThrow(message);
    }
    await expect(plan(posting, 0, PLAN, "hrSales")).rejects.toThrow("찾을 수 없");
    await expect(plan(posting, 0, PLAN, "exec")).rejects.toThrow("맡은 HR");
    await expect(plan(posting, 0, PLAN, "a1")).rejects.toThrow("HR 담당자와 경영진만");
    await plan(posting);
    await expect(plan(posting)).rejects.toThrow("그사이");
    await plan(posting, 1, { items: [PLAN.items[0]] });
    await expect(plan(posting, 1)).rejects.toThrow("그사이");
    expect(await c.as("hrAll", (tx) => interviewPlan(tx, posting))).toMatchObject({
      interviews: [{ round: 1, name: "면접", count: 0 }],
      items: [PLAN.items[0]],
      version: 2,
    });
  });

  it("평가가 나온 뒤에도 항목을 고칠 수 있고, 면접 이름은 전형 단계에서 언제든 고친다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const seen = () => c.as("hrAll", (tx) => interviewPlan(tx, posting));
    // 이름과 순서를 바꿔도 배정은 같은 면접(번호)에 남는다.
    await c.as("hrAll", async (tx) => {
      const { version, stages } = await stageEditor(tx, posting);
      const [doc, first, second, last] = stages;
      await setStages(tx, posting, version, [doc, second, { ...first, name: "동료 면접" }, last]);
    });
    expect(await seen()).toMatchObject({
      interviews: [
        { round: 2, name: "임원 면접", count: 0 },
        { round: 1, name: "동료 면접", count: 1 },
      ],
    });
    expect(await mine("a1")).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: a, round: "동료 면접" })]),
    );
    const next = { items: [{ name: "문제 해결", guide: "" }, PLAN.items[1]] };
    await plan(posting, 1, next);
    expect(await seen()).toMatchObject({ ...next, version: 2 });
    // 그대로 다시 저장하면 쓰던 평가를 받는다.
    await plan(posting, 2, next);
    await plan(posting, 3, next);
    // 옛 항목을 보고 쓴 평가는 받지 않는다. DB에 바로 넣어도 막힌다.
    await expect(submit("a1", a)).rejects.toThrow("평가 항목이 바뀌었습니다");
    expect(
      await code(
        as("a1", (tx) =>
          tx.execute(
            sql`insert into ats_evaluations (assignment_id, posting_id, items_version, sealed) values (${a}, ${posting}, 1, '{}')`,
          ),
        ),
      ),
    ).toBe("23514");
    const opened = await as("a1", (tx) => viewInterview(tx, a));
    expect(opened.itemsVersion).toBe(2);
    expect(opened.criteria).toMatchObject({ career: "experienced", min: 3 });
    expect(opened.answers.careerYears).toBe("y1");
    await submit("a1", a, { ...GOOD, itemsVersion: 2 });
    // 이미 낸 평가가 있으면 먼저 묻고, 확인하면 바꾼다. 낸 평가는 낼 때의 항목으로 남는다(N10).
    await expect(plan(posting, 4)).rejects.toMatchObject({ effect: { drafts: 0, submitted: 1 } });
    expect(await seen()).toMatchObject({ version: 4 });
    await plan(posting, 4, PLAN, "hrAll", { drafts: 0, submitted: 1 });
    const [kept] = (await c.as("hrAll", (tx) => applicantInterviews(tx, posting, id))).assignments;
    expect(kept.sheet).toMatchObject({ version: 2, current: false });
    expect(kept.sheet?.items.map((x) => x.name)).toEqual(["문제 해결", "협업"]);
    expect((await as("a1", (tx) => viewInterview(tx, a))).evaluations[0].sheet).toMatchObject({
      current: false,
    });
  });
});

describe("배정", () => {
  it("기준이 있고 그 면접에 있는 지원자에게, 재직 중인 직원만 배정한다", async () => {
    const posting = await publish();
    const id = await receive(posting);
    await interviews(posting, TWO);
    await expect(assign(posting, "나영업", id)).rejects.toThrow("먼저 정해");
    await plan(posting);
    await expect(assign(posting, "나영업", id)).rejects.toThrow('지금 "실무 면접" 단계');
    await expect(assign(posting, "나영업", [])).rejects.toThrow("지원자를 골라");
    await move(posting, id, 0, "interview");
    await expect(assign(posting, "나영업", id, 3)).rejects.toThrow("다시 선택");
    // 계정이 없는 직원
    await expect(assign(posting, "다영업", id)).rejects.toThrow("바뀌었습니다");
    await expect(assign(posting, "나영업", id, 1, "exec")).rejects.toThrow("맡은 HR");
    await expect(assign(posting, "나영업", id, 1, "lead2")).rejects.toThrow("찾을 수 없");
    expect(await assign(posting, "나영업", id, 1, "hrSales")).toEqual({ people: 1, count: 1 });
    await expect(assign(posting, "나영업", id)).rejects.toThrow("이미");
    await expect(assign(posting, "나영업", id, 2)).rejects.toThrow('지금 "임원 면접" 단계');
    await move(posting, id, 1, await stageOf(posting, "임원 면접"));
    expect((await assign(posting, "나영업", id, 2)).count).toBe(1);
    await expect(assign(posting, "김일팀", id, 1)).rejects.toThrow('지금 "실무 면접" 단계');
  });

  it("고른 지원자에게만 배정하고, 이미 배정된 사람은 건너뛴다", async () => {
    const { posting, id } = await ready();
    const [second, third] = [await receive(posting), await receive(posting)];
    await move(posting, second, 0, "interview");
    await move(posting, third, 0, "interview");
    await assign(posting, "나영업", id);
    expect(await assign(posting, "나영업", [id, second])).toEqual({ people: 1, count: 1 });
    const left = await raw(
      sql`select 1 from ats_interview_assignments where application_id = ${third}`,
    );
    expect(left).toEqual([]);
    const logs = await raw<{ detail: unknown }>(
      sql`select detail from audit_logs where action = 'ats.interview.assign' and target_id = ${second}`,
    );
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toMatch(/합성|나영업/);
  });

  it("배정을 끝내거나 단계를 벗어나면 바로 볼 수 없고, 돌아와도 되살아나지 않는다", async () => {
    const { posting, id } = await ready(true);
    const a = await assigned("a1", "나영업", posting, id);
    const page = () => as("a1", (tx) => applicantPage(tx, id, 1, 1, false));
    expect((await page()).length).toBeGreaterThan(0);
    await c.as("hrAll", (tx) => endAssignment(tx, posting, a));
    await expect(c.as("hrAll", (tx) => endAssignment(tx, posting, a))).rejects.toThrow("이미");
    await expect(as("a1", (tx) => viewInterview(tx, a))).rejects.toThrow("배정이 끝났거나");
    await expect(page()).rejects.toThrow("HR 담당자와 경영진만");
    // 다시 배정하면 같은 배정이 되살아난다.
    await assign(posting, "나영업", id);
    expect((await as("a1", (tx) => viewInterview(tx, a))).id).toBe(a);
    await move(posting, id, 1, "final");
    await expect(as("a1", (tx) => viewInterview(tx, a))).rejects.toThrow("배정이 끝났거나");
    await expect(submit("a1", a)).rejects.toThrow("배정이 끝났거나");
    // 직접 끝낸 것과 단계 이동으로 끝난 것이 모두 감사 로그에 남는다.
    const ends = await raw<{ detail: Record<string, unknown> }>(
      sql`select detail from audit_logs where action = 'ats.interview.end' and target_id = ${id} order by id`,
    );
    expect(ends.map((x) => [x.detail.assignmentId, x.detail.userId, x.detail.by ?? null])).toEqual(
      expect.arrayContaining([
        [a, c.users.a1, null],
        [a, c.users.a1, "stage"],
      ]),
    );
    expect(ends).toHaveLength(2);
    await move(posting, id, 2, "interview", "다시 면접");
    await expect(as("a1", (tx) => viewInterview(tx, a))).rejects.toThrow("배정이 끝났거나");
    await expect(page()).rejects.toThrow("HR 담당자와 경영진만");
  });

  it("배정한 뒤 휴직하면 바로 볼 수 없고, 복직하면 다시 보인다", async () => {
    const { posting, id } = await ready(true);
    const a = await assigned("m2", "바마케", posting, id);
    const peer = await assigned("a1", "나영업", posting, id);
    // 시험 회사의 오늘(10-30)에는 재직, 31일부터 휴직, 11월 2일에 복직한다.
    for (const [date, status] of [
      ["2026-10-31", "leave"],
      ["2026-11-02", "active"],
    ] as const) {
      await c.run((tx) =>
        approved(
          tx,
          date,
          (changeId) =>
            addPersonnelAction(tx, changeId, c.people.m2, {
              status,
              ...(status === "leave" ? { leaveEndDate: "2026-11-01" } : {}),
            }),
          "personnel",
        ),
      );
    }
    const on = <T>(who: "m2" | "hrAll", today: string, fn: (tx: Tx) => Promise<T>) =>
      withContext(t.db, c.tenantId, { kind: "user", userId: c.users[who] }, fn, { today });
    const away = async (today: string) =>
      (await on("hrAll", today, (tx) => applicantInterviews(tx, posting, id))).assignments.map(
        (x) => [x.id, x.away],
      );
    expect((await on("m2", TODAY, (tx) => viewInterview(tx, a))).files).toHaveLength(1);
    const onLeave = async (today: string) =>
      (await on("hrAll", today, (tx) => interviewPlan(tx, posting))).people[0].interviewers
        .filter((x) => x.away)
        .map((x) => x.id);
    expect(await onLeave(TODAY)).toEqual([]);
    expect(await onLeave("2026-10-31")).toEqual([a]);
    expect(await away(TODAY)).toEqual([
      [a, false],
      [peer, false],
    ]);
    const leave = "2026-10-31";
    const draft = { version: 0, writer: randomUUID(), ...GOOD, comment: "휴직 전 초안" };
    await on("m2", TODAY, (tx) => saveDraft(tx, a, draft));
    await expect(on("m2", leave, (tx) => openEvaluation(tx, a))).rejects.toThrow("배정이 끝났거나");
    await expect(on("m2", leave, (tx) => saveDraft(tx, a, draft))).rejects.toThrow(
      "배정이 끝났거나",
    );
    const drafts = await on("m2", leave, (tx) =>
      tx.execute(sql`select 1 from ats_evaluation_drafts`),
    );
    expect(drafts.rows).toEqual([]);
    expect((await on("m2", "2026-11-02", (tx) => openEvaluation(tx, a))).comment).toBe(
      "휴직 전 초안",
    );
    expect(await on("m2", leave, (tx) => myInterviewCount(tx))).toEqual({ total: 0, waiting: 0 });
    expect(await on("m2", leave, (tx) => myInterviews(tx))).toEqual([]);
    await expect(on("m2", leave, (tx) => viewInterview(tx, a))).rejects.toThrow("배정이 끝났거나");
    await expect(on("m2", leave, (tx) => submitEvaluation(tx, a, GOOD))).rejects.toThrow(
      "배정이 끝났거나",
    );
    await expect(on("m2", leave, (tx) => applicantPage(tx, id, 1, 1, false))).rejects.toThrow(
      "HR 담당자와 경영진만",
    );
    for (const table of [sql`ats_applications`, sql`ats_application_pages`]) {
      expect((await on("m2", leave, (tx) => tx.execute(sql`select 1 from ${table}`))).rows).toEqual(
        [],
      );
    }
    expect(
      await code(
        on("m2", leave, (tx) =>
          tx.execute(
            sql`insert into ats_evaluations (assignment_id, posting_id, items_version, sealed) values (${a}, ${posting}, 1, '{}')`,
          ),
        ),
      ),
    ).toBe("42501");
    expect(await away(leave)).toEqual([
      [a, true],
      [peer, false],
    ]);
    await on("m2", "2026-11-02", (tx) => submitEvaluation(tx, a, GOOD));
    expect(await away("2026-11-02")).toEqual([
      [a, false],
      [peer, false],
    ]);
    // 평가를 낸 뒤 휴직해도 자기 것과 동료의 평가를 읽을 수 없다.
    await submit("a1", peer);
    const evaluations = (today: string) =>
      on("m2", today, (tx) =>
        tx.execute(sql`select 1 from ats_evaluations where posting_id = ${posting}`),
      );
    expect((await evaluations("2026-11-02")).rows).toHaveLength(2);
    expect((await evaluations(leave)).rows).toEqual([]);
  });
});

describe("평가", () => {
  it("면접관은 연락처와 이력 없이 지원서를 보고, 메뉴 건수가 맞는다", async () => {
    const { posting, id } = await ready(true);
    const before = await as("divHead", (tx) => myInterviewCount(tx));
    expect(before).toEqual({ total: 0, waiting: 0 });
    expect(await mine("divHead")).toEqual([]);
    const a = await assigned("divHead", "강본부", posting, id);
    expect(await mine("divHead")).toMatchObject([
      { id: a, title: "영업 담당자", round: "실무 면접", submitted: false },
    ]);
    const seen = await as("divHead", (tx) => viewInterview(tx, a.toUpperCase()));
    expect(seen.answers.answers).toEqual([{ label: "지원 동기", value: "합성동기" }]);
    expect(seen.files).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toMatch(/@example\.com|010-1000|면접 → /);
    // HR 화면은 여전히 열 수 없다.
    await expect(as("divHead", (tx) => viewApplicant(tx, id))).rejects.toThrow("HR 담당자");
    await expect(as("divHead", (tx) => listApplicants(tx, posting))).rejects.toThrow("HR 담당자");
    // 남의 배정 번호로는 열 수 없다.
    await expect(as("a1", (tx) => viewInterview(tx, a))).rejects.toThrow("찾을 수 없");
    await expect(other.as("hrAll", (tx) => viewInterview(tx, a))).rejects.toThrow("찾을 수 없");
    await submit("divHead", a);
    expect(await as("divHead", (tx) => myInterviewCount(tx))).toEqual({ total: 1, waiting: 0 });
  });

  it("점수와 근거를 모두 적어야 하고, 한 번 내면 고칠 수 없다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const [first, second] = GOOD.scores;
    for (const [scores, message] of [
      [[first], "협업"],
      [[first, { ...second, score: 0 }], "점수"],
      [[first, { ...second, score: 2.5 }], "점수"],
      [[first, { ...second, note: "  " }], "근거"],
    ] as const) {
      await expect(
        submit("a1", a, { itemsVersion: 1, scores: [...scores], comment: "" }),
      ).rejects.toThrow(message);
    }
    await expect(submit("divHead", a)).rejects.toThrow("찾을 수 없");
    await submit("a1", a);
    await expect(submit("a1", a)).rejects.toThrow("이미 평가를 냈습니다");
    const stored = await raw(sql`select sealed::text from ats_evaluations`);
    const logs = await raw(sql`select detail::text from audit_logs where target_id = ${id}`);
    await as("a1", (tx) => viewInterview(tx, a));
    const actions = await raw<{ action: string }>(
      sql`select distinct action from audit_logs where target_id in (${id}, ${posting})`,
    );
    expect(actions.map((x) => x.action)).toEqual(
      expect.arrayContaining([
        "ats.interview.plan",
        "ats.interview.assign",
        "ats.interview.view",
        "ats.evaluation.submit",
      ]),
    );
    expect(stored.length).toBeGreaterThan(0);
    expect(JSON.stringify([stored, logs])).not.toMatch(/합성근거|합성의견/);
  });

  it("다른 면접관의 평가는 자기 평가를 낸 뒤, 같은 차수만 보인다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const b = await assigned("lead1", "김일팀", posting, id);
    await submit("lead1", b);
    const names = async (who: string, assignment: string) =>
      (await as(who, (tx) => viewInterview(tx, assignment))).evaluations.map((e) => e.name).sort();
    expect(await names("a1", a)).toEqual([]);
    await submit("a1", a);
    expect(await names("a1", a)).toEqual(["김일팀", "나영업"]);
    // 다음 면접으로 옮기면 앞 면접의 면접관은 더 볼 수 없다.
    await move(posting, id, 1, await stageOf(posting, "임원 면접"));
    await expect(as("a1", (tx) => viewInterview(tx, a))).rejects.toThrow("배정이 끝났거나");
    const later = await assigned("divHead", "강본부", posting, id, 2);
    await submit("divHead", later);
    expect(await names("divHead", later)).toEqual(["강본부"]);
    // 맡은 HR은 모두 본다.
    const hr = await as("hrAll", (tx) => applicantInterviews(tx, posting, id));
    expect(hr.assignments.map((x) => [x.name, x.round, x.evaluation?.comment])).toEqual([
      ["나영업", 1, "합성의견"],
      ["김일팀", 1, "합성의견"],
      ["강본부", 2, "합성의견"],
    ]);
    // 단계를 벗어나도 평가는 남는다.
    await move(posting, id, 2, "final");
    const kept = await as("hrAll", (tx) => applicantInterviews(tx, posting, id));
    expect(kept.assignments.every((x) => x.ended && x.evaluation !== null)).toBe(true);
  });

  it("면접관을 겸하는 HR도 자기 평가를 내기 전에는 그 차수의 평가를 볼 수 없다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const own = await assigned("hrAll", "아인사", posting, id);
    await submit("a1", a);
    const seen = async () =>
      (await as("hrAll", (tx) => applicantInterviews(tx, posting, id))).assignments.find(
        (x) => x.id === a,
      );
    expect(await seen()).toMatchObject({ hidden: true, evaluation: null });
    await submit("hrAll", own);
    expect(await seen()).toMatchObject({ hidden: false, evaluation: { comment: GOOD.comment } });
  });

  it("HR이 평가를 읽은 뒤에는 자신을 배정하거나 되살려 평가할 수 없다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const own = await assigned("hrAll", "아인사", posting, id);
    await submit("a1", a);
    // 배정이 살아 있으면 다시 배정해도 "이미 배정"일 뿐이다.
    await expect(assign(posting, "아인사", id)).rejects.toThrow("모두 이미");
    await c.as("hrAll", (tx) => endAssignment(tx, posting, own));
    const hr = await as("hrAll", (tx) => applicantInterviews(tx, posting, id));
    expect(hr.assignments.find((x) => x.id === a)?.evaluation).toEqual({
      scores: GOOD.scores,
      comment: GOOD.comment,
    });
    await expect(assign(posting, "아인사", id)).rejects.toThrow("자신을 배정할 수 없습니다");
    await expect(assign(posting, "아인사", [id])).rejects.toThrow("자신을 배정할 수 없습니다");
    // DB에 직접 되살려도 막힌다.
    expect(
      await code(
        as("hrAll", (tx) =>
          tx.execute(sql`update ats_interview_assignments set ended_at = null where id = ${own}`),
        ),
      ),
    ).toBe("23514");
    // 아직 평가가 없는 다음 면접은 된다.
    await move(posting, id, 1, await stageOf(posting, "임원 면접"));
    expect((await assign(posting, "아인사", id, 2)).count).toBe(1);
  });
});

describe("DB 권한", () => {
  it("경영진과 맡지 않은 조직의 HR은 배정돼도 면접관 화면만 쓴다", async () => {
    const { posting, id } = await ready(true);
    for (const who of ["exec", "lead2"] as const) {
      const a = await assigned(who, await empNo(who), posting, id);
      expect((await as(who, (tx) => viewInterview(tx, a))).files).toHaveLength(1);
      expect((await as(who, (tx) => applicantPage(tx, id, 1, 1, false))).length).toBeGreaterThan(0);
      for (const denied of [
        as(who, (tx) => viewApplicant(tx, id)),
        as(who, (tx) => listApplicants(tx, posting)),
        as(who, (tx) => applicantInterviews(tx, posting, id)),
        as(who, (tx) => moveApplicants(tx, posting, [{ id, version: 1 }], "final")),
        as(who, (tx) => endAssignment(tx, posting, a)),
      ]) {
        expect(["FORBIDDEN", "NOT_FOUND"]).toContain(await code(denied));
      }
    }
  });

  it("사원과 이어진 시스템 관리자도 배정된 지원자만 본다", async () => {
    const { posting, id } = await ready();
    const unassigned = await receive(posting);
    const userId = await c.run(async (tx) => {
      const { userId: user } = await createUser(tx, {
        email: `linked-${seq}@example.com`,
        employeeId: c.people.b1,
        password: PASSWORD,
        mustChangePassword: false,
      });
      await assignRole(tx, user, { role: "sysadmin" });
      return user;
    });
    const linked = <T>(fn: (tx: Tx) => Promise<T>) =>
      withContext(t.db, c.tenantId, { kind: "user", userId }, fn, { today: TODAY });
    const seen = () => linked((tx) => tx.execute(sql`select id from ats_applications`));
    expect((await seen()).rows).toEqual([]);
    await assign(posting, "라영업", id);
    expect((await seen()).rows).toEqual([{ id }]);
    expect(unassigned).not.toBe(id);
    expect(await code(linked((tx) => listApplicants(tx, posting)))).toBe("FORBIDDEN");
  });

  it("사용 중지된 면접관은 볼 수 없고, 기준만 있는 초안 공고는 지워진다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("m2", await empNo("m2"), posting, id);
    await as("m2", (tx) => viewInterview(tx, a));
    await c.as("admin", (tx) => disableUser(tx, c.users.m2));
    expect(await code(as("m2", (tx) => viewInterview(tx, a)))).not.toBe("성공");
    await expect(assign(posting, await empNo("m2"), id)).rejects.toThrow("바뀌었습니다");
    await c.as("admin", (tx) => enableUser(tx, c.users.m2));

    const draft = await c.as("hrAll", (tx) => createPosting(tx, input(c.orgs.team1)));
    await plan(draft.id);
    await c.as("hrAll", (tx) => deleteDraft(tx, draft.id, 1));
    expect(
      await raw(sql`select 1 from ats_interview_plans where posting_id = ${draft.id}`),
    ).toHaveLength(0);
  });

  it("화면을 거치지 않아도 배정된 사람에게 필요한 것만 보인다", async () => {
    const { posting, id } = await ready(true);
    // 같은 공고의 배정하지 않은 지원자
    const unassigned = await receive(posting, true);
    await move(posting, unassigned, 0, "interview");
    const count = async (who: string, query: ReturnType<typeof sql>) =>
      (await as(who, (tx) => tx.execute(query))).rows.length;
    const a = await assigned("a1", "나영업", posting, id);
    const b = await assigned("lead1", "김일팀", posting, id);
    await submit("lead1", b);
    const evaluations = sql`select 1 from ats_evaluations where posting_id = ${posting}`;
    for (const [person, seen] of [
      [id, 1],
      [unassigned, 0],
    ] as const) {
      expect(await count("a1", sql`select 1 from ats_applications where id = ${person}`)).toBe(
        seen,
      );
      expect(
        await count(
          "a1",
          sql`select 1 from ats_application_pages where application_id = ${person}`,
        ),
      ).toBe(seen);
    }
    expect(await count("a1", evaluations)).toBe(0);
    expect(await count("a1", sql`select 1 from app_ats_interviewers(${id})`)).toBe(0);
    for (const hidden of [
      sql`select 1 from ats_postings`,
      sql`select 1 from ats_posting_revisions`,
      sql`select 1 from ats_application_events`,
      sql`select 1 from ats_interview_plans`,
      sql`select 1 from ats_interview_assignments`,
      sql`select 1 from app_ats_posting_people(${posting})`,
    ]) {
      expect(await count("a1", hidden)).toBe(0);
    }
    for (const who of ["exec", "admin", "m2"]) {
      expect(await count(who, sql`select 1 from ats_applications where id = ${id}`)).toBe(0);
      expect(await count(who, evaluations)).toBe(0);
    }
    expect(await count("hrAll", evaluations)).toBe(1);
    // 맡지 않은 조직의 HR
    expect(await count("lead2", evaluations)).toBe(0);

    const run = (who: string, query: ReturnType<typeof sql>) =>
      code(as(who, (tx) => tx.execute(query)));
    const evaluate = (assignment: string) =>
      sql`insert into ats_evaluations (assignment_id, posting_id, items_version, sealed) values (${assignment}, ${posting}, 1, '{}')`;
    // HR도, 다른 면접관도 남의 평가를 대신 낼 수 없다.
    expect(await run("hrAll", evaluate(a))).toBe("42501");
    expect(await run("lead1", evaluate(a))).toBe("42501");
    expect(await run("lead1", sql`update ats_evaluations set sealed = '{}'`)).toBe("42501");
    expect(await run("hrAll", sql`delete from ats_evaluations`)).toBe("42501");
    const put = (user: string, round = 1) =>
      sql`insert into ats_interview_assignments (application_id, posting_id, round, user_id) values (${id}, ${posting}, ${round}, ${user})`;
    // 면접관이 스스로 배정하거나, 사원과 이어지지 않은 관리자를 배정할 수 없다.
    expect(await run("m2", put(c.users.m2))).toBe("42501");
    expect(await run("a1", put(c.users.a1, 2))).toBe("42501");
    expect(await run("hrAll", put(c.users.admin))).toBe("23514");
    expect(await run("hrAll", put(c.users.m2, 3))).toBe("23514");
    expect(
      await run("hrAll", sql`update ats_interview_assignments set user_id = ${c.users.m2}`),
    ).toBe("42501");
    // 지원자가 지금 있지 않은 면접에는 배정할 수 없다.
    expect(await run("hrAll", put(c.users.m2, 2))).toBe("23514");
    // 배정한 사람과 시각은 보낸 값이 아니라 DB가 적는다.
    await as("hrAll", (tx) =>
      tx.execute(
        sql`insert into ats_interview_assignments (application_id, posting_id, round, user_id, assigned_by, assigned_at, ended_at) values (${id}, ${posting}, 1, ${c.users.m2}, ${c.users.exec}, '2020-01-01', now())`,
      ),
    );
    expect(
      await raw(
        sql`select assigned_by, assigned_at > now() - interval '1 hour' as recent, ended_at from ats_interview_assignments where application_id = ${id} and user_id = ${c.users.m2}`,
      ),
    ).toEqual([{ assigned_by: c.users.hrAll, recent: true, ended_at: null }]);
    // 면접관은 읽기만 하고 지원서를 바꿀 수 없다.
    const changed = await run("a1", sql`update ats_applications set email_confirmed_at = now()`);
    expect(changed).toBe("42501");
  });
});

describe("평가표 확장(2-3g-3)", () => {
  const FULL = {
    items: [
      {
        name: "직무 이해",
        guide: "",
        questions: ["최근 맡은 고객을 설명해 주세요"],
        anchors: ["나열만 함", "", "이유까지 설명함"],
        skip: [2],
      },
      { name: "협업", guide: "" },
      { name: "방향 이해", guide: "", skip: [1] },
    ] as InterviewItem[],
  };
  const opened = (who: string, id: string) => as(who, (tx) => openEvaluation(tx, id));
  // 따로 적지 않으면 부를 때마다 다른 창이다.
  const draftOf = (who: string, id: string, version: number, extra = {}) =>
    as(who, (tx) =>
      saveDraft(tx, id, {
        version,
        writer: randomUUID(),
        itemsVersion: 1,
        scores: [
          { score: 4, note: "초안근거하나" },
          { score: null, note: "" },
        ],
        comment: "초안의견",
        ...extra,
      }),
    );
  const start = async (input = FULL) => {
    const posting = await publish();
    const id = await receive(posting);
    await interviews(posting, TWO);
    await move(posting, id, 0, "interview");
    await plan(posting, 0, input);
    return { posting, id };
  };

  it("질문과 점수 기준을 저장하고, 면접관에게는 자기 면접의 항목만 보낸다", async () => {
    const { posting, id } = await start();
    const saved = await c.as("hrAll", (tx) => interviewPlan(tx, posting));
    expect(saved.items).toEqual(FULL.items);
    const first = await assigned("a1", "나영업", posting, id, 1);
    const seen = await as("a1", (tx) => viewInterview(tx, first));
    await move(posting, id, 1, await stageOf(posting, "임원 면접"));
    const second = await assigned("lead1", "김일팀", posting, id, 2);
    const { skip: _skip, ...jobItem } = FULL.items[0];
    expect(seen.items).toEqual([jobItem, { name: "협업", guide: "" }]);
    expect(JSON.stringify(seen)).not.toContain("방향 이해");
    expect((await as("lead1", (tx) => viewInterview(tx, second))).items.map((i) => i.name)).toEqual(
      ["협업", "방향 이해"],
    );
    await expect(submit("lead1", second, { ...GOOD, scores: [GOOD.scores[0]] })).rejects.toThrow(
      "방향 이해",
    );
    await submit("lead1", second);
    const hr = await c.as("hrAll", (tx) => applicantInterviews(tx, posting, id));
    expect(hr.assignments.find((x) => x.id === second)?.evaluation).toMatchObject({
      scores: GOOD.scores,
    });
  });

  it("질문과 점수 기준에서도 묻지 않을 정보를 막고, 쓰는 면접과 항목이 하나는 있어야 한다", async () => {
    const posting = await publish();
    await interviews(posting, TWO);
    const one = (item: Partial<InterviewItem>) =>
      plan(posting, 0, { items: [{ name: "협업", guide: "", ...item }] });
    await expect(one({ questions: ["혼인 여부를 알려 주세요"] })).rejects.toThrow(
      "만들 수 없습니다",
    );
    await expect(one({ anchors: ["", "혼인 여부", ""] })).rejects.toThrow("만들 수 없습니다");
    await expect(one({ questions: ["1", "2", "3", "4"] })).rejects.toThrow("3개까지");
    await expect(one({ questions: ["가".repeat(201)] })).rejects.toThrow("200자");
    await expect(one({ name: "", questions: ["질문만"] })).rejects.toThrow("이름이 없는");
    await expect(one({ skip: [1, 2] })).rejects.toThrow("면접을 하나 이상");
    await expect(one({ skip: [2] })).rejects.toThrow('"임원 면접"에서 쓸');
    // 없는 면접 번호는 버린다.
    await plan(posting, 0, {
      items: [
        { name: "협업", guide: "", questions: [" ", ""], anchors: ["", "", ""], skip: [] },
        { name: "방향", guide: "", skip: [1] },
        { name: "실무", guide: "", skip: [2, 3] },
      ],
    });
    const { items } = await c.as("hrAll", (tx) => interviewPlan(tx, posting));
    expect(items).toEqual([
      { name: "협업", guide: "" },
      { name: "방향", guide: "", skip: [1] },
      { name: "실무", guide: "", skip: [2] },
    ]);
    // 가장 길게 적어도 저장된다.
    const long = (n: number) => "가".repeat(n);
    await plan(posting, 1, {
      items: Array.from({ length: 10 }, (_, i) => ({
        name: `${i}${long(49)}`,
        guide: long(300),
        questions: [long(200), long(200), long(200)],
        anchors: [long(200), long(200), long(200)],
      })),
    });
  });

  it("서식은 복사본이라 서로 바뀌지 않고, 만든 사람과 전사 HR만 바꾸거나 지운다", async () => {
    const { posting } = await start();
    const save = (who: string, name: string, overwrite = false, planVersion = 1, from = posting) =>
      as(who, (tx) => saveTemplate(tx, from, { planVersion, name, overwrite }));
    const list = (who: string) => as(who, (tx) => listTemplates(tx));
    await expect(save("hrAll", " ")).rejects.toThrow("서식 이름");
    await expect(save("hrAll", "영업", false, 9)).rejects.toThrow("그사이");
    await expect(save("exec", "영업")).rejects.toThrow();
    await expect(save("a1", "영업")).rejects.toThrow();
    await save("hrAll", "영업");
    await expect(save("hrAll", "영업")).rejects.toThrow("이미 있습니다");
    const [row] = await list("hrSales");
    expect(row).toMatchObject({
      name: "영업",
      rounds: TWO,
      items: FULL.items,
      canEdit: false,
    });
    // 공고를 고쳐도 서식은 그대로이고, 서식을 바꿔도 공고는 그대로다.
    await plan(posting, 1);
    expect((await list("hrAll"))[0].items).toEqual(FULL.items);
    const second = await publish();
    await interviews(second, TWO);
    await plan(second, 0, FULL);
    await save("hrAll", "영업", true, 2);
    expect((await list("hrAll"))[0].items).toEqual(PLAN.items);
    expect((await c.as("hrAll", (tx) => interviewPlan(tx, second))).items).toEqual(FULL.items);
    // 범위 HR은 자기 서식만 바꾸고, 전사 HR은 모두 바꾼다.
    await expect(save("hrSales", "영업", true, 2)).rejects.toThrow("만든 사람과 전사 HR만");
    await expect(as("hrSales", (tx) => deleteTemplate(tx, row.id))).rejects.toThrow("지울 수 없는");
    await save("hrSales", "범위 서식", false, 2);
    await save("hrSales", "범위 서식", true, 2);
    const own = (await list("hrSales")).find((x) => x.name === "범위 서식");
    expect(own?.canEdit).toBe(true);
    // 화면을 거치지 않아도 남의 서식은 바꾸거나 지우지 못하고, 만든 사람을 꾸밀 수 없다.
    for (const query of [
      sql`update ats_evaluation_templates set rounds = array['바꿈'] where id = ${row.id} returning id`,
      sql`delete from ats_evaluation_templates where id = ${row.id} returning id`,
    ]) {
      expect((await as("hrSales", (tx) => tx.execute(query))).rows).toEqual([]);
    }
    const forged = await as("hrSales", (tx) =>
      tx.execute(
        sql`insert into ats_evaluation_templates (name, rounds, items, created_by) values ('꾸밈', array['가'], '[{"name":"가","guide":""}]', ${c.users.hrAll}) returning created_by`,
      ),
    );
    expect(forged.rows).toEqual([{ created_by: c.users.hrSales }]);
    await as("hrAll", (tx) => deleteTemplate(tx, own?.id ?? ""));
    // 경영진, 직원, 다른 회사는 읽지 못한다.
    for (const who of ["exec", "a1", "admin"]) {
      await expect(list(who)).rejects.toThrow();
      const direct = await as(who, (tx) => tx.execute(sql`select 1 from ats_evaluation_templates`));
      expect(direct.rows).toEqual([]);
    }
    expect(await other.as("hrAll", (tx) => listTemplates(tx))).toEqual([]);
    await as("hrAll", (tx) => deleteTemplate(tx, row.id));
    await expect(as("hrAll", (tx) => deleteTemplate(tx, row.id))).rejects.toThrow("이미 지웠거나");
    await as("hrAll", (tx) =>
      tx.execute(
        sql`insert into ats_evaluation_templates (name, rounds, items) select '채움' || n, array['가'], '[{"name":"가","guide":""}]' from generate_series(1, 49) n`,
      ),
    );
    await expect(save("hrAll", "쉰하나째", false, 2)).rejects.toThrow("50개까지");
    const actions = await raw<{ action: string }>(
      sql`select distinct action from audit_logs where action like 'ats.template.%'`,
    );
    expect(actions.map((x) => x.action).sort()).toEqual([
      "ats.template.delete",
      "ats.template.save",
    ]);
  });

  it("쓰던 평가는 본인만 이어 쓰고, 내면 지워진다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const own = await assigned("hrAll", (await empNo("hrAll")) as string, posting, id);
    expect(await opened("a1", a)).toMatchObject({ version: 0, savedAt: null, comment: "" });
    expect((await draftOf("a1", a, 0)).version).toBe(1);
    expect(await opened("a1", a)).toMatchObject({
      version: 1,
      scores: [
        { score: 4, note: "초안근거하나" },
        { score: null, note: "" },
      ],
      comment: "초안의견",
    });
    // 다른 창에서 먼저 저장했으면 덮지 않는다.
    await expect(draftOf("a1", a, 0)).rejects.toThrow("다른 창이나 기기");
    expect((await draftOf("a1", a, 1, { comment: "고친초안" })).version).toBe(2);
    await expect(draftOf("a1", a, 1)).rejects.toThrow("다른 창이나 기기");
    // 같은 창이면 응답을 받지 못해 옛 버전을 보내도 이어서 저장한다.
    const writer = randomUUID();
    expect((await draftOf("a1", a, 2, { writer })).version).toBe(3);
    expect((await draftOf("a1", a, 2, { writer })).version).toBe(4);
    for (const wrong of [
      { writer: "x" },
      { version: Number.NaN },
      { comment: "가".repeat(2001) },
    ]) {
      await expect(draftOf("a1", a, 4, wrong)).rejects.toThrow();
    }
    await expect(opened("lead1", a)).rejects.toThrow("찾을 수 없");
    await expect(other.as("a1", (tx) => openEvaluation(tx, a))).rejects.toThrow("찾을 수 없");
    const foreign = await other.as("hrAll", (tx) =>
      tx.execute(sql`select 1 from ats_evaluation_drafts`),
    );
    expect(foreign.rows).toEqual([]);
    // 남은 읽지도 쓰지도 못한다. HR에게는 "평가 전"으로만 보인다.
    await expect(draftOf("lead1", a, 0)).rejects.toThrow("찾을 수 없");
    const rows = (who: string) =>
      as(who, (tx) => tx.execute(sql`select 1 from ats_evaluation_drafts`)).then(
        (r) => r.rows.length,
      );
    expect(await rows("a1")).toBe(1);
    for (const who of ["hrAll", "exec", "admin", "lead1"]) expect(await rows(who)).toBe(0);
    const put = sql`insert into ats_evaluation_drafts (assignment_id, writer, items_version, sealed) values (${a}, ${a}, 1, '{}')`;
    expect(await code(as("hrAll", (tx) => tx.execute(put)))).toBe("42501");
    const hr = await c.as("hrAll", (tx) => applicantInterviews(tx, posting, id));
    expect(hr.assignments.find((x) => x.id === a)).toMatchObject({
      submittedAt: null,
      evaluation: null,
    });
    expect(JSON.stringify(hr)).not.toContain("초안");
    const stored = await raw(sql`select sealed::text from ats_evaluation_drafts`);
    expect(JSON.stringify(stored)).not.toContain("초안");
    // 내면 지워지고, 낸 뒤에는 다시 생기지 않는다.
    await submit("a1", a);
    const left = await raw(sql`select 1 from ats_evaluation_drafts where assignment_id = ${a}`);
    expect(left).toEqual([]);
    await expect(opened("a1", a)).rejects.toThrow("이미 평가를 냈습니다");
    await expect(draftOf("a1", a, 0)).rejects.toThrow("이미 평가를 냈습니다");
    expect(await code(as("a1", (tx) => tx.execute(put)))).toBe("23514");
    // 배정이 끝나면 쓰던 본인도 볼 수 없다.
    await draftOf("hrAll", own, 0);
    expect(await rows("hrAll")).toBe(1);
    await c.as("hrAll", (tx) => endAssignment(tx, posting, own));
    expect(await rows("hrAll")).toBe(0);
    await expect(draftOf("hrAll", own, 1)).rejects.toThrow("찾을 수 없");
  });

  it("항목을 바꾸면 그 면접의 쓰던 평가만 지우고, 지우기 전에 묻는다(M6)", async () => {
    const { posting, id } = await ready();
    const next = await receive(posting);
    await move(posting, next, 0, "interview");
    await move(posting, next, 1, await stageOf(posting, "임원 면접"));
    const a = await assigned("a1", "나영업", posting, id);
    const b = await assigned("lead1", "김일팀", posting, next, 2);
    await draftOf("a1", a, 0);
    await draftOf("lead1", b, 0);
    // 면접 이름을 고치거나 같은 항목을 다시 저장하면 그대로다.
    await interviews(posting, ["실무 면접", "대표 면접"]);
    await plan(posting, 1);
    // 임원 면접에서만 쓰는 항목을 더한다.
    const items = [...PLAN.items, { name: "리더십", guide: "", skip: [1] }];
    await expect(plan(posting, 2, { items })).rejects.toMatchObject({
      effect: { drafts: 1, submitted: 0 },
    });
    expect((await opened("lead1", b)).version).toBe(1);
    await plan(posting, 2, { items }, "hrAll", { drafts: 1, submitted: 0 });
    // 실무 면접의 초안은 그대로 이어 쓰고 낼 수 있다.
    expect(await opened("a1", a)).toMatchObject({ version: 1, itemsVersion: 1 });
    await submit("a1", a);
    expect(await opened("lead1", b)).toMatchObject({
      version: 0,
      itemsVersion: 2,
      comment: "",
      scores: [
        { score: null, note: "" },
        { score: null, note: "" },
        { score: null, note: "" },
      ],
    });
    await expect(draftOf("lead1", b, 0)).rejects.toThrow("평가 항목이 바뀌었습니다");
    // 화면을 거치지 않아도 옛 항목의 초안은 다시 생기지 않는다.
    expect(
      await code(
        as("lead1", (tx) =>
          tx.execute(
            sql`insert into ats_evaluation_drafts (assignment_id, writer, items_version, sealed) values (${b}, ${randomUUID()}, 1, '{}')`,
          ),
        ),
      ),
    ).toBe("23514");
  });
});

describe("공고 화면(2-3g-1)", () => {
  const head = (id: string, who = "hrAll") => as(who, (tx) => postingHead(tx, id));

  it("할 일과 배정 현황이 배정과 평가에 따라 바뀐다", async () => {
    const posting = await publish();
    const id = await receive(posting);
    const rest = await receive(posting);
    expect((await head(posting)).todo).toEqual({
      untold: 2,
      untoldPassed: 0,
      untoldRejected: 0,
      unread: 2,
      unassigned: 0,
      waiting: 0,
      evaluated: 0,
      decide: 0,
      changes: 0,
      away: 0,
      decideStage: "final",
      planMissing: true,
    });
    const unread = () => c.as("hrAll", (tx) => listApplicants(tx, posting, { unread: true }));
    expect((await unread()).applicants).toHaveLength(2);
    await c.as("hrAll", (tx) => viewApplicant(tx, id));
    expect((await unread()).applicants.map((a) => a.id)).toEqual([rest]);

    await move(posting, id, 0, "interview");
    await plan(posting);
    const status = async () => (await c.as("hrAll", (tx) => interviewPlan(tx, posting))).people;
    expect((await head(posting)).todo).toMatchObject({ unassigned: 1, planMissing: false });
    expect((await status())[0]).toMatchObject({ id, interviewers: [] });

    const a = await assigned("a1", "나영업", posting, id);
    expect((await head(posting)).todo).toMatchObject({ unassigned: 0, waiting: 1 });
    expect((await status())[0].interviewers).toEqual([
      { id: a, round: 1, name: "나영업", ended: false, submitted: false, away: false },
    ]);

    await submit("a1", a);
    expect((await head(posting)).todo).toMatchObject({ unassigned: 0, waiting: 0, evaluated: 1 });
    const done = await status();
    expect(done[0].interviewers[0]).toMatchObject({ submitted: true });
    // 현황표에는 점수와 근거를 싣지 않는다.
    expect(JSON.stringify(done)).not.toMatch(/합성근거|합성의견|score/);

    await move(posting, id, 1, "final");
    expect((await head(posting)).todo).toMatchObject({ evaluated: 0, decide: 1 });
    expect(await status()).toEqual([]);

    // 면접으로 되돌아오면 배정이 되살아나지 않으므로 다시 배정할 사람으로 센다.
    await move(posting, id, 2, "interview", "다시 면접");
    expect((await head(posting)).todo).toMatchObject({ unassigned: 1, evaluated: 0 });
    expect((await status())[0].interviewers).toMatchObject([{ ended: true, submitted: true }]);
  });

  it("보드는 불합격을 빼고 이름만, 단계마다 20명까지 싣는다", async () => {
    const posting = await publish();
    const out = await receive(posting);
    await move(posting, out, 0, "rejected");
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) ids.push(await receive(posting));
    await move(posting, ids[0], 0, "interview");
    ids.push(await receive(posting));
    const board = await c.as("hrAll", (tx) => applicantBoard(tx, posting));
    expect(board.byStage).toEqual({ new: 21, interview: 1, rejected: 1 });
    expect(board.applicants.filter((a) => a.stage === "new")).toHaveLength(20);
    expect(board.applicants.filter((a) => a.stage === "interview").map((a) => a.id)).toEqual([
      ids[0],
    ]);
    expect(board.applicants.some((a) => a.id === out)).toBe(false);
    expect(JSON.stringify(board)).not.toMatch(/@example\.com|010-1000|합성경력|sealed/);
  });

  it("경영진은 인원수만 보고, 맡지 않은 HR과 다른 회사는 볼 수 없다", async () => {
    const posting = await publish();
    const id = await receive(posting);
    await move(posting, id, 0, "interview");
    const exec = await head(posting, "exec");
    expect(exec).toMatchObject({ received: 1, canWrite: false, todo: null });
    const row = async (who: string) =>
      (await as(who, (tx) => listPostings(tx))).postings.find((p) => p.id === posting);
    expect((await row("exec"))?.byStage).toEqual([]);
    expect((await row("hrAll"))?.byStage).toEqual([{ stage: "interview", name: "면접", n: 1 }]);
    await expect(as("exec", (tx) => applicantBoard(tx, posting))).rejects.toThrow("맡은 HR");
    await expect(other.as("hrAll", (tx) => applicantBoard(tx, posting))).rejects.toThrow(
      "찾을 수 없습니다",
    );

    await expect(head(posting, "a1")).rejects.toThrow();
    await expect(other.as("hrAll", (tx) => postingHead(tx, posting))).rejects.toThrow(
      "찾을 수 없습니다",
    );
  });

  it("범위 HR은 맡은 공고만 보고, 면접관을 겸해도 남의 공고 인원은 나오지 않는다", async () => {
    const mine = await publish(c.orgs.team1);
    await receive(mine);
    expect((await head(mine, "hrSales")).todo).toMatchObject({ unread: 1 });
    expect((await as("hrSales", (tx) => applicantBoard(tx, mine))).applicants).toHaveLength(1);

    const theirs = await publish(c.rootOrgId);
    const id = await receive(theirs);
    await move(theirs, id, 0, "interview");
    await plan(theirs);
    const { rows } = await t.db.execute<{ emp_no: string }>(
      sql`select e.emp_no from users u join employees e on e.id = u.employee_id where u.id = ${c.users.hrSales}`,
    );
    await assign(theirs, rows[0].emp_no, id);
    await expect(head(theirs, "hrSales")).rejects.toThrow("찾을 수 없습니다");
    await expect(as("hrSales", (tx) => applicantBoard(tx, theirs))).rejects.toThrow();
    const list = await as("hrSales", (tx) => listPostings(tx));
    expect(list.postings.some((p) => p.id === theirs)).toBe(false);
    expect(list.postings.find((p) => p.id === mine)?.byStage).toEqual([
      { stage: "new", name: "접수", n: 1 },
    ]);
  });

  it("현황표는 면접관이 없는 사람부터 50명까지 보인다", async () => {
    const posting = await publish();
    const first = await receive(posting);
    await move(posting, first, 0, "interview");
    await plan(posting);
    const a = await assigned("a1", "나영업", posting, first);
    // 암호문까지 그대로 베끼면 풀 수 없으므로 정상 접수로 채운다.
    for (let i = 0; i < 50; i++) await move(posting, await receive(posting), 0, "interview");
    const view = await c.as("hrAll", (tx) => interviewPlan(tx, posting));
    expect(view.interviewing).toBe(51);
    expect(view.people).toHaveLength(50);
    expect(view.people.some((p) => p.id === first)).toBe(false);
    expect(view.people.every((p) => p.interviewers.length === 0)).toBe(true);
    expect((await head(posting)).todo).toMatchObject({ unassigned: 50, waiting: 1 });
    await c.as("hrAll", (tx) => endAssignment(tx, posting, a));
    expect((await head(posting)).todo).toMatchObject({ unassigned: 51, waiting: 0 });
  });
});

describe("되돌리기(2-3h-2)", () => {
  const undo = (
    posting: string,
    id: string,
    version: number,
    notified: boolean | null = false,
    reason?: string,
    who = "hrAll",
  ) => as(who, (tx) => undoMove(tx, posting, { id, version }, notified, reason));
  const seen = (id: string, who = "hrAll") => as(who, (tx) => viewApplicant(tx, id));

  it("본인의 마지막 이동을 이유 없이 되돌리고, 그 이동으로 끝난 배정만 되살린다", async () => {
    const { posting, id } = await ready();
    const kept = await assigned("a1", "나영업", posting, id);
    const dropped = await assigned("lead1", "김일팀", posting, id);
    await c.as("hrAll", (tx) => endAssignment(tx, posting, dropped));
    await move(posting, id, 1, "final");
    await expect(as("a1", (tx) => viewInterview(tx, kept))).rejects.toThrow("배정이 끝났거나");
    expect((await seen(id)).undoTo).toBe("interview");
    // 옮긴 본인이 아니면 되돌릴 수 없다.
    expect((await seen(id, "hrSales")).undoTo).toBeNull();
    await expect(undo(posting, id, 2, false, undefined, "hrSales")).rejects.toThrow("옮긴 본인");
    await expect(undo(posting, id, 2, null)).rejects.toThrow("골라 주세요");
    await expect(undo(posting, id, 1)).rejects.toThrow("그사이");
    expect(await undo(posting, id, 2)).toEqual({ to: "실무 면접", revived: false });
    expect((await as("a1", (tx) => viewInterview(tx, kept))).id).toBe(kept);
    await expect(as("lead1", (tx) => viewInterview(tx, dropped))).rejects.toThrow(
      "배정이 끝났거나",
    );
    const after = await seen(id);
    expect(after).toMatchObject({ stage: "interview", round: 1, version: 3, undoTo: null });
    expect(after.history[0]).toMatchObject({ undo: true, notified: false, reason: null });
    // 되돌린 것을 다시 되돌릴 수는 없다.
    await expect(undo(posting, id, 3)).rejects.toThrow("되돌릴 수 없는");
    const logs = await raw<{ action: string; by: string | null }>(
      sql`select action, detail ->> 'by' as by from audit_logs where target_id = ${id} and (action = 'ats.application.undo' or detail ->> 'by' = 'undo') order by action`,
    );
    expect(logs).toEqual([
      { action: "ats.application.undo", by: null },
      { action: "ats.interview.assign", by: "undo" },
    ]);
  });

  it("안내가 나갔거나 옮긴 뒤 평가가 나왔으면 이유가 필요하다", async () => {
    const { posting, id } = await ready();
    await move(posting, id, 1, await stageOf(posting, "임원 면접"));
    await expect(undo(posting, id, 2, true)).rejects.toThrow("이유를 적어");
    const a = await assigned("a1", "나영업", posting, id, 2);
    await submit("a1", a);
    await expect(undo(posting, id, 2, false)).rejects.toThrow("이유를 적어");
    await undo(posting, id, 2, true, "일정 착오");
    const { history } = await seen(id);
    expect(history[0]).toMatchObject({ undo: true, notified: true, reason: "일정 착오" });
    // 되돌아온 뒤에도 낸 평가는 남는다.
    const hr = await as("hrAll", (tx) => applicantInterviews(tx, posting, id));
    expect(hr.assignments.find((x) => x.id === a)).toMatchObject({ ended: true });
  });

  it("이미 알린 합격·불합격은 되돌리거나 바꿀 수 없다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    await move(posting, id, 1, "rejected");
    await expect(undo(posting, id, 2, true, "착오")).rejects.toThrow("이미 알린 결과");
    const change = (notified: boolean | null) =>
      c.as("hrAll", (tx) =>
        moveApplicants(tx, posting, [{ id, version: 2 }], "final", "착오", notified),
      );
    await expect(change(null)).rejects.toThrow("안내가 나갔는지");
    await expect(change(true)).rejects.toThrow("이미 알린 결과");
    // 화면을 거치지 않아도 DB가 막는다.
    for (const [undone, notified] of [
      [true, true],
      [false, null],
      [true, null],
    ] as const) {
      expect(
        await code(
          c.as("hrAll", (tx) =>
            tx.execute(
              sql`insert into ats_application_events (application_id, version, from_stage, to_stage, reason, undo, notified) values (${id}, 3, 'rejected', 'interview', '{}', ${undone}, ${notified})`,
            ),
          ),
        ),
      ).toBe("23514");
    }
    await undo(posting, id, 2);
    expect(await seen(id)).toMatchObject({ stage: "interview", decidedAt: null });
    expect((await as("a1", (tx) => viewInterview(tx, a))).id).toBe(a);
  });

  it("남의 평가를 볼 수 있었던 HR의 배정은 누가 되돌려도 되살리지 않는다", async () => {
    const { posting, id } = await ready();
    const peer = await assigned("a1", "나영업", posting, id);
    const own = await assigned("hrAll", "아인사", posting, id);
    const live = async () =>
      (
        await raw<{ id: string }>(
          sql`select id from ats_interview_assignments where application_id = ${id} and ended_at is null`,
        )
      )
        .map((x) => x.id)
        .sort();
    // 아직 평가가 없으면 읽을 것도 없으므로 되살린다.
    await move(posting, id, 1, "final");
    expect(await live()).toEqual([]);
    await undo(posting, id, 2);
    expect(await live()).toEqual([peer, own].sort());
    await submit("a1", peer);
    await as("hrSales", (tx) => moveApplicants(tx, posting, [{ id, version: 3 }], "final"));
    await undo(posting, id, 4, false, undefined, "hrSales");
    expect(await live()).toEqual([peer]);
    await expect(submit("hrAll", own)).rejects.toThrow("배정이 끝났거나");
  });

  it("그사이 그만둔 면접관은 되살리지 않는다", async () => {
    const { posting, id } = await ready();
    await assigned("m2", await empNo("m2"), posting, id);
    await move(posting, id, 1, "final");
    await c.as("admin", (tx) => disableUser(tx, c.users.m2));
    await undo(posting, id, 2);
    const hr = await as("hrAll", (tx) => applicantInterviews(tx, posting, id));
    expect(hr.assignments).toMatchObject([{ ended: true }]);
    await c.as("admin", (tx) => enableUser(tx, c.users.m2));
  });
});

describe("면접관 자동 배정과 교체(2-3h-3)", () => {
  const staff = async (
    posting: string,
    before: string[],
    after: string[],
    rounds = [1],
    who = "hrAll",
  ) => {
    const ids = (names: string[]) => Promise.all(names.map(userOf));
    const input = { rounds, before: await ids(before), after: await ids(after) };
    return as(who, (tx) => setPostingInterviewers(tx, posting, input));
  };
  const live = async (id: string) =>
    (
      await raw<{ name: string }>(
        sql`select e.name from ats_interview_assignments m join users u on u.id = m.user_id
          join employees e on e.id = u.employee_id
          where m.application_id = ${id} and m.ended_at is null order by e.name`,
      )
    ).map((x) => x.name);
  const change = (who: string, id: string, kind: string, to = "", reason = "출장") =>
    as(who, (tx) => changeInterviewer(tx, id, { kind, to, reason }));

  it("포지션마다 다른 면접관이 자동 배정되고, 명단을 바꿔도 이미 있는 지원자는 그대로다", async () => {
    const [sales, marketing] = [await publish(), await publish()];
    for (const posting of [sales, marketing]) {
      await interviews(posting, TWO);
      await plan(posting);
    }
    await staff(sales, [], ["나영업", "김일팀"]);
    await staff(marketing, [], ["바마케"]);
    const [one, two] = [await receive(sales), await receive(marketing)];
    const result = await move(sales, one, 0, "interview");
    expect(result).toEqual({ count: 1, lost: 0, assigned: 1, interview: true });
    await move(marketing, two, 0, "interview");
    expect(await live(one)).toEqual(["김일팀", "나영업"]);
    expect(await live(two)).toEqual(["바마케"]);
    const logs = await raw<{ detail: { by?: string } }>(
      sql`select detail from audit_logs where action = 'ats.interview.assign' and target_id = ${one}`,
    );
    expect(logs.map((x) => x.detail.by)).toEqual(["auto", "auto"]);

    await expect(staff(sales, ["나영업"], ["바마케"])).rejects.toThrow("그사이");
    await staff(sales, ["김일팀", "나영업"], ["바마케"]);
    expect(await live(one)).toEqual(["김일팀", "나영업"]);
    const later = await receive(sales);
    await move(sales, later, 0, "interview");
    expect(await live(later)).toEqual(["바마케"]);
    // 면접관을 정하지 않은 면접으로 가면 배정되지 않고, 면접이 아니면 끝난다.
    expect(await move(sales, later, 1, await stageOf(sales, "임원 면접"))).toMatchObject({
      assigned: 0,
      interview: true,
    });
    expect(await live(later)).toEqual([]);
    // 여러 면접에 한 번에 정할 수 있다.
    await staff(sales, ["바마케"], ["나영업"], [1, 2]);
    await move(sales, one, 1, await stageOf(sales, "임원 면접"));
    expect(await live(one)).toEqual(["나영업"]);
  });

  it("맡은 HR만 명단을 정하고, 면접이 아닌 단계·계정 없는 직원·다른 회사 직원은 막는다", async () => {
    const posting = await publish(c.orgs.marketing);
    await expect(staff(posting, [], ["나영업"], [1], "hrSales")).rejects.toThrow("찾을 수 없");
    await expect(staff(posting, [], ["나영업"], [1], "exec")).rejects.toThrow("맡은 HR");
    await expect(staff(posting, [], ["나영업"], [7])).rejects.toThrow("다시 선택");
    await expect(staff(posting, [], ["다영업"])).rejects.toThrow("재직 중이 아니거나");
    await expect(
      c.as("hrAll", (tx) =>
        setPostingInterviewers(tx, posting, { rounds: [1], before: [], after: [other.users.a1] }),
      ),
    ).rejects.toThrow("재직 중이 아니거나");
    await staff(posting, [], ["나영업"]);
    // 면접 단계를 지우면 명단도 지워진다.
    await c.as("hrAll", async (tx) => {
      const { version, stages } = await stageEditor(tx, posting);
      await setStages(
        tx,
        posting,
        version,
        stages.filter((s) => s.kind !== "interview"),
      );
    });
    expect(
      await raw(sql`select 1 from ats_posting_interviewers where posting_id = ${posting}`),
    ).toEqual([]);
  });

  it("쉬는 면접관은 빼고 배정하고 HR에게 알린다(M2)", async () => {
    const posting = await publish();
    await plan(posting);
    await staff(posting, [], ["나영업", "김일팀"]);
    await c.as("admin", (tx) => disableUser(tx, c.users.a1));
    const id = await receive(posting);
    await move(posting, id, 0, "interview");
    const alerts = async () =>
      (await c.as("hrAll", (tx) => interviewAlerts(tx))).postings.find((x) => x.id === posting);
    expect(await live(id)).toEqual(["김일팀"]);
    expect(await alerts()).toMatchObject({ away: 1, unassigned: 0 });
    expect(
      (await c.as("hrAll", (tx) => interviewPlan(tx, posting))).interviews[0].staff,
    ).toMatchObject([
      { name: "김일팀", away: false },
      { name: "나영업", away: true },
    ]);
    await c.as("admin", (tx) => enableUser(tx, c.users.a1));
    expect(await alerts()).toBeUndefined();
  });

  it("직원 목록은 맡은 HR과 배정된 면접관만 보고, 이름·부서·직책만 싣는다(M3)", async () => {
    const { posting, id } = await ready();
    const list = (who: string) => as(who, (tx) => interviewerDirectory(tx));
    // 앞 시험의 배정이 남아 있지 않아야 한다.
    await raw(
      sql`delete from ats_interview_assignments where user_id = ${c.users.divHead} and ended_at is null`,
    );
    expect(await list("divHead")).toEqual([]);
    const all = await list("hrSales");
    expect(Object.keys(all[0]).sort()).toEqual(["duty", "id", "name", "org"]);
    expect(all.map((x) => x.name)).toEqual(expect.arrayContaining(["나영업", "바마케"]));
    expect(all.map((x) => x.name)).not.toContain("다영업");
    expect(all.some((x) => Object.values(other.users).includes(x.id))).toBe(false);
    const a = await assigned("divHead", await empNo("divHead"), posting, id);
    expect(await list("divHead")).toHaveLength(all.length);
    await c.as("hrAll", (tx) => endAssignment(tx, posting, a));
    expect(await list("divHead")).toEqual([]);
  });

  it("면접관이 그 지원자 한 명만 다른 직원에게 넘기고, 원래 면접관은 바로 볼 수 없다", async () => {
    const { posting, id } = await ready();
    const second = await receive(posting);
    await move(posting, second, 0, "interview");
    const a = await assigned("a1", "나영업", posting, id);
    await assign(posting, "나영업", second);
    const to = await userOf("바마케");
    await expect(change("a1", a, "replace", to, "")).rejects.toThrow("이유를 적어");
    await expect(change("a1", a, "replace", "")).rejects.toThrow("골라 주세요");
    await expect(change("a1", a, "replace", c.users.a1)).rejects.toThrow("할 수 없는 직원");
    await expect(change("a1", a, "replace", other.users.m2)).rejects.toThrow("할 수 없는 직원");
    await expect(change("m2", a, "replace", to)).rejects.toThrow("이미 끝났거나");
    await change("a1", a, "replace", to, "합성출장");
    expect(await live(id)).toEqual(["바마케"]);
    expect(await live(second)).toEqual(["나영업"]);
    await expect(as("a1", (tx) => viewInterview(tx, a))).rejects.toThrow("배정이 끝났거나");
    await expect(change("a1", a, "replace", to)).rejects.toThrow("이미 끝났거나");
    // 새 면접관의 메인 화면에 새 배정으로 보이고, 열면 꺼진다. 지원자 이름은 싣지 않는다.
    const mineAlerts = async () =>
      (await as("m2", (tx) => interviewAlerts(tx))).mine.filter((x) => x.fresh);
    const fresh = await mineAlerts();
    expect(JSON.stringify(fresh)).not.toMatch(/합성/);
    const [row] = await raw<{ id: string }>(
      sql`select id from ats_interview_assignments where application_id = ${id} and user_id = ${to}`,
    );
    expect(fresh.map((x) => x.id)).toContain(row.id);
    await as("m2", (tx) => viewInterview(tx, row.id));
    expect((await mineAlerts()).map((x) => x.id)).not.toContain(row.id);
    // 이유는 맡은 HR에게만 보이고, 확인하면 사라진다. DB에는 암호문만 있다.
    const changes = async () => (await c.as("hrAll", (tx) => interviewPlan(tx, posting))).changes;
    const [log] = await changes();
    expect(log).toMatchObject({
      applicationId: id,
      kind: "replace",
      from: "나영업",
      to: "바마케",
      reason: "합성출장",
    });
    expect(
      JSON.stringify(await raw(sql`select reason from ats_interviewer_changes`)),
    ).not.toContain("합성출장");
    for (const who of ["a1", "m2", "hrMkt", "exec"]) {
      if (!(who in c.users)) continue;
      const seen = await as(who, (tx) =>
        tx.execute(sql`select 1 from ats_interviewer_changes where posting_id = ${posting}`),
      );
      expect(seen.rows).toEqual([]);
    }
    await expect(as("a1", (tx) => confirmChange(tx, posting, log.id))).rejects.toThrow();
    await c.as("hrAll", (tx) => confirmChange(tx, posting, log.id));
    await expect(c.as("hrAll", (tx) => confirmChange(tx, posting, log.id))).rejects.toThrow("이미");
    expect(await changes()).toEqual([]);
  });

  it("대신할 사람이 없으면 빠지되, 마지막 한 명은 빠지지 못하고 일정 조율을 부탁한다(M4)", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const b = await assigned("m2", "바마케", posting, id);
    expect((await as("a1", (tx) => viewInterview(tx, a))).others).toBe(1);
    await change("a1", a, "leave");
    expect(await live(id)).toEqual(["바마케"]);
    await expect(change("m2", b, "leave")).rejects.toThrow("마지막 면접관");
    await change("m2", b, "schedule", "", "그날 외근");
    await expect(change("m2", b, "schedule")).rejects.toThrow("이미 HR에게");
    expect(await live(id)).toEqual(["바마케"]);
    expect(await as("m2", (tx) => viewInterview(tx, b))).toMatchObject({ others: 0, asked: true });
    expect((await c.as("hrAll", (tx) => postingHead(tx, posting))).todo).toMatchObject({
      changes: 2,
    });
  });

  it("평가를 쓰기 시작했거나 냈으면 넘기거나 빠질 수 없다(M5)", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const b = await assigned("m2", "바마케", posting, id);
    const to = await userOf("김일팀");
    await as("a1", (tx) => saveDraft(tx, a, { version: 0, writer: randomUUID(), ...GOOD }));
    for (const kind of ["replace", "leave", "schedule"]) {
      await expect(change("a1", a, kind, to)).rejects.toThrow("쓰기 시작한");
    }
    await submit("m2", b);
    await expect(change("m2", b, "leave")).rejects.toThrow("쓰기 시작한");
    // 맡은 HR도 같다.
    await expect(change("hrAll", a, "replace", to)).rejects.toThrow("쓰기 시작한");
  });

  it("맡은 HR이 바꾼 것은 다시 알리지 않고, 맡지 않은 HR은 바꿀 수 없다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const to = await userOf("바마케");
    await expect(change("exec", a, "replace", to)).rejects.toThrow("이미 끝났거나");
    await expect(
      other.as("hrAll", (tx) =>
        changeInterviewer(tx, a, { kind: "replace", to: other.users.m2, reason: "다른 회사" }),
      ),
    ).rejects.toThrow("이미 끝났거나");
    await change("hrAll", a, "replace", to);
    expect(await live(id)).toEqual(["바마케"]);
    expect((await c.as("hrAll", (tx) => interviewPlan(tx, posting))).changes).toEqual([]);
  });

  it("바뀐 항목은 면접관이 다시 열 때까지 메인 화면에 알린다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const alert = async () =>
      (await as("a1", (tx) => interviewAlerts(tx))).mine.find((x) => x.id === a);
    await as("a1", (tx) => viewInterview(tx, a));
    expect(await alert()).toMatchObject({ fresh: false, changed: false });
    await plan(posting, 1, { items: [PLAN.items[1]] });
    expect(await alert()).toMatchObject({ changed: true });
    expect((await as("a1", (tx) => viewInterview(tx, a))).changed).toBe(true);
    expect(await alert()).toMatchObject({ changed: false });
  });

  it("평가 항목이 바뀌면 다른 맡은 HR과 이미 평가를 낸 면접관에게도 알린다(N10)", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    await as("a1", (tx) => viewInterview(tx, a));
    await submit("a1", a);
    const hr = async (who: string) =>
      (await as(who, (tx) => interviewAlerts(tx))).postings.find((x) => x.id === posting)?.items ??
      0;
    // 처음 정한 것은 알리지 않는다.
    expect(await hr("hrSales")).toBe(0);
    await plan(posting, 1, { items: [PLAN.items[1]] }, "hrAll", { drafts: 0, submitted: 1 });
    expect(await hr("hrAll")).toBe(0);
    expect(await hr("hrSales")).toBe(1);
    const mine = async () =>
      (await as("a1", (tx) => interviewAlerts(tx))).mine.find((x) => x.id === a);
    expect(await mine()).toMatchObject({ submitted: true, changed: true });
    await as("a1", (tx) => viewInterview(tx, a));
    expect(await mine()).toBeUndefined();
    await expect(c.as("hrAll", (tx) => confirmItems(tx, posting, 2))).rejects.toThrow("이미 확인");
    await expect(as("a1", (tx) => confirmItems(tx, posting, 2))).rejects.toThrow();
    // 화면에서 본 뒤 또 바뀐 것은 확인되지 않는다.
    await plan(posting, 2, PLAN, "hrAll", { drafts: 0, submitted: 1 });
    await c.as("hrSales", (tx) => confirmItems(tx, posting, 2));
    expect(await hr("hrSales")).toBe(1);
    await c.as("hrSales", (tx) => confirmItems(tx, posting, 3));
    expect(await hr("hrSales")).toBe(0);
  });

  it("면접관을 겸한 맡은 HR의 부탁은 다른 HR에게 알린다", async () => {
    const { posting, id } = await ready();
    const own = await assigned("hrSales", await empNo("hrSales"), posting, id);
    await change("hrSales", own, "schedule");
    expect((await c.as("hrAll", (tx) => interviewPlan(tx, posting))).changes).toMatchObject([
      { kind: "schedule" },
    ]);
  });

  it("다른 평가를 읽은 HR에게는 넘길 수 없고, 자동 배정에서도 빠진다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const b = await assigned("m2", "바마케", posting, id);
    await submit("a1", a);
    await expect(change("m2", b, "replace", c.users.hrSales)).rejects.toThrow("읽었을 수 있어");
    await as("hrAll", (tx) =>
      setPostingInterviewers(tx, posting, {
        rounds: [1],
        before: [],
        after: [c.users.hrSales, c.users.lead1],
      }),
    );
    // 면접을 떠났다가 다시 온다.
    await move(posting, id, 1, "final");
    await as("hrAll", (tx) =>
      moveApplicants(tx, posting, [{ id, version: 2 }], "interview", "다시 봄"),
    );
    expect(await live(id)).toEqual(["김일팀"]);
  });

  it("앱을 거치지 않아도 남의 배정·명단·확인 표시를 꾸밀 수 없다", async () => {
    const { posting, id } = await ready();
    const a = await assigned("a1", "나영업", posting, id);
    const b = await assigned("lead1", "김일팀", posting, id);
    const run = (who: string, query: ReturnType<typeof sql>) =>
      code(as(who, (tx) => tx.execute(query)));
    const put = (assignment: string, from: string, by: string) =>
      sql`insert into ats_interviewer_changes (id, assignment_id, posting_id, application_id, round, kind, from_user, reason, created_by, seen_at)
        values (${randomUUID()}, ${assignment}, ${posting}, ${id}, 1, 'leave', ${from}, '{}', ${by}, now())`;
    expect(await run("a1", put(b, c.users.lead1, c.users.lead1))).toBe("42501");
    expect(await run("m2", put(a, c.users.a1, c.users.a1))).toBe("42501");
    const staffRow = sql`insert into ats_posting_interviewers (posting_id, round, user_id) values (${posting}, 1, ${c.users.a1})`;
    expect(await run("a1", staffRow)).toBe("42501");
    await staff(posting, [], ["나영업"]);
    await run("a1", sql`delete from ats_posting_interviewers where posting_id = ${posting}`);
    expect(
      await raw(sql`select 1 from ats_posting_interviewers where posting_id = ${posting}`),
    ).toHaveLength(1);
    expect(
      await run("a1", sql`update ats_interview_assignments set seen_at = now() where id = ${a}`),
    ).toBe("42501");
    expect(await run("hrAll", sql`select 1 from ats_interview_plan_revisions`)).toBe("42501");
    // 자기 배정이면 되지만 만든 사람과 확인 표시는 DB가 채운다.
    expect(await run("a1", put(a, c.users.lead1, c.users.lead1))).toBe("성공");
    const [row] = await raw<{ id: string }>(
      sql`select id, from_user, created_by, seen_at from ats_interviewer_changes where assignment_id = ${a}`,
    );
    expect(row).toMatchObject({ from_user: c.users.a1, created_by: c.users.a1, seen_at: null });
    expect(
      await run(
        "hrAll",
        sql`update ats_interviewer_changes set kind = 'schedule' where id = ${row.id}`,
      ),
    ).toBe("42501");
    expect(await live(id)).toEqual(["김일팀"]);
  });
});
