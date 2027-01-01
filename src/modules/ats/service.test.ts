import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withContext } from "@/modules/auth";
import { addOrgClose, addOrgCreate, createCode, type Tx } from "@/modules/core-hr";
import { createHeadcountPlan, saveJobProfile, setJobProfileStatus } from "@/modules/hris";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import {
  atsAccess,
  createPosting as createWithResult,
  deleteDraft,
  listPostings,
  movePosting,
  newPosting,
  type PostingInput,
  retentionSetting,
  setRetention,
  updatePosting,
  viewPosting,
} from ".";
import { DEFAULT_FORM, NO_CRITERIA } from "./labels";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;
let plain: Awaited<ReturnType<typeof setupAuthCompany>>;
let job: string;
let otherJob: string;

const undo = new Error("되돌림");
// 시험끼리 섞이지 않도록 한 트랜잭션에서 확인하고 되돌린다.
async function trial(user: Parameters<typeof c.as>[0], fn: (tx: Tx) => Promise<void>) {
  await expect(
    c.as(user, async (tx) => {
      await fn(tx);
      throw undo;
    }),
  ).rejects.toBe(undo);
}
// 직접 SQL이 기대한 이유로 거부됐는지 본다. 저장점 안에서 실행해 바깥은 이어진다.
async function sqlState(tx: Tx, statement: ReturnType<typeof sql>) {
  try {
    const done = await tx.transaction((sp) => sp.execute(statement));
    return `성공 ${(done as { affectedRows?: number }).affectedRows ?? 0}`;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
}
const context = (tx: Tx, user: keyof typeof c.users) =>
  tx.execute(sql`select set_config('app.user_id', ${c.users[user]}, true)`);

const input = (over: Partial<PostingInput> = {}): PostingInput => ({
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
  responsibilities: ["고객 상담", " ", "제안서 작성"],
  requirements: ["영업 경력 2년 이상"],
  preferred: [],
  conditions: "연봉 4,000만원, 주 40시간",
  process: "서류 → 면접",
  closesOn: "2026-11-30",
  form: { ...DEFAULT_FORM, questions: [{ label: "지원 동기", long: true, required: true }] },
  ...over,
});
const createPosting = async (...args: Parameters<typeof createWithResult>) =>
  (await createWithResult(...args)).id;
const publish = async (tx: Tx, over: Partial<PostingInput> = {}) => {
  const id = await createPosting(tx, input(over));
  await movePosting(tx, id, 1, "publish", (await retentionSetting(tx)).days);
  return id;
};

beforeAll(async () => {
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  other = await setupAuthCompany(t.db);
  plain = await setupAuthCompany(t.db);
  const subscribe = (tenantId: string, modules: ("ats" | "hris")[]) =>
    withContext(
      t.db,
      tenantId,
      { kind: "system" },
      async (tx) => {
        for (const module of modules) {
          await startSubscription(tx, { module, startDate: TODAY, basis: "채용 시험" });
        }
      },
      { today: TODAY },
    );
  await subscribe(c.tenantId, ["ats", "hris"]);
  await subscribe(other.tenantId, ["ats"]);
  await c.run(async (tx) => {
    job = await createCode(tx, { kind: "job", code: "J-SALES", name: "영업" });
    otherJob = await createCode(tx, { kind: "job", code: "J-OTHER", name: "지원" });
  });
});
afterAll(() => t?.client.close());

describe("권한", () => {
  it("역할별로 읽기와 쓰기가 갈린다", async () => {
    const access = async (user: Parameters<typeof c.as>[0]) => {
      const a = await c.as(user, (tx) => atsAccess(tx));
      return [a.canRead, a.canWrite, a.canSetRetention, a.writes(c.orgs.team1)];
    };
    expect(await access("hrAll")).toEqual([true, true, true, true]);
    expect(await access("hrSales")).toEqual([true, true, false, true]);
    expect(await access("exec")).toEqual([true, false, false, false]);
    expect(await access("lead2")).toEqual([true, true, false, false]);
    for (const user of ["lead1", "a1", "admin", "divHead"] as const) {
      expect(await access(user)).toEqual([false, false, false, false]);
    }
  });

  it("권한 없는 사람은 목록·상세·작성이 모두 거부된다", async () => {
    const id = await c.as("hrAll", (tx) => createPosting(tx, input()));
    for (const user of ["lead1", "a1", "admin"] as const) {
      await expect(c.as(user, (tx) => listPostings(tx))).rejects.toThrow("HR 담당자와 경영진만");
      await expect(c.as(user, (tx) => viewPosting(tx, id))).rejects.toThrow("HR 담당자와 경영진만");
      await expect(c.as(user, (tx) => createPosting(tx, input()))).rejects.toThrow();
    }
    await expect(c.as("exec", (tx) => createPosting(tx, input()))).rejects.toThrow(
      "담당 범위 HR만",
    );
    await expect(c.as("exec", (tx) => newPosting(tx))).rejects.toThrow("HR 담당자만");
    await expect(c.as("exec", (tx) => movePosting(tx, id, 1, "publish", 90))).rejects.toThrow();
    const seen = await c.as("exec", (tx) => viewPosting(tx, id));
    expect([seen.canWrite, seen.options]).toEqual([false, null]);
    await c.as("hrAll", (tx) => deleteDraft(tx, id, 1));
  });

  it("지정 범위 HR은 맡은 조직과 하위 조직의 공고만 다룬다", async () => {
    const [mine, theirs] = await c.as("hrAll", async (tx) => [
      await createPosting(tx, input()),
      await createPosting(tx, input({ orgId: c.orgs.marketing, title: "마케터" })),
    ]);
    await trial("hrSales", async (tx) => {
      expect((await listPostings(tx)).postings.map((p) => p.id)).toEqual([mine]);
      await expect(viewPosting(tx, theirs)).rejects.toThrow("찾을 수 없습니다");
      await expect(createPosting(tx, input({ orgId: c.orgs.marketing }))).rejects.toThrow(
        "담당 범위 HR만",
      );
      // 맡은 공고를 밖으로 옮길 수도 없다
      await expect(updatePosting(tx, mine, 1, input({ orgId: c.orgs.marketing }))).rejects.toThrow(
        "담당 범위 HR만",
      );
      expect((await newPosting(tx)).orgs.map((o) => o.name)).toEqual([
        "영업본부",
        "영업1팀",
        "영업2팀",
      ]);
    });
    await c.as("hrAll", async (tx) => {
      await deleteDraft(tx, mine, 1);
      await deleteDraft(tx, theirs, 1);
    });
  });

  it("구독하지 않은 회사와 다른 회사는 쓸 수 없다", async () => {
    await expect(plain.as("hrAll", (tx) => listPostings(tx))).rejects.toThrow();
    const id = await c.as("hrAll", (tx) => createPosting(tx, input()));
    await expect(other.as("hrAll", (tx) => viewPosting(tx, id))).rejects.toThrow(
      "찾을 수 없습니다",
    );
    await expect(other.as("hrAll", (tx) => createPosting(tx, input()))).rejects.toThrow();
    // HRIS가 없어도 공고는 만들 수 있고 결원만 비어 있다
    const list = await other.as("hrAll", (tx) => listPostings(tx));
    expect(list).toMatchObject({ postings: [], vacancies: [], canWrite: true });
    await c.as("hrAll", (tx) => deleteDraft(tx, id, 1));
  });
});

describe("작성과 게시", () => {
  it("작성 → 게시 → 마감 → 종료 순서와 이력", async () => {
    await trial("hrAll", async (tx) => {
      const id = await createPosting(tx, input());
      let p = await viewPosting(tx, id);
      expect(p).toMatchObject({ status: "draft", version: 1, history: [], missing: [] });
      expect(p.content.responsibilities).toEqual(["고객 상담", "제안서 작성"]);
      await expect(movePosting(tx, id, 1, "close")).rejects.toThrow("게시한 공고만");
      await movePosting(tx, id, 1, "publish", 90);
      await expect(movePosting(tx, id, 1, "close")).rejects.toThrow("그사이");
      await updatePosting(tx, id, 2, {
        ...input({ headcount: 3 }),
        reason: "증원",
        fairChange: true,
      });
      await movePosting(tx, id, 3, "close");
      await expect(
        updatePosting(tx, id, 4, { ...input(), reason: "늦음", fairChange: true }),
      ).rejects.toThrow("고칠 수 없습니다");
      await movePosting(tx, id, 4, "end");
      p = await viewPosting(tx, id);
      expect(p.status).toBe("ended");
      expect(p.history.map((h) => [h.version, h.kind, h.reason])).toEqual([
        [5, "end", null],
        [4, "close", null],
        [3, "edit", "증원"],
        [2, "publish", null],
      ]);
      expect(p.history[2].changes).toEqual([{ label: "모집 인원", before: "2명", after: "3명" }]);
    });
  });

  it("게시한 공고는 사유·확인·바뀐 내용이 있어야 고친다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await publish(tx);
      const next = input({ title: "영업 매니저" });
      await expect(updatePosting(tx, id, 2, { ...next, fairChange: true })).rejects.toThrow("이유");
      await expect(updatePosting(tx, id, 2, { ...next, reason: "정정" })).rejects.toThrow("불리한");
      await expect(
        updatePosting(tx, id, 2, { ...input(), reason: "정정", fairChange: true }),
      ).rejects.toThrow("바뀐 내용이 없습니다");
      await expect(
        updatePosting(tx, id, 2, { ...input({ conditions: "" }), reason: "x", fairChange: true }),
      ).rejects.toThrow("근로조건");
      await expect(deleteDraft(tx, id, 2)).rejects.toThrow("지울 수 없습니다");
    });
  });

  it("빠진 내용이 있거나 마감일이 지났거나 조직이 없어졌으면 게시하지 않는다", async () => {
    await trial("hrAll", async (tx) => {
      const empty = await createPosting(
        tx,
        input({ workLocation: "", summary: "", responsibilities: [], conditions: "" }),
      );
      await expect(movePosting(tx, empty, 1, "publish", 90)).rejects.toThrow(
        "근무지, 직무 소개, 주요 업무, 근로조건",
      );
      const late = await createPosting(tx, input({ closesOn: "2026-10-29" }));
      await expect(movePosting(tx, late, 1, "publish", 90)).rejects.toThrow("이미 지났습니다");
      const today = await createPosting(tx, input({ closesOn: TODAY }));
      await movePosting(tx, today, 1, "publish", 90);
      const { result: temp } = await approved(tx, "2026-01-01", (change) =>
        addOrgCreate(tx, change, { name: "없어질 팀" }),
      );
      const gone = await createPosting(tx, input({ orgId: temp }));
      await approved(tx, TODAY, (change) => addOrgClose(tx, change, temp));
      await expect(movePosting(tx, gone, 1, "publish", 90)).rejects.toThrow("오늘 조직도에 있는");
    });
  });

  it("잘못된 입력은 저장하지 않는다", async () => {
    const bad: [Partial<PostingInput>, string][] = [
      [{ title: "  " }, "제목"],
      [{ title: "가".repeat(101) }, "100자"],
      [{ title: "제목\u0007" }, "사용할 수 없는 문자"],
      [{ employmentType: "constructor" as never }, "고용 형태"],
      [{ headcount: 0 }, "모집 인원"],
      [{ headcount: Number.NaN }, "모집 인원"],
      [{ closesOn: "2026-02-31" }, "마감일"],
      [{ responsibilities: Array(31).fill("업무") }, "30줄"],
      [{ orgId: "x" }, "조직"],
      [{ jobCodeId: "x" }, "직무"],
      [{ form: { ...DEFAULT_FORM, career: "always" as never } }, "경력"],
      [{ criteria: { ...NO_CRITERIA, career: "toString" as never } }, "경력 조건"],
      [{ criteria: { ...NO_CRITERIA, career: "experienced" } }, "최소 연차"],
      [{ criteria: { ...NO_CRITERIA, career: "experienced", min: 21 } }, "최소 연차"],
      [{ criteria: { ...NO_CRITERIA, career: "experienced", min: 1.5 } }, "최소 연차"],
      [{ criteria: { ...NO_CRITERIA, career: "experienced", min: 5, max: 3 } }, "최대 연차"],
      [{ criteria: { ...NO_CRITERIA, degree: "phd" as never } }, "학력 조건"],
      [
        { form: { ...DEFAULT_FORM, questions: [{ label: "나이", long: false, required: true }] } },
        "만들 수 없습니다",
      ],
      [
        {
          form: {
            ...DEFAULT_FORM,
            questions: Array(11).fill({ label: "질문", long: false, required: false }),
          },
        },
        "10개",
      ],
    ];
    await trial("hrAll", async (tx) => {
      for (const [over, message] of bad) {
        await expect(createPosting(tx, input(over)), message).rejects.toThrow(message);
      }
      // 직무 자리에 다른 종류의 코드를 넣을 수 없다
      await expect(createPosting(tx, input({ jobCodeId: c.codes.staff }))).rejects.toThrow(
        "Core HR에 등록된 직무",
      );
    });
  });

  it("탭은 빈칸으로 바꾸고 보이지 않는 글자만 있으면 빈 값으로 본다", async () => {
    await trial("hrAll", async (tx) => {
      await expect(createPosting(tx, input({ title: "\u200b\u200b" }))).rejects.toThrow("제목");
      const id = await createPosting(tx, input({ responsibilities: ["•\t상담", "\u200b"] }));
      expect((await viewPosting(tx, id)).content.responsibilities).toEqual(["• 상담"]);
    });
  });

  it('"없음"이라고 적은 내용을 지운 변경도 이력에 남는다', async () => {
    await trial("hrAll", async (tx) => {
      const id = await publish(tx, { preferred: ["없음"], process: "없음" });
      const edit = { ...input({ process: "" }), reason: "정리", fairChange: true };
      await updatePosting(tx, id, 2, edit);
      const [last] = (await viewPosting(tx, id)).history;
      expect(last.changes.map((x) => x.label)).toEqual(["우대사항", "전형 안내"]);
    });
  });

  it("화면에서 본 보관 기간과 다르면 게시하지 않는다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await createPosting(tx, input());
      await setRetention(tx, 30, 0);
      for (const seen of [90, Number.NaN, undefined]) {
        await expect(
          tx.transaction((sp) => movePosting(sp, id, 1, "publish", seen)),
        ).rejects.toThrow("30일로 바뀌었습니다");
      }
      await movePosting(tx, id, 1, "publish", 30);
      expect((await viewPosting(tx, id)).retentionDays).toBe(30);
    });
  });

  it("두 사람이 같은 화면을 보고 고치면 먼저 저장한 쪽만 남는다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await createPosting(tx, input());
      await updatePosting(tx, id, 1, input({ title: "먼저" }));
      await expect(updatePosting(tx, id, 1, input({ title: "나중" }))).rejects.toThrow("그사이");
      await expect(deleteDraft(tx, id, 1)).rejects.toThrow("그사이");
      expect((await viewPosting(tx, id)).content.title).toBe("먼저");
    });
  });
});

