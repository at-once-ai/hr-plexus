import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { atsKeys } from "@/config/env";
import { withContext } from "@/modules/auth";
import type { Tx } from "@/modules/core-hr";
import { convertPdf } from "@/modules/econtract";
import type { TransactionalEmail } from "@/modules/email/sender";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { syntheticPdf } from "@/test/pdf-fixture";
import {
  CareerIntake,
  clientKey,
  createPosting,
  listPostings,
  movePosting,
  type PostingInput,
  purgeUnconfirmedApplications,
  retentionSetting,
  setCareer,
  updatePosting,
  viewPosting,
} from ".";
import { checkAnswers } from "./applications";
import { unseal } from "./crypto";
import { type ApplicationInput, DEFAULT_FORM, NO_CRITERIA, NOTICE_VERSION } from "./labels";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;
let seq = 0;
const mails: TransactionalEmail[] = [];
const PROXY = randomBytes(32).toString("base64");

const posting = (over: Partial<PostingInput> = {}): PostingInput => ({
  orgId: c.orgs.team1,
  jobCodeId: null,
  title: "영업 담당자",
  tagline: "",
  sections: ["company", "team", "benefits", "space"],
  teamIntro: "",
  spaceIntro: "",
  criteria: NO_CRITERIA,
  employmentType: "regular",
  headcount: 2,
  workLocation: "서울 본사",
  summary: "신규 고객을 찾습니다.",
  responsibilities: ["고객 상담"],
  requirements: ["영업 경력"],
  preferred: [],
  conditions: "연봉 4,000만원",
  process: "",
  closesOn: null,
  form: {
    ...DEFAULT_FORM,
    questions: [{ label: "지원 동기", long: true, required: true }],
  },
  ...over,
});
const publish = (over: Partial<PostingInput> = {}) =>
  c.as("hrAll", async (tx) => {
    const { id } = await createPosting(tx, posting(over));
    await movePosting(tx, id, 1, "publish", (await retentionSetting(tx)).days);
    return id;
  });
const intake = (today = TODAY) =>
  new CareerIntake(t.db, {
    today,
    sender: async (mail) => {
      mails.push(mail);
      return "mocked";
    },
  });
