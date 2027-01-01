import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withContext } from "@/modules/auth";
import type { Tx } from "@/modules/core-hr";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { syntheticPdf } from "@/test/pdf-fixture";
import {
  applicantNeighbors,
  applicantPage,
  CareerIntake,
  createPosting,
  listApplicants,
  listPostings,
  moveApplicants,
  movePosting,
  setCareer,
  setStages,
  stageEditor,
  updatePosting,
  viewApplicant,
  viewPosting,
} from ".";
import {
  DEFAULT_FORM,
  NO_CRITERIA,
  NOTICE_VERSION,
  needsReason,
  SECTION_KEYS,
  stageFlow,
} from "./labels";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;
let seq = 0;
type Who = Parameters<typeof c.as>[0];
const as = <T>(who: string, fn: (tx: Tx) => Promise<T>) => c.as(who as Who, fn);
const raw = async <T>(query: ReturnType<typeof sql>) => (await t.db.execute(query)).rows as T[];
const intake = () => new CareerIntake(t.db, { today: TODAY, sender: async () => "mocked" });
const content = (orgId: string) => ({
  orgId,
  jobCodeId: null,
  title: "영업 담당자",
  tagline: "",
  sections: SECTION_KEYS,
  teamIntro: "",
  spaceIntro: "",
  criteria: { ...NO_CRITERIA, career: "experienced" as const, min: 3 },
  employmentType: "regular" as const,
  headcount: 2,
  workLocation: "서울",
  summary: "신규 고객",
  responsibilities: ["상담"],
  requirements: ["경력"],
  preferred: [],
  conditions: "연봉 4,000만원",
  process: "",
  closesOn: null,
  form: { ...DEFAULT_FORM, questions: [{ label: "지원 동기", long: true, required: true }] },
});
const publish = (orgId = c.orgs.team1) =>
  c.as("hrAll", async (tx) => {
    const { id } = await createPosting(tx, content(orgId));
    await movePosting(tx, id, 1, "publish", 90);
    return id;
  });
// 접수까지 마친 지원서를 만든다.
async function receive(
  postingId: string,
  over: {
    name?: string;
    email?: string;
    phone?: string;
    file?: boolean;
    // 제출하지 않고 작성 중에 멈춘다
    draft?: boolean;
    confirm?: boolean;
  } = {},
) {
  const n = ++seq;
  const ticket = randomBytes(32).toString("base64url");
  const email = over.email ?? `a${n}@example.com`;
  await intake().apply("review-co", `c${n}`, {
    postingId,
    version: 2,
    ticket,
    consent: true,
    notice: NOTICE_VERSION,
    application: {
      name: over.name ?? `합성${n}`,
      email,
      phone: over.phone ?? `010-0000-${String(n).padStart(4, "0")}`,
      career: "합성경력",
      careerYears: "y1",
      education: "",
      coverLetter: "",
      answers: ["합성동기"],
    },
  });
  if (over.file) {
    const bytes = await syntheticPdf(2);
    await intake().attach("review-co", `c${n}`, ticket, 1, async () => ({
      name: "이력서.pdf",
      bytes,
    }));
  }
  if (!over.draft) {
    const done = await intake().finish("review-co", ticket, email, over.file ? 1 : 0);
    if (over.confirm !== false) {
      await intake().confirm("review-co", String(done.testPath).split("#token=")[1]);
    }
  }
  const [row] = await raw<{ id: string }>(
    sql`select id from ats_applications where posting_id = ${postingId} order by created_at desc, id limit 1`,
  );
  return row.id;
}
async function code(run: Promise<unknown>) {
  try {
    await run;
    return "성공";
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
}
const move = (
  posting: string,
  id: string,
  version: number,
  to: string,
  reason?: string,
  who = "hrAll",
) => as(who, (tx) => moveApplicants(tx, posting, [{ id, version }], to, reason, false));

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
      (tx) => startSubscription(tx, { module: "ats", startDate: TODAY, basis: "지원자 시험" }),
      { today: TODAY },
    );
  }
  await c.as("hrAll", (tx) =>
    setCareer(tx, { slug: "review-co", open: true, version: 0, confirmed: false }),
  );
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.client.close();
});