describe("결원과 직무기술서에서 시작", () => {
  it("조직·직무·인원·문구를 채우고 결원과 잇는다", async () => {
    await trial("hrAll", async (tx) => {
      const plan = await createHeadcountPlan(tx, {
        orgId: c.orgs.team1,
        jobCodeId: job,
        startDate: "2026-10-01",
        endDate: "2026-12-31",
        planned: 4,
      });
      const profile = {
        jobCodeId: job,
        jobFamily: "영업",
        summary: "고객을 찾는 일",
        responsibilities: ["상담"],
        requirements: ["소통"],
        preferred: ["영어"],
      };
      await saveJobProfile(tx, profile);
      // 게시하지 않은 직무기술서는 가져오지 않는다
      expect((await newPosting(tx, { planId: plan.id })).fromProfile).toBe(false);
      const saved = await tx.execute<{ id: string }>(sql`select id from hris_job_profiles`);
      await setJobProfileStatus(tx, saved.rows[0].id, "published");
      const start = await newPosting(tx, { planId: plan.id });
      expect(start).toMatchObject({
        planId: plan.id,
        orgId: c.orgs.team1,
        jobCodeId: job,
        fromProfile: true,
        content: { title: "영업", headcount: 4, summary: "고객을 찾는 일", preferred: ["영어"] },
      });
      const count = async () => (await listPostings(tx)).vacancies.map((v) => v.postings);
      expect(await count()).toEqual([0]);
      const id = await createPosting(tx, { ...input({ jobCodeId: job }), planId: plan.id });
      expect(await count()).toEqual([1]);
      // 직무나 조직을 바꾸면 그 결원의 공고로 세지 않는다
      await updatePosting(tx, id, 1, input({ jobCodeId: otherJob }));
      expect(await count()).toEqual([0]);
      const elsewhere = { ...input({ orgId: c.orgs.team2 }), planId: plan.id };
      expect((await createWithResult(tx, elsewhere)).planDropped).toBe(true);
      expect(await count()).toEqual([0]);
      expect((await newPosting(tx, { planId: c.orgs.team1 })).planMissing).toBe(true);
      expect((await newPosting(tx, { jobCodeId: job })).content.summary).toBe("고객을 찾는 일");
    });
  });
});

