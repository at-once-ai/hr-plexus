import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withContext } from "@/modules/auth";
import type { Tx } from "@/modules/core-hr";
import type { TransactionalEmail } from "@/modules/email/sender";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  assignInterviewers,
  CareerIntake,
  createPosting,
  moveApplicants,
  movePosting,
  noticeDesk,
  noticeTemplates,
  recordDirectNotice,
  saveNoticeTemplate,
  sendNotices,
  setCareer,
  setInterviewPlan,
  stageEditor,
} from ".";
import { DEFAULT_FORM, NO_CRITERIA, NOTICE_DEFAULTS, NOTICE_VERSION, SECTION_KEYS } from "./labels";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let seq = 0;
type Who = Parameters<typeof c.as>[0];
const as = <T>(who: string, fn: (tx: Tx) => Promise<T>) => c.as(who as Who, fn);
const raw = async <T>(query: ReturnType<typeof sql>) => (await t.db.execute(query)).rows as T[];
const publish = () =>
  c.as("hrAll", async (tx) => {
    const { id } = await createPosting(tx, {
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
    await movePosting(tx, id, 1, "publish", 90);
    return id;
  });
async function receive(postingId: string, name: string, confirm = true) {
  const n = ++seq;
  const ticket = randomBytes(32).toString("base64url");
  const email = `n${n}@example.com`;
  const intake = new CareerIntake(t.db, { today: TODAY, sender: async () => "mocked" });
  await intake.apply("notice-co", `c${n}`, {
    postingId,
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
  const done = await intake.finish("notice-co", ticket, email, 0);
  if (confirm) await intake.confirm("notice-co", String(done.testPath).split("#token=")[1]);
  const [row] = await raw<{ id: string }>(
    sql`select id from ats_applications where posting_id = ${postingId} order by created_at desc, id limit 1`,
  );
  return { id: row.id, email };
}
const move = (posting: string, id: string, version: number, to: string, reason?: string) =>
  as("hrAll", (tx) => moveApplicants(tx, posting, [{ id, version }], to, reason, false));
const send = (
  posting: string,
  targets: { id: string; version: number; seen?: string }[],
  over: Partial<Parameters<typeof sendNotices>[2]> = {},
  sender: Parameters<typeof sendNotices>[3] = async () => "mocked",
  who = "hrAll",
) =>
  sendNotices(
    (fn) => as(who, fn),
    posting,
    {
      kind: "rejected",
      unconfirmed: false,
      ...NOTICE_DEFAULTS.rejected,
      ...over,
      targets: targets.map((x) => ({ seen: "", ...x })),
    },
    sender,
  );

const seen = async (id: string) =>
  (
    await raw<{ id: string }>(
      sql`select id || '.' || attempts || '.' || status as id from ats_notices where application_id = ${id} order by created_at desc limit 1`,
    )
  )[0].id;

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
    (tx) => startSubscription(tx, { module: "ats", startDate: TODAY, basis: "안내 메일 시험" }),
    { today: TODAY },
  );
  await c.as("hrAll", (tx) =>
    setCareer(tx, { slug: "notice-co", open: true, version: 0, confirmed: false }),
  );
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.client.close();
});

describe("지원자 안내 메일(2-3d-1)", () => {
  it("한 명씩 따로 보내고 이름을 바꿔 넣으며, 같은 결과는 한 번만 보낸다", async () => {
    const posting = await publish();
    const a = await receive(posting, "김하나");
    const b = await receive(posting, "이두리");
    await move(posting, a.id, 0, "rejected");
    await move(posting, b.id, 0, "rejected");
    const mails: TransactionalEmail[] = [];
    const targets = [a, b].map(({ id }) => ({ id, version: 1 }));
    const result = await send(posting, targets, {}, async (mail) => {
      mails.push(mail);
      return "mocked";
    });
    expect(result).toEqual({ sent: 0, mocked: 2, failed: 0, unknown: 0 });
    expect(mails.map((m) => m.to).sort()).toEqual([a.email, b.email].sort());
    const first = mails.find((m) => m.to === a.email);
    expect(first?.text).toContain("김하나 님");
    expect(first?.text).not.toContain("이두리");
    expect(first?.subject).toContain("영업 담당자");
    await expect(send(posting, targets)).rejects.toThrow("아무에게도 보내지 않았습니다");
    const desk = await as("hrAll", (tx) => noticeDesk(tx, posting, "rejected"));
    expect(desk.people.every((p) => p.state === "told" && !p.can)).toBe(true);
    expect(desk.history.map((h) => h.status)).toEqual(["mocked", "mocked"]);
    // 보낸 글은 암호화한 값만 남는다.
    const rows = await raw<{ sealed: unknown }>(sql`select sealed from ats_notices`);
    expect(JSON.stringify(rows)).not.toContain("김하나");
  });

  it("실패한 사람만 다시 보내고, 메일 글의 HTML은 글자로만 나간다", async () => {
    const posting = await publish();
    const a = await receive(posting, "박<b>셋</b>");
    await move(posting, a.id, 0, "rejected");
    const target = [{ id: a.id, version: 1 }];
    const failed = await send(posting, target, {}, async () => {
      throw new Error("공급자 오류");
    });
    expect(failed.failed).toBe(1);
    expect(
      (await as("hrAll", (tx) => noticeDesk(tx, posting, "rejected"))).people[0],
    ).toMatchObject({ state: "retry", can: true });
    // 그사이 바뀐 것을 보지 못한 화면에서는 보내지 않는다.
    await expect(send(posting, target)).rejects.toThrow("아무에게도 보내지 않았습니다");
    const again = [{ ...target[0], seen: await seen(a.id) }];
    let html = "";
    await send(posting, again, {}, async (mail) => {
      html = mail.html;
      return "sent";
    });
    expect(html).not.toContain("<b>");
    const rows = await raw<{ status: string; attempts: number }>(
      sql`select status, attempts from ats_notices where application_id = ${a.id}`,
    );
    expect(rows).toEqual([{ status: "sent", attempts: 2 }]);
  });

  it("알린 결과는 바꿀 수 없고, 실패한 통보만 있으면 바꿀 수 있다", async () => {
    const posting = await publish();
    const a = await receive(posting, "최넷");
    await move(posting, a.id, 0, "rejected");
    await send(posting, [{ id: a.id, version: 1 }], {}, async () => {
      throw new Error();
    });
    await move(posting, a.id, 1, "new", "다시 검토");
    await move(posting, a.id, 2, "rejected");
    await send(posting, [{ id: a.id, version: 3 }]);
    await expect(move(posting, a.id, 3, "new", "다시 검토")).rejects.toThrow("이미 알린 결과");
  });

  it("모두에게 지금 결과를 알려야 공고를 종료한다", async () => {
    const posting = await publish();
    const a = await receive(posting, "정다섯");
    await as("hrAll", (tx) => movePosting(tx, posting, 2, "close"));
    const end = () => as("hrAll", (tx) => movePosting(tx, posting, 3, "end"));
    await expect(end()).rejects.toThrow("결과를 알리지 않은 지원자");
    await move(posting, a.id, 0, "rejected");
    await expect(end()).rejects.toThrow("결과를 알리지 않은 지원자");
    await send(posting, [{ id: a.id, version: 1 }]);
    await end();
  });

  it("이메일 미확인은 한 번 더 확인하고, 단계가 다르거나 잘못된 글은 아무에게도 보내지 않는다", async () => {
    const posting = await publish();
    const a = await receive(posting, "강여섯", false);
    const b = await receive(posting, "윤일곱");
    await move(posting, a.id, 0, "rejected");
    const sender = vi.fn(async () => "mocked" as const);
    const one = [{ id: a.id, version: 1 }];
    await expect(send(posting, one, {}, sender)).rejects.toThrow("이메일을 확인하지 않은");
    await expect(
      send(posting, [...one, { id: b.id, version: 0 }], { unconfirmed: true }, sender),
    ).rejects.toThrow("아무에게도 보내지 않았습니다");
    await expect(
      send(posting, one, { unconfirmed: true, body: "{성명} 님" }, sender),
    ).rejects.toThrow("{성명}은(는) 쓸 수 없습니다");
    await expect(send(posting, one, { unconfirmed: true, body: " " }, sender)).rejects.toThrow(
      "내용을 입력",
    );
    const many = Array.from({ length: 51 }, () => ({ id: crypto.randomUUID(), version: 1 }));
    await expect(send(posting, many, {}, sender)).rejects.toThrow("50명까지");
    expect(sender).not.toHaveBeenCalled();
    // 결과가 나온 사람에게는 지연 안내를 보낼 수 없고, 아직인 사람에게는 여러 번 보낼 수 있다.
    await expect(send(posting, one, { unconfirmed: true, kind: "delay" }, sender)).rejects.toThrow(
      "아무에게도",
    );
    const delay = { id: b.id, version: 0 };
    await send(posting, [delay], { kind: "delay" });
    await expect(send(posting, [delay], { kind: "delay" })).rejects.toThrow("아무에게도");
    await send(posting, [{ ...delay, seen: await seen(b.id) }], { kind: "delay" });
    expect(await raw(sql`select 1 from ats_notices where application_id = ${b.id}`)).toHaveLength(
      2,
    );
  });

  it("보내다 멈춘 안내는 10분 뒤 결과를 모름으로 보이고, 본 뒤에 다시 보낸다", async () => {
    const posting = await publish();
    const a = await receive(posting, "조아홉");
    await move(posting, a.id, 0, "rejected");
    const target = { id: a.id, version: 1 };
    // 메일을 보내는 사이 서버가 멈춘 것과 같게, 자리만 남기고 결과를 적지 못하게 한다.
    let calls = 0;
    await sendNotices(
      (fn) => {
        if (++calls > 1) throw new Error("멈춤");
        return as("hrAll", fn);
      },
      posting,
      {
        kind: "rejected",
        targets: [{ ...target, seen: "" }],
        unconfirmed: false,
        ...NOTICE_DEFAULTS.rejected,
      },
      async () => "mocked",
    );
    const held = await seen(a.id);
    await expect(send(posting, [{ ...target, seen: held }])).rejects.toThrow("아무에게도");
    await expect(move(posting, a.id, 1, "new", "다시 검토")).rejects.toThrow("이미 알린 결과");
    await t.db.execute(sql`alter table ats_notices disable trigger ats_notices_check`);
    await t.db.execute(
      sql`update ats_notices set tried_at = now() - interval '11 minutes' where id = ${held.split(".")[0]}::uuid`,
    );
    await t.db.execute(sql`alter table ats_notices enable trigger ats_notices_check`);
    const desk = await as("hrAll", (tx) => noticeDesk(tx, posting, "rejected"));
    expect(desk.people[0]).toMatchObject({ state: "unknown", can: true, seen: held });
    expect(await send(posting, [{ ...target, seen: held }])).toMatchObject({ mocked: 1 });
  });

  it("보내는 중 권한을 잃으면 남은 사람에게 보내지 않는다", async () => {
    const posting = await publish();
    const people = [await receive(posting, "가열"), await receive(posting, "나열")];
    for (const x of people) await move(posting, x.id, 0, "rejected");
    let calls = 0;
    const sender = vi.fn(async () => "mocked" as const);
    const result = await sendNotices(
      (fn) => {
        // 자리 남기기, 첫 사람 확인, 첫 사람 결과까지만 된다.
        if (++calls > 3) throw new Error("권한 없음");
        return as("hrAll", fn);
      },
      posting,
      {
        kind: "rejected",
        targets: people.map(({ id }) => ({ id, version: 1, seen: "" })),
        unconfirmed: false,
        ...NOTICE_DEFAULTS.rejected,
      },
      sender,
    );
    expect(result).toEqual({ sent: 0, mocked: 1, failed: 0, unknown: 1 });
    expect(sender).toHaveBeenCalledTimes(1);
  });

  it("보내는 중 역할을 잃으면 DB가 자리를 보여 주지 않아 더 보내지 않는다", async () => {
    const posting = await publish();
    const people = [await receive(posting, "다열"), await receive(posting, "라열")];
    for (const x of people) await move(posting, x.id, 0, "rejected");
    let calls = 0;
    const sender = vi.fn(async () => "mocked" as const);
    const result = await sendNotices(
      (fn) => as(++calls > 1 ? "lead1" : "hrAll", fn),
      posting,
      {
        kind: "rejected",
        targets: people.map(({ id }) => ({ id, version: 1, seen: "" })),
        unconfirmed: false,
        ...NOTICE_DEFAULTS.rejected,
      },
      sender,
    );
    expect(result.unknown).toBe(2);
    expect(sender).not.toHaveBeenCalled();
  });

  it("실패한 안내를 두 사람이 이어서 보내도 한 통만 나간다", async () => {
    const posting = await publish();
    const a = await receive(posting, "마열");
    const target = { id: a.id, version: 0 };
    await send(posting, [target], { kind: "delay" }, async () => {
      throw new Error();
    });
    const both = { ...target, seen: await seen(a.id) };
    await send(posting, [both], { kind: "delay" });
    await expect(send(posting, [both], { kind: "delay" })).rejects.toThrow("아무에게도");
    expect(await raw(sql`select 1 from ats_notices where application_id = ${a.id}`)).toHaveLength(
      1,
    );
  });

  it("배정된 면접관과 다른 회사는 보낸 기록을 볼 수 없다", async () => {
    const posting = await publish();
    const a = await receive(posting, "바열");
    const { stages } = await as("hrAll", (tx) => stageEditor(tx, posting));
    const talk = stages.find((x) => x.kind === "interview");
    await move(posting, a.id, 0, String(talk?.id));
    await send(posting, [{ id: a.id, version: 1 }], { kind: "delay" });
    await as("hrAll", (tx) =>
      setInterviewPlan(tx, posting, 0, {
        items: [{ name: "협업", guide: "", questions: [], anchors: ["", "", ""], skip: [] }],
      }),
    );
    await as("hrAll", (tx) =>
      assignInterviewers(tx, posting, {
        round: 1,
        userIds: [c.users.lead1],
        applicationIds: [a.id],
      }),
    );
    const other = await setupAuthCompany(t.db);
    const find = sql`select 1 from ats_notices`;
    const mine = await as("lead1", (tx) =>
      tx.execute(sql`select 1 from ats_applications where id = ${a.id}::uuid`),
    );
    expect(mine.rows).toHaveLength(1);
    expect((await as("lead1", (tx) => tx.execute(find))).rows).toEqual([]);
    expect((await other.as("hrAll", (tx) => tx.execute(find))).rows).toEqual([]);
  });

  it("직접 알렸음을 남기면 결과가 잠기고 공고를 종료할 수 있다", async () => {
    const posting = await publish();
    const a = await receive(posting, "사열");
    const b = await receive(posting, "아열");
    const c1 = await receive(posting, "자열");
    const direct = (x: { id: string }, over = {}, who = "hrAll") =>
      as(who, (tx) =>
        recordDirectNotice(tx, posting, {
          id: x.id,
          version: 1,
          seen: "",
          kind: "rejected",
          memo: "1월 4일 전화로 알림",
          ...over,
        }),
      );
    // 아직 결과가 없으면 남길 수 없다.
    await expect(direct(a, { version: 0 })).rejects.toThrow("기록하지 않았습니다");
    for (const x of [a, b, c1]) await move(posting, x.id, 0, "rejected");
    await expect(direct(a, { memo: " " })).rejects.toThrow("어떻게 알렸는지");
    await expect(direct(a, { memo: "가".repeat(301) })).rejects.toThrow("300");
    await expect(direct(a, { kind: "delay" })).rejects.toThrow("합격이나 불합격");
    await expect(direct(a, { kind: "passed" })).rejects.toThrow("기록하지 않았습니다");
    for (const who of ["exec", "lead1", "lead2"]) {
      await expect(direct(a, {}, who)).rejects.toThrow(/권한|HR 담당자|맡은 HR|찾을 수 없습니다/);
    }
    await direct(a);
    await expect(direct(a)).rejects.toThrow("기록하지 않았습니다");
    await expect(direct(a, { seen: await seen(a.id) })).rejects.toThrow("기록하지 않았습니다");
    await expect(send(posting, [{ id: a.id, version: 1, seen: await seen(a.id) }])).rejects.toThrow(
      "아무에게도",
    );
    await expect(move(posting, a.id, 1, "new", "다시 검토")).rejects.toThrow("이미 알린 결과");
    // 메일이 실패한 사람은 같은 기록을 이어 쓴다.
    await send(posting, [{ id: b.id, version: 1 }], {}, async () => {
      throw new Error();
    });
    await direct(b, { seen: await seen(b.id) });
    const desk = await as("hrAll", (tx) => noticeDesk(tx, posting, "rejected"));
    expect(desk.people.find((x) => x.id === b.id)).toMatchObject({ state: "told", can: false });
    expect(desk.history.filter((x) => x.status === "direct").map((x) => x.body)).toEqual([
      "1월 4일 전화로 알림",
      "1월 4일 전화로 알림",
    ]);
    const [stored] = await raw<{ sealed: unknown }>(
      sql`select sealed from ats_notices where application_id = ${a.id}`,
    );
    expect(JSON.stringify(stored.sealed)).not.toContain("전화");
    // 지연 안내는 DB에서도 직접 알렸음으로 둘 수 없다.
    const waiting = await receive(posting, "차열");
    await expect(
      as("hrAll", (tx) =>
        tx.execute(
          sql`insert into ats_notices (application_id, kind, stage_version, sealed, status) values (${waiting.id}, 'delay', 0, '{}', 'direct')`,
        ),
      ),
    ).rejects.toThrow();
    await move(posting, waiting.id, 0, "rejected");
    await direct(waiting);
    const [{ version }] = await raw<{ version: number }>(
      sql`select version from ats_postings where id = ${posting}`,
    );
    await as("hrAll", (tx) => movePosting(tx, posting, version, "close"));
    const end = () => as("hrAll", (tx) => movePosting(tx, posting, version + 1, "end"));
    await expect(end()).rejects.toThrow("알리지 않은 지원자");
    await direct(c1);
    await end();
  });

  it("보내는 중에는 직접 알렸음을 남길 수 없고, 10분 뒤 결과를 모르면 남길 수 있다", async () => {
    const posting = await publish();
    const a = await receive(posting, "카열");
    await move(posting, a.id, 0, "rejected");
    const direct = async (run = as) =>
      run("hrAll", async (tx) =>
        recordDirectNotice(tx, posting, {
          id: a.id,
          version: 1,
          seen: held,
          kind: "rejected",
          memo: "전화로 알림",
        }),
      );
    let held = "";
    // 메일이 나가는 사이 오래 걸려 다른 HR이 직접 알렸음을 남긴 경우
    const result = await send(posting, [{ id: a.id, version: 1 }], {}, async () => {
      held = await seen(a.id);
      await expect(direct()).rejects.toThrow("기록하지 않았습니다");
      await t.db.execute(sql`alter table ats_notices disable trigger ats_notices_check`);
      await t.db.execute(
        sql`update ats_notices set tried_at = now() - interval '11 minutes' where application_id = ${a.id}`,
      );
      await t.db.execute(sql`alter table ats_notices enable trigger ats_notices_check`);
      const other = await setupAuthCompany(t.db);
      await expect(direct(other.as as unknown as typeof as)).rejects.toThrow();
      await direct();
      return "mocked";
    });
    expect(result).toEqual({ sent: 0, mocked: 0, failed: 0, unknown: 1 });
    expect(await seen(a.id)).toMatch(/\.2\.direct$/);
  });

  it("맡지 않은 사람은 보내거나 보낸 기록을 볼 수 없다", async () => {
    const posting = await publish();
    const a = await receive(posting, "한여덟");
    await move(posting, a.id, 0, "rejected");
    await send(posting, [{ id: a.id, version: 1 }]);
    // lead2는 다른 조직을 맡은 HR, lead1은 직원이다.
    for (const who of ["exec", "admin", "lead1", "lead2"]) {
      await expect(send(posting, [{ id: a.id, version: 1 }], {}, undefined, who)).rejects.toThrow(
        /권한|HR 담당자|맡은 HR|찾을 수 없습니다/,
      );
      const rows = await as(who, (tx) => tx.execute(sql`select 1 from ats_notices`));
      expect(rows.rows).toEqual([]);
    }
  });

  it("회사 공통 글은 전사 HR만 바꾸고, 그사이 바뀌면 막는다", async () => {
    const input = { subject: "결과 안내", body: "{이름} 님께", version: 0 };
    await as("hrAll", (tx) => saveNoticeTemplate(tx, "rejected", input));
    await expect(as("hrAll", (tx) => saveNoticeTemplate(tx, "rejected", input))).rejects.toThrow(
      "그사이",
    );
    const list = await as("hrAll", (tx) => noticeTemplates(tx));
    expect(list.find((x) => x.kind === "rejected")).toMatchObject({ ...input, version: 1 });
    await expect(
      as("hrSales", (tx) => saveNoticeTemplate(tx, "rejected", { ...input, version: 1 })),
    ).rejects.toThrow("전사 범위 HR");
  });
});