describe("지원자 보기", () => {
  it("맡은 HR만 보고, 경영진은 인원수만 본다", async () => {
    const team = await publish();
    const marketing = await publish(c.orgs.marketing);
    const id = await receive(team, { name: "합성가나다" });
    const far = await receive(marketing);
    const list = await c.as("hrSales", (tx) => listApplicants(tx, team));
    expect(list.applicants).toMatchObject([{ id, name: "합성가나다", unread: true, stage: "new" }]);
    expect(JSON.stringify(list)).not.toMatch(/@example\.com|010-0000-/);
    // 맡지 않은 조직의 공고와 지원서
    await expect(c.as("hrSales", (tx) => listApplicants(tx, marketing))).rejects.toThrow(
      "찾을 수 없",
    );
    await expect(c.as("hrSales", (tx) => viewApplicant(tx, far))).rejects.toThrow("찾을 수 없");
    await expect(c.as("exec", (tx) => listApplicants(tx, team))).rejects.toThrow("맡은 HR");
    await expect(c.as("exec", (tx) => viewApplicant(tx, id))).rejects.toThrow("찾을 수 없");
    const [counted] = (await c.as("exec", (tx) => listPostings(tx))).postings.filter(
      (p) => p.id === team,
    );
    expect(counted).toMatchObject({ received: 1, unread: 1 });
    for (const who of ["admin", "lead1", "a1"]) {
      await expect(as(who, (tx) => viewApplicant(tx, id))).rejects.toThrow("HR 담당자와 경영진만");
    }
    await expect(other.as("hrAll", (tx) => viewApplicant(tx, id))).rejects.toThrow("찾을 수 없");
  });

  it("화면을 거치지 않아도 DB에서 맡은 HR에게만 보인다", async () => {
    const marketing = await publish(c.orgs.marketing);
    const id = await receive(marketing, { file: true });
    await move(marketing, id, 0, "document");
    const tables = {
      ats_applications: "id",
      ats_application_files: "application_id",
      ats_application_pages: "application_id",
      ats_application_events: "application_id",
    };
    const count = async (who: string, table: string, key: string) =>
      (
        await as(who, (tx) =>
          tx.execute(
            sql`select 1 from ${sql.identifier(table)} where ${sql.identifier(key)} = ${id}`,
          ),
        )
      ).rows.length;
    for (const [table, key] of Object.entries(tables)) {
      expect(await count("hrAll", table, key)).toBeGreaterThan(0);
      // hrSales는 다른 조직을 맡은 HR이다.
      for (const who of ["hrSales", "exec", "admin", "lead1", "a1"]) {
        expect(await count(who, table, key)).toBe(0);
      }
    }
    // 접수한 첨부는 맡은 HR도 지울 수 없다.
    await as("hrAll", (tx) => tx.execute(sql`delete from ats_application_files`));
    expect(await count("hrAll", "ats_application_files", "application_id")).toBe(1);
    // 주소의 번호가 대문자여도 열린다.
    expect((await as("hrAll", (tx) => viewApplicant(tx, id.toUpperCase()))).id).toBe(id);
  });

  it("낼 때의 질문과 답을 보이고, 연 뒤에는 읽지 않음이 사라지며 기록이 남는다", async () => {
    const posting = await publish();
    const id = await receive(posting, { file: true });
    // 접수한 뒤 질문을 바꿔도 답은 그대로다.
    await c.as("hrAll", (tx) =>
      updatePosting(tx, posting, 2, {
        ...content(c.orgs.team1),
        form: { ...DEFAULT_FORM, career: "off", questions: [] },
        criteria: NO_CRITERIA,
        reason: "질문 정리",
        fairChange: true,
      }),
    );
    const seen = await c.as("hrAll", (tx) => viewApplicant(tx, id));
    expect(seen.answers.answers).toEqual([{ label: "지원 동기", value: "합성동기" }]);
    expect(seen.form?.questions).toHaveLength(1);
    // 조건에 못 미쳐도 접수되고, 낼 때 본 조건과 답을 함께 준다(L4).
    expect(seen.criteria).toMatchObject({ career: "experienced", min: 3 });
    expect(seen.answers.careerYears).toBe("y1");
    expect(seen.files).toMatchObject([{ no: 1, name: "이력서.pdf", pages: [{}, {}] }]);
    const page = (record: boolean, file = 1, no = 2, who = "hrAll") =>
      as(who, (tx) => applicantPage(tx, id, file, no, record));
    expect([...(await page(true)).subarray(0, 2)]).toEqual([0xff, 0xd8]);
    await page(false);
    for (const [file, no] of [
      [1, 3],
      [2, 1],
      [1.5, 1],
    ]) {
      await expect(page(false, file, no)).rejects.toThrow("찾을 수 없");
    }
    await expect(page(false, 1, 1, "exec")).rejects.toThrow("찾을 수 없");
    expect((await c.as("hrAll", (tx) => listApplicants(tx, posting))).applicants[0].unread).toBe(
      false,
    );
    const logs = await raw<{ action: string; detail: unknown }>(
      sql`select action, detail from audit_logs where target_id = ${id} and action like 'ats.application.%' order by at`,
    );
    expect(logs.map((l) => l.action)).toEqual([
      "ats.application.receive",
      "ats.application.view",
      "ats.application.file",
    ]);
    expect(JSON.stringify(logs)).not.toMatch(/합성|example\.com|이력서/);
  });

  it("메일을 확인하지 않은 지원자도 똑같이 보이고 표시만 다르다", async () => {
    const posting = await publish();
    const yes = await receive(posting);
    const no = await receive(posting, { confirm: false });
    const { applicants } = await c.as("hrAll", (tx) => listApplicants(tx, posting));
    expect(new Map(applicants.map((a) => [a.id, a.emailConfirmed]))).toEqual(
      new Map([
        [yes, true],
        [no, false],
      ]),
    );
    expect((await c.as("hrAll", (tx) => viewApplicant(tx, yes))).emailConfirmed).toBe(true);
    expect((await c.as("hrAll", (tx) => viewApplicant(tx, no))).emailConfirmed).toBe(false);
    await move(posting, no, 0, "document");
  });

  it("제출을 마치지 않은 지원서는 보이지 않고 인원수에도 들지 않는다", async () => {
    const posting = await publish();
    const id = await receive(posting, { draft: true });
    expect(await c.as("hrAll", (tx) => viewPosting(tx, posting))).toMatchObject({ received: 0 });
    expect((await c.as("hrAll", (tx) => listApplicants(tx, posting))).applicants).toEqual([]);
    await expect(c.as("hrAll", (tx) => viewApplicant(tx, id))).rejects.toThrow("찾을 수 없");
  });

  it("50명씩 나눠 보이고, 없는 쪽을 물으면 마지막 쪽을 보인다", async () => {
    const posting = await publish();
    for (let i = 0; i < 51; i++) await receive(posting);
    const page = (n: number) => c.as("hrAll", (tx) => listApplicants(tx, posting, { page: n }));
    const [first, second, beyond] = [await page(1), await page(2), await page(99)];
    expect([first.applicants.length, second.applicants.length]).toEqual([50, 1]);
    expect(first).toMatchObject({ total: 51, pages: 2 });
    expect(new Set([...first.applicants, ...second.applicants].map((a) => a.id)).size).toBe(51);
    expect(beyond).toMatchObject({ page: 2, applicants: second.applicants });
    expect((await page(Number.NaN)).page).toBe(1);
  });

  it("보던 목록의 순서대로 앞뒤 지원자를 찾고, 조건을 벗어나도 자리를 지킨다", async () => {
    const posting = await publish();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push(await receive(posting));
    await receive(await publish());
    const order = (await as("hrAll", (tx) => listApplicants(tx, posting))).applicants.map(
      (x) => x.id,
    );
    expect([...order].sort()).toEqual([...ids].sort());
    const near = (id: string, filter = {}, who = "hrAll") =>
      as(who, (tx) => applicantNeighbors(tx, posting, id, filter));
    expect(await near(order[0])).toMatchObject({ previous: null, next: order[1], position: 1 });
    expect(await near(order[3])).toMatchObject({ previous: order[2], next: null, total: 4 });

    await move(posting, order[1], 0, "document");
    expect(await near(order[0], { stage: "new" })).toMatchObject({ next: order[2], total: 3 });
    // 방금 옮긴 사람은 보던 단계에 자리가 남아 이어서 넘길 수 있다.
    expect(await near(order[1], { stage: "new" })).toMatchObject({
      previous: order[0],
      next: order[2],
      position: 2,
      total: 4,
    });
    await as("hrAll", (tx) => viewApplicant(tx, order[0]));
    expect(await near(order[1], { unread: true })).toMatchObject({ previous: null, total: 3 });
    expect((await near(order[0], { stage: "없는 단계" })).stage).toBeNull();

    expect(await near(order[3], { stage: "new", unread: true })).toMatchObject({
      previous: order[2],
      total: 2,
    });
    const team = await receive(posting);
    expect(await near(team, {}, "hrSales")).toMatchObject({ next: order[0], total: 5 });
    const root = await publish(c.rootOrgId);
    const hidden = await receive(root);
    await expect(as("hrSales", (tx) => applicantNeighbors(tx, root, hidden))).rejects.toThrow(
      "찾을 수 없습니다",
    );
    await expect(near(order[0], {}, "exec")).rejects.toThrow("맡은 HR");
    await expect(
      other.as("hrAll", (tx) => applicantNeighbors(tx, posting, order[0])),
    ).rejects.toThrow("찾을 수 없습니다");
    const elsewhere = await receive(await publish());
    await expect(near(elsewhere)).rejects.toThrow("찾을 수 없습니다");
  });

  it("같은 공고의 같은 이메일이나 휴대폰을 중복 지원으로 표시한다", async () => {
    const posting = await publish();
    const elsewhere = await publish();
    const first = await receive(posting, { email: "same@example.com" });
    const second = await receive(posting, { email: "SAME@example.com" });
    const alone = await receive(posting);
    await receive(elsewhere, { email: "same@example.com" });
    const list = await c.as("hrAll", (tx) => listApplicants(tx, posting));
    expect(new Set(list.applicants.filter((a) => a.duplicated).map((a) => a.id))).toEqual(
      new Set([first, second]),
    );
    expect((await c.as("hrAll", (tx) => viewApplicant(tx, first))).duplicates).toMatchObject([
      { id: second },
    ]);
    expect((await c.as("hrAll", (tx) => viewApplicant(tx, alone))).duplicates).toEqual([]);
  });
});