describe("보관 기간", () => {
  it("전사 HR만 14일~3년에서 바꾸고, 게시한 공고의 기간은 그대로다", async () => {
    await expect(c.as("hrSales", (tx) => setRetention(tx, 60, 0))).rejects.toThrow("전사 범위");
    await trial("hrAll", async (tx) => {
      expect(await retentionSetting(tx)).toEqual({
        days: 90,
        version: 0,
        career: { slug: "", open: false, available: true },
        canEdit: true,
      });
      const first = await publish(tx);
      for (const days of [13, 1096, 30.5, Number.NaN]) {
        await expect(setRetention(tx, days, 0)).rejects.toThrow("14~1095일");
      }
      await setRetention(tx, 30, 0);
      await expect(setRetention(tx, 40, 0)).rejects.toThrow("그사이");
      await expect(setRetention(tx, 30, 1)).rejects.toThrow("바뀐 내용이 없습니다");
      await setRetention(tx, 1095, 1);
      const second = await publish(tx);
      expect((await viewPosting(tx, first)).retentionDays).toBe(90);
      expect((await viewPosting(tx, second)).retentionDays).toBe(1095);
    });
  });
});

describe("DB가 직접 막는 것", () => {
  it("앱을 거치지 않은 SQL도 권한·순서·이력을 어길 수 없다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await publish(tx);
      const draft = await createPosting(tx, input());
      const run = (statement: ReturnType<typeof sql>) => sqlState(tx, statement);
      const set = (part: ReturnType<typeof sql>, target = id) =>
        run(sql`update ats_postings set version = version + 1, ${part} where id = ${target}`);
      expect(await set(sql`status = 'draft'`)).toBe("23514");
      expect(await set(sql`status = 'ended'`)).toBe("23514");
      expect(await set(sql`status = 'closed', title = '몰래'`)).toBe("23514");
      expect(await set(sql`title = '사유 없음'`)).toBe("23514");
      expect(await set(sql`org_id = ${c.orgs.team2}, change_reason = 'x'`)).toBe("23514");
      expect(await set(sql`retention_days = 14`)).toBe("42501");
      expect(await set(sql`published_at = now()`)).toBe("42501");
      expect(await run(sql`update ats_postings set title = 'x' where id = ${draft}`)).toBe("40001");
      expect(await run(sql`delete from ats_postings where id = ${id}`)).toBe("성공 0");
      expect(await run(sql`delete from ats_posting_revisions`)).toBe("42501");
      expect(await run(sql`update ats_posting_revisions set reason = 'x'`)).toBe("42501");
      expect(
        await run(sql`insert into ats_posting_revisions (posting_id, version, kind, content)
          values (${id}, 99, 'edit', '{}')`),
      ).toBe("42501");
      expect(
        await run(sql`insert into ats_postings (org_id, status, title, employment_type, headcount, form)
          values (${c.orgs.team1}, 'published', 'x', 'regular', 1, '{}')`),
      ).toBe("23514");

      // 같은 트랜잭션에서 사용자를 바꿔 DB 정책만으로 막히는지 본다
      const reads = async () =>
        (
          await tx.execute<{ p: number; r: number }>(
            sql`select (select count(*)::int from ats_postings) as p,
              (select count(*)::int from ats_posting_revisions) as r`,
          )
        ).rows[0];
      for (const user of ["lead1", "a1", "admin"] as const) {
        await context(tx, user);
        expect(await reads()).toEqual({ p: 0, r: 0 });
        expect(
          await run(sql`insert into ats_postings (org_id, title, employment_type, headcount, form)
            values (${c.orgs.team1}, 'x', 'regular', 1, '{}')`),
        ).toBe("42501");
      }
      await context(tx, "exec");
      expect(await reads()).toEqual({ p: 2, r: 1 });
      expect(await set(sql`title = 'x'`, draft)).toBe("성공 0");
      expect(await run(sql`delete from ats_postings`)).toBe("성공 0");
      expect(await run(sql`insert into ats_settings (retention_days) values (20)`)).toBe("42501");
      await context(tx, "hrAll");
      expect(await run(sql`insert into ats_settings (version) values (7)`)).toBe("40001");
      await setRetention(tx, 60, 0);
      expect(await run(sql`update ats_settings set version = 9`)).toBe("40001");
      expect(await run(sql`update ats_settings set updated_by = null`)).toBe("42501");
      await context(tx, "hrSales");
      expect(await set(sql`org_id = ${c.orgs.marketing}`, draft)).toBe("42501");
      expect(await run(sql`insert into ats_settings (retention_days) values (20)`)).toBe("42501");
      await context(tx, "lead2");
      expect(await reads()).toEqual({ p: 0, r: 0 });
    });
  });

  it("작성 중에 조직을 옮긴 기록과 불리한 변경이 아니라는 확인을 감사 로그에 남긴다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await createPosting(tx, input());
      await updatePosting(tx, id, 1, input({ orgId: c.orgs.marketing }));
      await movePosting(tx, id, 2, "publish", 90);
      await updatePosting(tx, id, 3, { ...input({ headcount: 9 }), reason: "x", fairChange: true });
      await tx.execute(sql`select set_config('app.actor', 'system', true)`);
      const { rows } = await tx.execute<{ detail: Record<string, unknown> }>(
        sql`select detail from audit_logs where action = 'ats.posting.update' and target_id = ${id}
          order by detail->>'version'`,
      );
      expect(rows[0].detail).toMatchObject({
        before: { orgId: c.orgs.team1 },
        after: { orgId: c.orgs.marketing },
      });
      expect(rows[1].detail).toMatchObject({ changed: ["headcount"], fairChange: true });
    });
  });

  it("감사 로그에 공고 문구와 사유를 넣지 않는다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await publish(tx, { title: "비밀 프로젝트 담당" });
      await updatePosting(tx, id, 2, {
        ...input({ title: "비밀 프로젝트 책임" }),
        reason: "내부 사정",
        fairChange: true,
      });
      await tx.execute(sql`select set_config('app.actor', 'system', true)`);
      const { rows } = await tx.execute<{ action: string }>(
        sql`select * from audit_logs where action like 'ats.%' and target_id = ${id}`,
      );
      expect(rows.map((r) => r.action).sort()).toEqual([
        "ats.posting.create",
        "ats.posting.publish",
        "ats.posting.update",
      ]);
      expect(JSON.stringify(rows)).not.toMatch(/비밀|내부 사정/);
    });
  });
});