const ticket = () => randomBytes(32).toString("base64url");
const application = (over: Partial<ApplicationInput> = {}): ApplicationInput => ({
  name: "합성지원자",
  email: `applicant${++seq}@example.com`,
  phone: "010-0000-0000",
  career: "합성회사 3년",
  careerYears: "y3",
  education: "",
  coverLetter: "",
  answers: ["합성동기"],
  ...over,
});
const request = (postingId: string, over: Record<string, unknown> = {}) => ({
  postingId,
  version: 2,
  ticket: ticket(),
  consent: true,
  notice: NOTICE_VERSION,
  application: application(),
  ...over,
});
// 접수 횟수 제한에 걸리지 않게 시험마다 다른 접속 주소를 쓴다.
const ip = () => `192.0.2.${++seq}-${seq}`;
const tokenOf = (path: string | null) => String(path).split("#token=")[1];
const raw = async <T>(query: ReturnType<typeof sql>) => (await t.db.execute(query)).rows as T[];
async function submit(id: string, app = application()) {
  const input = request(id, { application: app });
  await intake().apply("sample-co", ip(), input);
  const done = await intake().finish("sample-co", input.ticket, app.email, 0);
  return { ...input, token: tokenOf(done.testPath) };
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

beforeAll(async () => {
  vi.stubEnv("ATS_ACTIVE_KEY_VERSION", "v1");
  vi.stubEnv("ATS_ENCRYPTION_KEYS", JSON.stringify({ v1: randomBytes(32).toString("base64") }));
  vi.stubEnv("ATS_LOOKUP_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("ATS_PROXY_TOKEN", PROXY);
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  other = await setupAuthCompany(t.db);
  for (const company of [c, other]) {
    await withContext(
      t.db,
      company.tenantId,
      { kind: "system" },
      (tx) =>
        startSubscription(tx, {
          module: "ats",
          startDate: TODAY,
          // 다른 회사는 오늘까지만 구독한다.
          endDate: company === other ? TODAY : undefined,
          basis: "접수 시험",
        }),
      { today: TODAY },
    );
  }
  await c.as("hrAll", (tx) =>
    setCareer(tx, { slug: "sample-co", open: true, version: 0, confirmed: false }),
  );
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.client.close();
});

describe("채용 페이지 설정", () => {
  it("전사 HR만 바꾸고, 형식·중복·열린 주소 변경을 확인한다", async () => {
    const set = (tx: Tx, slug: string, open: boolean, version: number, confirmed = false) =>
      setCareer(tx, { slug, open, version, confirmed });
    for (const user of ["hrSales", "exec"] as const) {
      await expect(c.as(user, (tx) => set(tx, "other-co", true, 1))).rejects.toThrow("전사 범위");
    }
    for (const slug of ["ab", "-abc", "abc-", "Abc", "가나다", "a".repeat(41), "a b"]) {
      await expect(c.as("hrAll", (tx) => set(tx, slug, true, 1))).rejects.toThrow("영문 소문자");
    }
    await expect(c.as("hrAll", (tx) => set(tx, "new-co", true, 1))).rejects.toThrow("확인란");
    await expect(c.as("hrAll", (tx) => set(tx, "sample-co", false, 0))).rejects.toThrow("그사이");
    await expect(other.as("hrAll", (tx) => set(tx, "sample-co", true, 0))).rejects.toThrow(
      "다른 곳에서 쓰는",
    );
  });

  it("닫거나 주소를 바꾸면 확인을 받고, 쓰던 주소는 다른 회사가 쓰지 못한다", async () => {
    const third = await setupAuthCompany(t.db);
    await withContext(
      t.db,
      third.tenantId,
      { kind: "system" },
      (tx) => startSubscription(tx, { module: "ats", startDate: TODAY, basis: "주소 시험" }),
      { today: TODAY },
    );
    const set = (slug: string, open: boolean, version: number, confirmed = false) =>
      third.as("hrAll", (tx) => setCareer(tx, { slug, open, version, confirmed }));
    await set("old-home", true, 0);
    await expect(set("old-home", false, 1)).rejects.toThrow("확인란");
    await set("new-home", true, 1, true);
    await expect(
      c.as("hrAll", (tx) =>
        setCareer(tx, { slug: "old-home", open: true, version: 1, confirmed: true }),
      ),
    ).rejects.toThrow("다른 곳에서 쓰는");
    await set("old-home", true, 2, true);
    expect((await intake().page("old-home")).postings).toEqual([]);
    // 주소를 끝없이 차지하지 못한다. 쓰던 주소는 다시 쓸 수 있다.
    for (let n = 3; n <= 10; n++) await set(`home-${n}`, true, n, true);
    await expect(set("home-11", true, 11, true)).rejects.toThrow("10개까지");
    await set("old-home", true, 11, true);
    // 접수를 막아 둔 환경에서는 열 수 없고 닫힌 것으로 보인다.
    vi.stubEnv("ATS_APPLY_MODE", "disabled");
    await expect(set("home-3", true, 12, true)).rejects.toThrow("이 환경에서는");
    const { career } = await third.as("hrAll", (tx) => retentionSetting(tx));
    expect(career).toEqual({ slug: "old-home", open: false, available: false });
    vi.stubEnv("ATS_APPLY_MODE", "");
  });

  it("닫혀 있거나 구독이 끝났거나 운영 환경이면 아무것도 보이지 않는다", async () => {
    await other.as("hrAll", (tx) =>
      setCareer(tx, { slug: "closed-co", open: false, version: 0, confirmed: false }),
    );
    for (const slug of ["closed-co", "nothing", "x", "sample-co'--"]) {
      await expect(intake().page(slug)).rejects.toThrow("채용 페이지를 찾을 수 없습니다");
    }
    vi.stubEnv("ATS_APPLY_MODE", "disabled");
    await expect(intake().page("sample-co")).rejects.toThrow("채용 페이지를 찾을 수 없습니다");
    vi.stubEnv("ATS_APPLY_MODE", "");
    await other.as("hrAll", (tx) =>
      setCareer(tx, { slug: "closed-co", open: true, version: 1, confirmed: false }),
    );
    expect((await intake().page("closed-co")).postings).toEqual([]);
    await expect(intake("2099-01-01").page("closed-co")).rejects.toThrow("찾을 수 없습니다");
  });

  it("게시 중이고 마감 전인 공고만, 밖에 보일 항목만 보인다", async () => {
    const open = await publish({ title: "보이는 공고" });
    const due = await publish({ title: "마감일 있는 공고", closesOn: TODAY });
    const { id: draft } = await c.as("hrAll", (tx) =>
      createPosting(tx, posting({ title: "초안" })),
    );
    const titles = async (day?: string) =>
      (await intake(day).page("sample-co")).postings.map((p) => p.title);
    expect(await titles()).toEqual(expect.arrayContaining(["보이는 공고", "마감일 있는 공고"]));
    expect(await titles()).not.toContain("초안");
    expect(await titles("2099-01-01")).not.toContain("마감일 있는 공고");
    await expect(intake().posting("sample-co", draft)).rejects.toThrow("접수가 끝났거나");
    await expect(intake("2099-01-01").posting("sample-co", due)).rejects.toThrow("접수가 끝났거나");
    const { posting: seen } = await intake().posting("sample-co", open);
    expect(Object.keys(seen).sort()).toEqual(["content", "id", "retentionDays", "version"]);
    expect(seen.retentionDays).toBe(90);
  });
});

describe("지원서 접수", () => {
  it("제출하면 바로 접수되고, 메일 확인은 따로 남는다", async () => {
    const id = await publish({ title: "접수 흐름" });
    const app = application({ name: "비밀이름", career: "비밀경력" });
    const input = request(id, { application: app });
    await intake().apply("sample-co", ip(), input);
    const received = () => c.as("exec", async (tx) => (await viewPosting(tx, id)).received);
    const state = async () =>
      (
        await raw<{ status: string; confirmed: boolean }>(
          sql`select status, email_confirmed_at is not null as confirmed from ats_applications where posting_id = ${id}`,
        )
      )[0];
    expect(await received()).toBe(0);
    mails.length = 0;
    const finish = () => intake().finish("sample-co", input.ticket, app.email, 0);
    const sent = await finish();
    expect(sent).toMatchObject({ delivered: true, left: 2 });
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe(app.email);
    expect(JSON.stringify(mails[0])).not.toMatch(/비밀이름|비밀경력/);
    expect(await received()).toBe(1);
    expect(await state()).toEqual({ status: "received", confirmed: false });
    const list = await c.as("exec", (tx) => listPostings(tx));
    expect(list.postings.find((p) => p.id === id)?.received).toBe(1);
    // 메일을 다시 받으면 앞 링크는 끊긴다. 응답을 못 받아 다시 불러도 접수는 한 번이다.
    const again = await finish();
    expect(again.left).toBe(1);
    await expect(intake().confirm("sample-co", tokenOf(sent.testPath))).rejects.toThrow(
      "링크가 만료",
    );
    const token = tokenOf(again.testPath);
    const done = { company: expect.any(String), title: "접수 흐름" };
    expect(await intake().confirm("sample-co", token)).toEqual(done);
    expect(await intake().confirm("sample-co", token)).toEqual(done);
    expect(await state()).toEqual({ status: "received", confirmed: true });
    expect(await received()).toBe(1);
    await expect(finish()).rejects.toThrow("이메일을 이미 확인");
    // 접수한 뒤에는 고칠 수 없다.
    const sealed = () =>
      raw(sql`select sealed, mails from ats_applications where posting_id = ${id}`);
    const before = await sealed();
    const changed = { ...input, application: { ...app, name: "바꾼이름" } };
    expect(await intake().apply("sample-co", ip(), changed)).toEqual({ received: true, left: 0 });
    expect(await sealed()).toEqual(before);
    const audits = await raw<{ detail: unknown }>(
      sql`select detail from audit_logs where action = 'ats.application.receive' and detail->>'postingId' = ${id}`,
    );
    expect(audits).toHaveLength(1);
  });

  it("DB에는 암호화한 값만 있고 그 자리에서만 풀린다", async () => {
    const id = await publish({ title: "암호화" });
    const app = application({ name: "비밀이름", coverLetter: "비밀소개", phone: "010-1234-9876" });
    await submit(id, app);
    const [row] = await raw<{ id: string; sealed: Parameters<typeof unseal>[0]; all: string }>(
      sql`select id, sealed, to_jsonb(a)::text as all from ats_applications a where posting_id = ${id}`,
    );
    for (const secret of ["비밀이름", "비밀소개", app.email, "9876", "합성동기"]) {
      expect(row.all).not.toContain(secret);
    }
    const open = (tenant: string, place: string) =>
      unseal(row.sealed, tenant, [place, "application"], atsKeys());
    expect(JSON.parse(open(c.tenantId, row.id).toString())).toMatchObject({
      name: "비밀이름",
      answers: [{ label: "지원 동기", value: "합성동기" }],
    });
    expect(() => open(other.tenantId, row.id)).toThrow();
    expect(() => open(c.tenantId, crypto.randomUUID())).toThrow();
  });

  it("같은 요청이 겹쳐도 지원서는 하나이고, 내기 전에는 고쳐 낼 수 있다", async () => {
    const id = await publish({ title: "중복 요청" });
    const input = request(id);
    const results = await Promise.allSettled([
      intake().apply("sample-co", ip(), input),
      intake().apply("sample-co", ip(), input),
    ]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    const count = async () =>
      (
        await raw<{ n: number }>(
          sql`select count(*)::int as n from ats_applications where posting_id = ${id}`,
        )
      )[0].n;
    expect(await count()).toBe(1);
    const email = input.application.email;
    const fixed = { ...input, application: { ...input.application, name: "고친이름" } };
    await intake().apply("sample-co", ip(), fixed);
    // 내기를 함께 눌러도 접수는 한 번이다.
    const finish = () => intake().finish("sample-co", input.ticket, email, 0);
    const both = await Promise.all([finish(), finish()]);
    expect(both.map((x) => x.left).sort()).toEqual([1, 2]);
    await finish();
    await expect(finish()).rejects.toThrow("3번까지");
    const [saved] = await raw<{ id: string; sealed: Parameters<typeof unseal>[0] }>(
      sql`select id, sealed from ats_applications where posting_id = ${id}`,
    );
    const opened = unseal(saved.sealed, c.tenantId, [saved.id, "application"], atsKeys());
    expect(JSON.parse(opened.toString()).name).toBe("고친이름");
    expect(await count()).toBe(1);
  });

  it("빠지거나 잘못된 값, 동의 없음, 다른 이메일을 거부한다", async () => {
    const id = await publish({
      title: "입력 확인",
      form: { ...posting().form, career: "required", education: "off" },
    });
    const send = (over: Partial<ApplicationInput>, more = {}) =>
      intake().apply("sample-co", ip(), request(id, { application: application(over), ...more }));
    await expect(send({ name: " " })).rejects.toThrow("이름을 입력");
    for (const email of ["a", "a@b", "a@b.com,c@d.com", "a b@c.com", "<a@b.com>"]) {
      await expect(send({ email })).rejects.toThrow("이메일을 다시");
    }
    for (const phone of ["010", "010-1234-567a", "전화"]) {
      await expect(send({ phone })).rejects.toThrow("휴대폰 번호를 다시");
    }
    await expect(send({ careerYears: "" })).rejects.toThrow("총 경력을(를) 골라");
    await expect(send({ careerYears: undefined })).rejects.toThrow("양식이 바뀌었습니다");
    for (const careerYears of ["y21", "3", "toString", 3 as unknown as string]) {
      await expect(send({ careerYears })).rejects.toThrow("다시 골라");
    }
    await expect(send({ career: "" })).rejects.toThrow("꼭 적어야");
    await expect(send({ career: "가".repeat(4001) })).rejects.toThrow("4,000자");
    await expect(send({ answers: [" "] })).rejects.toThrow("질문에 답해");
    await expect(send({ answers: [] })).rejects.toThrow("공고가 바뀌었습니다");
    await expect(send({ name: 1 as unknown as string })).rejects.toThrow("다시 입력");
    await expect(send({}, { consent: false })).rejects.toThrow("동의해 주세요");
    await expect(send({}, { version: 1 })).rejects.toThrow("공고가 바뀌었습니다");
    await expect(send({}, { ticket: "짧음" })).rejects.toThrow("다시 눌러");
    await expect(send({}, { notice: "2020-01-01" })).rejects.toThrow("안내가 바뀌었습니다");
    // 받지 않는 항목은 보내도 저장하지 않는다.
    const input = request(id, {
      application: application({
        education: "보내면안됨",
        degree: "master",
        graduation: "graduated",
      }),
    });
    await intake().apply("sample-co", ip(), input);
    const [row] = await raw<{ id: string; sealed: Parameters<typeof unseal>[0] }>(
      sql`select id, sealed from ats_applications where posting_id = ${id}`,
    );
    const opened = unseal(row.sealed, c.tenantId, [row.id, "application"], atsKeys()).toString();
    const kept = JSON.parse(opened);
    expect([kept.education, kept.degree, kept.graduation, kept.careerYears]).toEqual([
      "",
      "",
      "",
      "y3",
    ]);
    await expect(
      intake().finish("sample-co", input.ticket, "someone@example.com", 0),
    ).rejects.toThrow("작성 시간이 지났");
  });

  it("연차와 학위를 고르고, 조건에 못 미쳐도 접수한다", () => {
    const form = { ...DEFAULT_FORM, career: "required", education: "required" } as const;
    const check = (over: Partial<ApplicationInput>) =>
      checkAnswers(form, { ...application(over), answers: [] });
    const ok = { degree: "bachelor", graduation: "expected", education: "합성대 경영학" };
    expect(check({ ...ok, careerYears: "y1" })).toMatchObject({ ...ok, careerYears: "y1" });
    // 신입과 고등학교 졸업 전은 자세한 내용을 비워도 된다.
    expect(
      check({ careerYears: "new", career: "", degree: "none", graduation: "left", education: "" }),
    ).toMatchObject({ careerYears: "new", degree: "none", graduation: "" });
    expect(() => check({ ...ok, education: "" })).toThrow("꼭 적어야");
    expect(() => check({ ...ok, degree: "" })).toThrow("최종 학력을(를) 골라");
    expect(() => check({ ...ok, degree: "phd" })).toThrow("다시 골라");
    expect(() => check({ ...ok, graduation: "" })).toThrow("졸업 상태을(를) 골라");
    const optional = { ...DEFAULT_FORM, education: "optional" } as const;
    const loose = (over: Partial<ApplicationInput>) =>
      checkAnswers(optional, { ...application({ careerYears: "", ...over }), answers: [] });
    expect(loose({})).toMatchObject({ careerYears: "", degree: "", graduation: "" });
    expect(() => loose({ degree: "doctor" })).toThrow("졸업 상태를 골라");
  });

  it("마감 뒤에도 메일을 확인하고, 접수자가 있으면 종료할 수 없다", async () => {
    const id = await publish({ title: "마감과 종료" });
    const { token } = await submit(id);
    await c.as("hrAll", (tx) => movePosting(tx, id, 2, "close"));
    await expect(intake().apply("sample-co", ip(), request(id))).rejects.toThrow("접수가 끝났거나");
    await intake().confirm("sample-co", token);
    await expect(c.as("hrAll", (tx) => movePosting(tx, id, 3, "end"))).rejects.toThrow(
      "종료할 수 없습니다",
    );
    // 화면 검사를 건너뛰어도 DB가 막는다.
    expect(
      await code(
        c.as("hrAll", (tx) =>
          tx.execute(sql`update ats_postings set status = 'ended', version = 4 where id = ${id}`),
        ),
      ),
    ).toBe("23514");
    // 작성 중에 마감돼도 낼 수 있다.
    const slow = await publish({ title: "올리는 사이 마감" });
    const late = request(slow);
    await intake().apply("sample-co", ip(), late);
    await c.as("hrAll", (tx) => movePosting(tx, slow, 2, "close"));
    await intake().finish("sample-co", late.ticket, late.application.email, 0);
    // 응답을 받지 못해 다시 내면 마감된 뒤라도 접수됐다고 알린다.
    expect(await intake().apply("sample-co", ip(), late)).toEqual({ received: true, left: 2 });
    await expect(intake().finish("sample-co", late.ticket, "other@example.com", 0)).rejects.toThrow(
      "이메일과 다릅니다",
    );
    // 작성 중인 지원서만 있으면 종료할 수 있고, 그 뒤에는 낼 수 없다.
    const empty = await publish({ title: "접수 없는 종료" });
    const draft = request(empty);
    await intake().apply("sample-co", ip(), draft);
    await c.as("hrAll", (tx) => movePosting(tx, empty, 2, "close"));
    await c.as("hrAll", (tx) => movePosting(tx, empty, 3, "end"));
    await expect(
      intake().finish("sample-co", draft.ticket, draft.application.email, 0),
    ).rejects.toThrow("접수가 끝났거나");
  });

  it("작성하는 동안 공고가 바뀌면 다시 확인하게 한다", async () => {
    const id = await publish({ title: "바뀌는 공고" });
    const input = request(id);
    await c.as("hrAll", (tx) =>
      updatePosting(tx, id, 2, {
        ...posting({ title: "바뀌는 공고", headcount: 3 }),
        reason: "증원",
        fairChange: true,
      }),
    );
    await expect(intake().apply("sample-co", ip(), input)).rejects.toThrow("공고가 바뀌었습니다");
    await intake().apply("sample-co", ip(), { ...input, version: 3 });
  });

  it("작성 중인 지원서만 하루 뒤 지우고, 접수한 지원서는 메일을 확인하지 않아도 남긴다", async () => {
    const id = await publish({ title: "만료" });
    const draft = request(id);
    await intake().apply("sample-co", ip(), draft);
    const sent = await submit(id);
    expect(
      await raw(
        sql`select status, round(extract(epoch from expires_at - now()) / 86400)::int as days from ats_applications where posting_id = ${id} order by status desc`,
      ),
    ).toEqual([
      { status: "unconfirmed", days: 1 },
      { status: "received", days: 7 },
    ]);
    await t.db.execute(sql`alter table ats_applications disable trigger ats_applications_check`);
    await t.db.execute(
      sql`update ats_applications set expires_at = now() - interval '1 minute' where posting_id = ${id}`,
    );
    await t.db.execute(sql`alter table ats_applications enable trigger ats_applications_check`);
    await expect(
      intake().finish("sample-co", draft.ticket, draft.application.email, 0),
    ).rejects.toThrow("작성 시간이 지났");
    expect(await purgeUnconfirmedApplications(t.db)).toBe(1);
    expect(await raw(sql`select status from ats_applications where posting_id = ${id}`)).toEqual([
      { status: "received" },
    ]);
    // 링크는 만료되지만 메일을 다시 받으면 확인할 수 있다.
    await expect(intake().confirm("sample-co", sent.token)).rejects.toThrow("링크가 만료");
    const { testPath } = await intake().finish("sample-co", sent.ticket, sent.application.email, 0);
    await intake().confirm("sample-co", tokenOf(testPath));
  });

  it("접속 주소와 이메일마다 횟수를 제한하고 원문은 남기지 않는다", async () => {
    const id = await publish({ title: "횟수 제한" });
    const many = (client: string, email: () => string, times: number) =>
      (async () => {
        for (let i = 0; i < times; i++) {
          await intake().apply(
            "sample-co",
            client,
            request(id, { application: application({ email: email() }) }),
          );
        }
      })();
    await many("198.51.100.7", () => `limit${++seq}@example.com`, 10);
    await expect(many("198.51.100.7", () => `limit${++seq}@example.com`, 1)).rejects.toThrow(
      "요청이 많습니다",
    );
    const same = () => "Same@Example.com";
    for (let i = 0; i < 5; i++) await many(ip(), same, 1);
    await expect(many(ip(), same, 1)).rejects.toThrow("요청이 많습니다");
    const keys = JSON.stringify(await raw(sql`select key from ats_rate_limits`));
    expect(keys).not.toMatch(/198\.51|example/i);
  });

  it("막힌 요청은 회사 한도를 채우지 않고, 회사 하루 한도를 넘으면 막는다", async () => {
    const id = await publish({ title: "회사 한도" });
    const day = sql`select count from ats_rate_limits where key like ${`tenant-day:${c.tenantId}:%`}`;
    const [{ count: before }] = await raw<{ count: number }>(day);
    await expect(intake().apply("sample-co", "198.51.100.7", request(id))).rejects.toThrow(
      "요청이 많습니다",
    );
    expect((await raw<{ count: number }>(day))[0].count).toBe(before);
    const set = (n: number) =>
      t.db.execute(
        sql`update ats_rate_limits set count = ${n} where key like ${`tenant-day:${c.tenantId}:%`}`,
      );
    await set(500);
    await expect(intake().apply("sample-co", ip(), request(id))).rejects.toThrow("요청이 많습니다");
    await set(before);
  });

  it("메일을 보내지 못해도 접수하고 알리며, 메일은 세 번까지 보낸다", async () => {
    const id = await publish({ title: "메일 실패" });
    const input = request(id);
    await intake().apply("sample-co", ip(), input);
    const broken = new CareerIntake(t.db, {
      today: TODAY,
      sender: async () => {
        throw new Error("실패");
      },
    });
    for (const left of [2, 1, 0]) {
      expect(
        await broken.finish("sample-co", input.ticket, input.application.email, 0),
      ).toMatchObject({ delivered: false, left });
    }
    await expect(
      broken.finish("sample-co", input.ticket, input.application.email, 0),
    ).rejects.toThrow("3번까지");
    expect((await c.as("hrAll", (tx) => viewPosting(tx, id))).received).toBe(1);
    // 고쳐서 다시 내면 새 지원서가 된다.
    await intake().apply("sample-co", ip(), { ...input, ticket: ticket() });
  });

  it("신뢰 프록시의 증명이 있을 때만 접속 주소를 믿는다", () => {
    const key = (token: string, address: string) =>
      clientKey(new Headers({ "x-ats-proxy-token": token, "x-ats-client-ip": address }));
    expect(key(PROXY, "203.0.113.9")).toBe("203.0.113.9");
    // IPv6는 /64로 묶고, IPv4를 감싼 주소는 IPv4로 센다.
    expect(key(PROXY, "2001:DB8:0::1")).toBe("2001:db8:0:0::/64");
    expect(key(PROXY, "2001:db8::ffff:1:2:3")).toBe("2001:db8:0:0::/64");
    expect(key(PROXY, "2001:db8:0:1::1")).toBe("2001:db8:0:1::/64");
    expect(key(PROXY, "::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(key(PROXY, "::1")).toBe("0:0:0:0::/64");
    expect(key(PROXY, "주소아님".replace(/./gu, "x"))).toBe("unknown");
    expect(key(randomBytes(32).toString("base64"), "203.0.113.9")).toBe("unknown");
    expect(clientKey(new Headers({ "x-forwarded-for": "203.0.113.9" }))).toBe("unknown");
  });
});

describe("첨부", () => {
  it("PDF를 그림으로 바꿔 암호화하고, 다시 올리면 바꾸며, 접수 뒤에는 받지 않는다", async () => {
    const id = await publish({
      title: "첨부",
      form: { ...posting().form, attachments: "required" },
    });
    const input = request(id);
    const email = input.application.email;
    await intake().apply("sample-co", ip(), input);
    await expect(intake().finish("sample-co", input.ticket, email, 0)).rejects.toThrow("하나 이상");
    const add = (no: number, bytes: Uint8Array, name = "이력서.pdf", key = input.ticket) =>
      intake().attach("sample-co", "files", key, no, async () => ({ name, bytes }));
    await expect(add(1, Buffer.from("PDF 아님"))).rejects.toThrow("이력서.pdf");
    for (const no of [0, 4, 1.5, Number.NaN]) {
      await expect(add(no, Buffer.from("x"))).rejects.toThrow("3개까지");
    }
    // 올릴 수 없는 요청은 파일을 읽지 않는다.
    const read = vi.fn();
    await expect(intake().attach("sample-co", "files", ticket(), 1, read)).rejects.toThrow(
      "작성 시간이",
    );
    expect(read).not.toHaveBeenCalled();
    const pdf = await syntheticPdf(2);
    expect(await add(1, pdf, "비밀파일.pdf")).toMatchObject({ pages: 2, omitted: [] });
    expect(await add(1, await syntheticPdf(1), "비밀파일.pdf")).toMatchObject({ pages: 1 });
    await expect(intake().finish("sample-co", input.ticket, email, 2)).rejects.toThrow(
      "모두 올라가지",
    );
    const pages = await raw<{ application_id: string; sealed: Parameters<typeof unseal>[0] }>(
      sql`select p.* from ats_application_pages p join ats_applications a on a.id = p.application_id where a.posting_id = ${id}`,
    );
    expect(pages).toHaveLength(1);
    const image = unseal(
      pages[0].sealed,
      c.tenantId,
      [pages[0].application_id, "page", 1, 1],
      atsKeys(),
    );
    expect([image[0], image[1]]).toEqual([0xff, 0xd8]);
    const files = await raw<{ all: string }>(
      sql`select to_jsonb(f)::text as all from ats_application_files f`,
    );
    expect(JSON.stringify(files)).not.toContain("비밀파일");
    const sent = await intake().finish("sample-co", input.ticket, email, 1);
    await intake().confirm("sample-co", tokenOf(sent.testPath));
    await expect(add(2, pdf)).rejects.toThrow("이미 접수한");
  }, 120_000);

  it("자리가 없어 처리하지 못한 파일은 읽지 않거나 횟수에서 뺀다", async () => {
    const id = await publish({ title: "바쁠 때" });
    const pdf = await syntheticPdf(1);
    const inputs = Array.from({ length: 7 }, () => request(id));
    for (const input of inputs) await intake().apply("sample-co", ip(), input);
    const uploads = async () =>
      (
        await raw<{ uploads: number }>(
          sql`select uploads from ats_applications where posting_id = ${id}`,
        )
      ).reduce((sum, row) => sum + row.uploads, 0);
    const attach = (
      n: number,
      no: number,
      read: () => Promise<{ name: string; bytes: Uint8Array }>,
    ) => intake().attach("sample-co", `busy${n}`, inputs[n].ticket, no, read);
    // 여섯 명이 파일을 보내는 중이면 일곱 번째와 같은 지원서의 두 번째 파일은 읽지 않는다.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading = 0;
    const slow = async () => {
      reading++;
      await gate;
      return { name: "a.pdf", bytes: Buffer.from("PDF 아님") };
    };
    const first = [0, 1, 2, 3, 4, 5].map((n) => attach(n, 1, slow));
    const settled = Promise.allSettled(first);
    await vi.waitFor(() => expect(reading).toBe(6));
    const unread = vi.fn();
    await expect(attach(6, 1, unread)).rejects.toMatchObject({ code: "BUSY" });
    await expect(attach(0, 2, unread)).rejects.toMatchObject({ code: "BUSY" });
    expect(unread).not.toHaveBeenCalled();
    expect(await uploads()).toBe(6);
    release();
    expect((await settled).every((r) => r.status === "rejected")).toBe(true);
    // 같은 접속 주소는 둘까지만 받고, 정한 시간 안에 보내지 못하면 자리를 돌려준다.
    const never = () => new Promise<never>(() => {});
    const quick = new CareerIntake(t.db, { today: TODAY, readMs: 300 });
    const stuck = [0, 1].map((n) => quick.attach("sample-co", "same", inputs[n].ticket, 1, never));
    const waited = Promise.allSettled(stuck);
    await expect(
      quick.attach("sample-co", "same", inputs[2].ticket, 1, unread),
    ).rejects.toMatchObject({ code: "BUSY" });
    for (const result of await waited) {
      expect(String((result as PromiseRejectedResult).reason)).toContain("너무 오래 걸립니다");
    }
    expect(await uploads()).toBe(8);
    // 전자계약이 변환 자리를 모두 쓰고 있으면 바꾸지 못하고, 횟수도 그대로다.
    const contracts = Array.from({ length: 6 }, (_, i) =>
      convertPdf(pdf, { tenant: `t${i}`, user: `u${i}` }),
    );
    await expect(attach(6, 1, async () => ({ name: "a.pdf", bytes: pdf }))).rejects.toMatchObject({
      code: "BUSY",
    });
    expect(await uploads()).toBe(8);
    await Promise.all(contracts);
    // 자리가 나면 바로 처리된다. 접수가 함께 몰려도 계약 변환은 자리를 얻는다.
    const together = await Promise.all([
      ...[0, 1, 2].map((n) => attach(n, 1, async () => ({ name: "a.pdf", bytes: pdf }))),
      convertPdf(pdf, { tenant: "contract", user: "contract" }),
    ]);
    expect(together).toHaveLength(4);
  }, 180_000);

  it("접속 주소마다 1시간 40개, 회사마다 작성 중 300개까지 받는다", async () => {
    const id = await publish({ title: "첨부 한도" });
    const input = request(id);
    await intake().apply("sample-co", ip(), input);
    const add = (client: string) =>
      intake().attach("sample-co", client, input.ticket, 1, async () => ({
        name: "a.pdf",
        bytes: Buffer.from("PDF 아님"),
      }));
    await expect(add("many-files")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await t.db.execute(sql`update ats_rate_limits set count = 40 where key like 'file-hour:%'`);
    await expect(add("many-files")).rejects.toMatchObject({ code: "LIMITED" });
    await expect(add("few-files")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    // 300개를 채운 뒤 되돌린다.
    await t.db.execute(sql`alter table ats_applications disable trigger ats_applications_check`);
    await t.db.execute(
      sql`alter table ats_application_files disable trigger ats_application_files_check`,
    );
    await t.db.execute(sql`insert into ats_applications (tenant_id, posting_id, posting_version, sealed, email_key, phone_key, notice_version, ticket_hash)
      select ${c.tenantId}, ${id}, 2, '{}', repeat('a', 64), repeat('b', 64), 'fill', lpad(to_hex(n), 64, '0') from generate_series(1, 300) n`);
    await t.db.execute(sql`insert into ats_application_files (tenant_id, application_id, file_no, sealed, page_count)
      select tenant_id, id, 1, '{}', 1 from ats_applications where notice_version = 'fill'`);
    await expect(add("full")).rejects.toMatchObject({ code: "LIMITED" });
    await t.db.execute(sql`delete from ats_applications where notice_version = 'fill'`);
    await t.db.execute(sql`alter table ats_applications enable trigger ats_applications_check`);
    await t.db.execute(
      sql`alter table ats_application_files enable trigger ats_application_files_check`,
    );
    await expect(add("full")).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("첨부를 받지 않는 공고와 너무 많은 올리기를 거부한다", async () => {
    const none = await publish({ form: { ...posting().form, attachments: "off" } });
    const input = request(none);
    await intake().apply("sample-co", ip(), input);
    const read = async () => ({ name: "a.pdf", bytes: Buffer.from("x") });
    await expect(intake().attach("sample-co", "files", input.ticket, 1, read)).rejects.toThrow(
      "받지 않습니다",
    );
    const id = await publish();
    const many = request(id);
    await intake().apply("sample-co", ip(), many);
    await t.db.execute(sql`alter table ats_applications disable trigger ats_applications_check`);
    await t.db.execute(sql`update ats_applications set uploads = 12 where posting_id = ${id}`);
    await t.db.execute(sql`alter table ats_applications enable trigger ats_applications_check`);
    await expect(intake().attach("sample-co", "files", many.ticket, 1, read)).rejects.toThrow(
      "여러 번 올려",
    );
  });
});

describe("DB 권한", () => {
  it("로그인한 사용자는 접수를 마치지 않은 지원서를 읽지 못하고, 접수 처리를 대신할 수 없다", async () => {
    const id = await publish({ title: "권한" });
    const input = request(id);
    await intake().apply("sample-co", ip(), input);
    const bytes = await syntheticPdf(1);
    await intake().attach("sample-co", "rights", input.ticket, 1, async () => ({
      name: "a.pdf",
      bytes,
    }));
    // 누구의 눈도 거치지 않고 얻은 번호로 묻는다.
    const [{ id: hidden }] = await raw<{ id: string }>(
      sql`select id from ats_applications where posting_id = ${id}`,
    );
    const mine = {
      ats_applications: sql`id = ${hidden}`,
      ats_application_files: sql`application_id = ${hidden}`,
      ats_application_pages: sql`application_id = ${hidden}`,
    };
    for (const [table, where] of Object.entries(mine)) {
      expect(await raw(sql`select 1 from ${sql.identifier(table)} where ${where}`)).toHaveLength(1);
    }
    for (const user of ["hrAll", "exec", "admin", "a1"] as const) {
      // HR은 접수한 지원서만 읽는다(2-3c, applicants.test.ts에서 따로 확인).
      for (const [table, where] of Object.entries(mine)) {
        const rows = await c.as(user, (tx) =>
          tx.execute(sql`select 1 from ${sql.identifier(table)} where ${where}`),
        );
        expect(rows.rows).toHaveLength(0);
      }
      const changed = await c.as(user, (tx) =>
        tx.execute(
          sql`update ats_applications set mails = 0 where posting_id = ${id} returning id`,
        ),
      );
      expect(changed.rows).toHaveLength(0);
      expect(await code(c.as(user, (tx) => tx.execute(sql`delete from ats_applications`)))).toBe(
        "42501",
      );
      expect(await code(c.as(user, (tx) => tx.execute(sql`select * from ats_rate_limits`)))).toBe(
        "42501",
      );
      for (const call of [
        sql`select app_career_tenant('sample-co')`,
        sql`select app_ats_purge_unconfirmed()`,
        sql`select app_career_file_rate(${"a".repeat(64)})`,
        sql`select * from ats_career_slugs`,
      ]) {
        expect(await code(c.as(user, (tx) => tx.execute(call)))).toBe("42501");
      }
    }
    // 인원수도 공고를 볼 수 있는 사람만 본다.
    const counts = (user: "a1" | "admin") =>
      c.as(user, (tx) => tx.execute(sql`select * from app_ats_applicant_counts()`));
    expect((await counts("a1")).rows).toHaveLength(0);
    expect((await counts("admin")).rows).toHaveLength(0);
  });

  it("다른 회사의 접수 처리로는 보이지 않고, 접수한 내용은 바꿀 수 없다", async () => {
    const id = await publish({ title: "격리" });
    await submit(id);
    const system = <T>(tenant: string, fn: (tx: Tx) => Promise<T>) =>
      withContext(t.db, tenant, { kind: "system" }, fn, { today: TODAY });
    const seen = (tenant: string) =>
      system(tenant, (tx) =>
        tx.execute(sql`select 1 from ats_applications where posting_id = ${id}`),
      );
    expect((await seen(c.tenantId)).rows).toHaveLength(1);
    expect((await seen(other.tenantId)).rows).toHaveLength(0);
    for (const change of [
      sql`update ats_applications set mails = 0 where posting_id = ${id}`,
      sql`update ats_applications set status = 'unconfirmed' where posting_id = ${id}`,
      sql`update ats_applications set email_key = repeat('a', 64), email_confirmed_at = now() where posting_id = ${id}`,
      sql`update ats_applications set expires_at = now() + interval '1 year' where posting_id = ${id}`,
      sql`insert into ats_application_files (application_id, file_no, sealed, page_count)
        select id, 1, '{}'::jsonb, 1 from ats_applications where posting_id = ${id}`,
    ]) {
      expect(await code(system(c.tenantId, (tx) => tx.execute(change)))).toBe("23514");
    }
    // 메일을 다시 보내는 변경에 다른 내용을 섞을 수 없다.
    for (const extra of [
      sql`sealed = '{}'::jsonb`,
      sql`email_key = repeat('a', 64)`,
      sql`email_confirmed_at = now()`,
    ]) {
      const mixed = sql`update ats_applications set mails = mails + 1, link_hash = repeat('c', 64), ${extra} where posting_id = ${id}`;
      expect(await code(system(c.tenantId, (tx) => tx.execute(mixed)))).toBe("23514");
    }
    // 접수한 때는 접수 처리도 고칠 권한이 없다.
    const time = sql`update ats_applications set received_at = now() - interval '1 year' where posting_id = ${id}`;
    expect(await code(system(c.tenantId, (tx) => tx.execute(time)))).toBe("42501");
    // 이메일 확인은 접수 처리만 남기고, 한 번 남기면 되돌리지 못한다.
    const confirmed = (value: ReturnType<typeof sql>) =>
      sql`update ats_applications set email_confirmed_at = ${value} where posting_id = ${id}`;
    expect(await code(c.as("hrAll", (tx) => tx.execute(confirmed(sql`now()`))))).toBe("42501");
    expect(await code(system(c.tenantId, (tx) => tx.execute(confirmed(sql`now()`))))).toBe("성공");
    expect(await code(system(c.tenantId, (tx) => tx.execute(confirmed(sql`null`))))).toBe("23514");
  });
});