describe("단계", () => {
  it("되돌리거나 결과를 바꿀 때만 이유가 필요하다", () => {
    const flow = stageFlow([
      { id: "document", name: "서류", kind: "document" },
      { id: "interview", name: "면접", kind: "interview", round: 1 },
    ]);
    expect(needsReason(flow, "new", "interview")).toBe(false);
    expect(needsReason(flow, "interview", "rejected")).toBe(false);
    expect(needsReason(flow, "interview", "document")).toBe(true);
    expect(needsReason(flow, "passed", "rejected")).toBe(true);
    expect(needsReason(flow, "rejected", "new")).toBe(true);
  });

  it("순서와 이유를 지키고 이력과 결과 날짜를 남긴다", async () => {
    const posting = await publish();
    const id = await receive(posting);
    await expect(move(posting, id, 0, "passed")).rejects.toThrow('마지막 단계("최종")');
    await expect(move(posting, id, 0, "new")).rejects.toThrow("이미");
    await expect(move(posting, id, 0, "없음")).rejects.toThrow("선택해");
    await expect(move(posting, id, 1, "document")).rejects.toThrow("그사이");
    await move(posting, id, 0, "interview", undefined, "hrSales");
    await expect(move(posting, id, 1, "document")).rejects.toThrow("이유");
    await move(posting, id, 1, "document", "합성이유");
    await move(posting, id, 2, "final");
    await move(posting, id, 3, "passed");
    const passed = await c.as("hrAll", (tx) => viewApplicant(tx, id));
    expect(passed.decidedAt).not.toBeNull();
    expect(passed.history.map((h) => [h.from, h.to, h.reason])).toEqual([
      ["final", "passed", null],
      ["document", "final", null],
      ["interview", "document", "합성이유"],
      ["new", "interview", null],
    ]);
    await expect(move(posting, id, 4, "rejected")).rejects.toThrow("이유");
    await move(posting, id, 4, "final", "다시 검토");

    expect((await c.as("hrAll", (tx) => viewApplicant(tx, id))).decidedAt).toBeNull();
    // 이유는 DB와 감사 로그에 그대로 남지 않는다.
    const stored = await raw(
      sql`select reason::text from ats_application_events where application_id = ${id}`,
    );
    const logs = await raw(sql`select detail::text from audit_logs where target_id = ${id}`);
    expect(JSON.stringify([stored, logs])).not.toMatch(/합성이유|다시 검토/);
  });

  it("불합격은 이유를 적어도 바로 합격으로 바꿀 수 없고 최종을 거친다", async () => {
    const posting = await publish();
    const id = await receive(posting);
    await move(posting, id, 0, "rejected");
    await expect(move(posting, id, 1, "passed", "착오")).rejects.toThrow('먼저 "최종"');
    const direct = c.as("hrAll", (tx) =>
      tx.execute(
        sql`insert into ats_application_events (application_id, version, from_stage, to_stage, reason) values (${id}, 2, 'final', 'passed', '{}')`,
      ),
    );
    expect(await code(direct)).toBe("23514");
    await move(posting, id, 1, "final", "착오");
    await move(posting, id, 2, "passed");
  });

  it("여러 명을 옮길 때 한 명이라도 바뀌었으면 모두 멈춘다", async () => {
    const posting = await publish();
    const elsewhere = await publish();
    const ids = [await receive(posting), await receive(posting), await receive(posting)];
    const all = (versions: number[], to = "document") =>
      c.as("hrAll", (tx) =>
        moveApplicants(
          tx,
          posting,
          ids.map((id, i) => ({ id, version: versions[i] })),
          to,
        ),
      );
    expect(await all([0, 0, 0])).toEqual({ count: 3, lost: 0, assigned: 0, interview: false });
    await move(posting, ids[1], 1, "interview");
    await expect(all([1, 1, 1], "rejected")).rejects.toThrow("그사이");
    const list = await c.as("hrAll", (tx) => listApplicants(tx, posting, { stage: "document" }));
    expect(list.applicants).toHaveLength(2);
    expect(list.byStage).toEqual({ document: 2, interview: 1 });
    await expect(move(elsewhere, ids[0], 1, "final")).rejects.toThrow("찾을 수 없");
    await expect(c.as("hrAll", (tx) => moveApplicants(tx, posting, [], "final"))).rejects.toThrow(
      "선택해",
    );
    const many = Array.from({ length: 51 }, () => ({ id: crypto.randomUUID(), version: 0 }));
    await expect(c.as("hrAll", (tx) => moveApplicants(tx, posting, many, "final"))).rejects.toThrow(
      "50명",
    );
  });

  it("DB에서도 권한과 순서를 지킨다", async () => {
    const posting = await publish();
    const id = await receive(posting);
    const event = (who: string, version: number, to: string) =>
      code(
        as(who, (tx) =>
          tx.execute(
            sql`insert into ats_application_events (application_id, version, from_stage, to_stage) values (${id}, ${version}, 'final', ${to})`,
          ),
        ),
      );
    expect(await event("hrAll", 1, "passed")).toBe("23514");
    expect(await event("hrAll", 2, "document")).toBe("40001");
    for (const who of ["exec", "admin", "lead1"]) {
      expect(await event(who, 1, "document")).toBe("42501");
    }
    const hr = (query: ReturnType<typeof sql>) => code(c.as("hrAll", (tx) => tx.execute(query)));
    // 단계 칸은 직접 고칠 수 없고, 지원서 내용도 HR이 바꿀 수 없다.
    expect(await hr(sql`update ats_applications set stage = 'passed' where id = ${id}`)).toBe(
      "42501",
    );
    expect(
      await hr(sql`update ats_applications set email_key = repeat('a', 64) where id = ${id}`),
    ).toBe("42501");
    expect(await hr(sql`delete from ats_application_events`)).toBe("42501");
    expect(await hr(sql`delete from ats_applications`)).toBe("42501");
    // 이전 단계는 화면이 보낸 값이 아니라 저장된 값으로 남는다.
    expect(await event("hrAll", 1, "document")).toBe("성공");
    expect(
      await raw(sql`select from_stage from ats_application_events where application_id = ${id}`),
    ).toEqual([{ from_stage: "new" }]);
    await expect(
      c.as("exec", (tx) => tx.execute(sql`select app_ats_mark_viewed(${id})`)),
    ).resolves.toBeDefined();
    expect(await raw(sql`select first_viewed_at from ats_applications where id = ${id}`)).toEqual([
      { first_viewed_at: null },
    ]);
  });
});

describe("전형 단계 고치기(2-3h-2)", () => {
  type Row = { id: string; name: string; kind: string };
  const editor = (posting: string, who = "hrAll") => as(who, (tx) => stageEditor(tx, posting));
  const save = async (posting: string, change: (rows: Row[]) => Row[], who = "hrAll") => {
    const { version, stages } = await editor(posting);
    return as(who, (tx) => setStages(tx, posting, version, change(stages)));
  };
  const added = (name: string, kind = "interview"): Row => ({ id: "", name, kind });

  it("더하고, 이름과 순서를 바꾸고, 지운다", async () => {
    const posting = await publish();
    expect((await editor(posting)).stages.map((s) => s.name)).toEqual(["서류", "면접", "최종"]);
    expect(
      await save(posting, ([doc, one, last]) => [
        { ...one, name: "1차 면접" },
        doc,
        added("2차 면접"),
        added("과제", "task"),
        last,
      ]),
    ).toEqual({ published: true });
    const { stages, version } = await editor(posting);
    expect(version).toBe(2);
    expect(stages.map((s) => [s.name, s.kind])).toEqual([
      ["1차 면접", "interview"],
      ["서류", "document"],
      ["2차 면접", "interview"],
      ["과제", "task"],
      ["최종", "other"],
    ]);
    // 마지막 단계를 지우면 그 앞 단계에서 합격을 정한다.
    await save(posting, (rows) => rows.slice(0, 4));
    const id = await receive(posting);
    await expect(move(posting, id, 0, "passed")).rejects.toThrow('마지막 단계("과제")');
    await move(posting, id, 0, stages[3].id);
    await move(posting, id, 1, "passed");
    await expect(as("hrAll", (tx) => setStages(tx, posting, 1, stages))).rejects.toThrow("그사이");
  });

  it("잘못된 값과 권한 없는 사람을 막는다", async () => {
    const posting = await publish();
    for (const [change, message] of [
      [() => [], "하나 이상"],
      [(r: Row[]) => [...r, added(" ")], "이름이 없는"],
      [(r: Row[]) => [...r, added("합격")], "늘 있는"],
      [(r: Row[]) => [...r, added("서류")], "서로 달라야"],
      [(r: Row[]) => [...r, added("가", "없음")], "종류를 선택"],
      [(r: Row[]) => [...r, added("가".repeat(31))], "30자"],
      [(r: Row[]) => [...r, ...[1, 2, 3, 4, 5].map((n) => added(`${n}차`))], "5개까지"],
      [(r: Row[]) => [...r, ...[1, 2, 3, 4, 5, 6].map((n) => added(`${n}`, "task"))], "8개까지"],
      [(r: Row[]) => [...r, { id: "s-none", name: "가", kind: "task" }], "그사이"],
      [(r: Row[]) => [...r, { ...r[0], name: "가" }], "그사이"],
      [(r: Row[]) => r, "바뀐 내용이 없"],
    ] as const) {
      await expect(save(posting, change)).rejects.toThrow(message);
    }
    await expect(save(posting, (r) => r.slice(1), "exec")).rejects.toThrow("맡은 HR");
    await expect(save(posting, (r) => r.slice(1), "a1")).rejects.toThrow("HR 담당자와 경영진만");
    const far = await publish(c.orgs.marketing);
    await expect(editor(far, "hrSales")).rejects.toThrow("찾을 수 없");
    await expect(other.as("hrAll", (tx) => stageEditor(tx, posting))).rejects.toThrow("찾을 수 없");
    const direct = (who: string) =>
      as(who, (tx) => tx.execute(sql`select 1 from ats_posting_stages where posting_id = ${far}`));
    expect((await direct("hrAll")).rows).toHaveLength(1);
    for (const who of ["hrSales", "exec", "admin", "a1"]) {
      expect((await direct(who)).rows).toEqual([]);
    }
  });

  it("지원자가 있는 단계는 지울 수 없고, 거쳐 간 단계는 지워도 이력에 이름이 남는다", async () => {
    const posting = await publish();
    const id = await receive(posting);
    await move(posting, id, 0, "document");
    const without = (rows: Row[]) => rows.filter((s) => s.id !== "document");
    await expect(save(posting, without)).rejects.toThrow("지원자가 1명 있어");
    await expect(
      save(posting, (rows) => rows.map((s, i) => (i === 0 ? { ...s, kind: "task" } : s))),
    ).rejects.toThrow("종류를 바꿀 수 없습니다");
    await move(posting, id, 1, "final");
    await save(posting, without);
    expect((await editor(posting)).stages.map((s) => s.name)).toEqual(["면접", "최종"]);
    const seen = await as("hrAll", (tx) => viewApplicant(tx, id));
    expect(seen.stages.find((s) => s.id === "document")).toMatchObject({
      name: "서류",
      retired: true,
    });
    // 지운 단계로는 옮기거나 되돌릴 수 없다.
    expect(seen.undoTo).toBeNull();
    await expect(move(posting, id, 2, "document", "착오")).rejects.toThrow("선택해");
    // 거쳐 간 단계가 마지막에 있어도 지울 수 있다.
    await move(posting, id, 2, "interview", "다시 면접");
    await save(posting, (rows) => rows.slice(0, -1));
    expect((await editor(posting)).stages.map((s) => s.name)).toEqual(["면접"]);
    // 지운 이름을 다시 써도 새 단계다.
    await save(posting, (rows) => [added("서류", "document"), ...rows]);
    expect((await editor(posting)).stages[0].id).not.toBe("document");
  });

  it("화면을 거치지 않아도 DB가 같은 규칙을 지킨다", async () => {
    const posting = await publish();
    const id = await receive(posting);
    await move(posting, id, 0, "interview");
    const [row] = await raw<{ stages: Record<string, unknown>[] }>(
      sql`select stages from ats_posting_stages where posting_id = ${posting}`,
    );
    const [doc, one, last] = row.stages;
    const put = (stages: unknown[], version = 2, who = "hrAll") =>
      code(
        as(who, (tx) =>
          tx.execute(
            sql`update ats_posting_stages set stages = ${JSON.stringify(stages)}::jsonb, version = ${version} where posting_id = ${posting}`,
          ),
        ),
      );
    for (const stages of [
      [],
      [doc, last],
      [doc, { ...one, retired: true }, last],
      [doc, { id: "interview", name: "면접", kind: "task" }, last],
      [doc, { ...one, round: 2 }, last],
      [doc, one, last, { id: "x", name: "서류", kind: "task" }],
      [doc, one, last, { id: "passed", name: "가", kind: "task" }],
      [doc, one, last, { id: "x", name: "가", kind: "interview" }],
      [doc, one, last, { id: "x", name: "가", kind: "interview", round: 1 }],
      [doc, one, last, { id: "x", name: "가", kind: "task", extra: 1 }],
      [doc, one, last, "가"],
    ]) {
      expect([JSON.stringify(stages), await put(stages)]).toEqual([
        JSON.stringify(stages),
        "23514",
      ]);
    }
    expect(await put([doc, one, last], 5)).toBe("23514");
    expect(await put([last, one, doc])).toBe("성공");
    // 맡지 않은 사람에게는 줄이 보이지 않아 아무것도 바뀌지 않는다.
    await put([doc, one, last], 3, "exec");
    expect(
      await raw(sql`select version from ats_posting_stages where posting_id = ${posting}`),
    ).toEqual([{ version: 2 }]);
    expect(await code(as("hrAll", (tx) => tx.execute(sql`delete from ats_posting_stages`)))).toBe(
      "42501",
    );
  });
});
