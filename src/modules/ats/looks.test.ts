import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withContext } from "@/modules/auth";
import type { Tx } from "@/modules/core-hr";
import { startSubscription } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  addPhoto,
  CareerIntake,
  createPosting,
  deleteDraft,
  movePosting,
  normalizePicture,
  type PostingInput,
  readBrand,
  retentionSetting,
  setBrand,
  setCareer,
  setCover,
  setLogo,
  setPhotos,
  setStages,
  stageEditor,
  updatePosting,
  viewPicture,
  viewPosting,
} from ".";
import {
  BENEFIT_GROUPS,
  BENEFITS,
  BRAND_COLORS,
  careerText,
  DEFAULT_FORM,
  degreeText,
  NO_CRITERIA,
  onBrand,
  shownSections,
} from "./labels";
import { readPhotos } from "./looks";
import { changedKeys, oldRevision } from "./service";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let other: Awaited<ReturnType<typeof setupAuthCompany>>;
let photo: Buffer;
let logo: Buffer;
let shot: Buffer;

const undo = new Error("되돌림");
async function trial(user: Parameters<typeof c.as>[0], fn: (tx: Tx) => Promise<void>) {
  await expect(
    c.as(user, async (tx) => {
      await fn(tx);
      throw undo;
    }),
  ).rejects.toBe(undo);
}
const as = (tx: Tx, user: keyof typeof c.users) =>
  tx.execute(sql`select set_config('app.user_id', ${c.users[user]}, true)`);
async function sqlState(tx: Tx, statement: ReturnType<typeof sql>) {
  try {
    const done = await tx.transaction((sp) => sp.execute(statement));
    return `성공 ${(done as { affectedRows?: number }).affectedRows ?? 0}`;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
}
const input = (over: Partial<PostingInput> = {}): PostingInput => ({
  orgId: c.orgs.team1,
  jobCodeId: null,
  title: "영업 담당자",
  tagline: "고객의 문제를 먼저 듣습니다",
  sections: ["company", "team", "benefits", "space"],
  teamIntro: "",
  spaceIntro: "",
  criteria: NO_CRITERIA,
  employmentType: "regular",
  headcount: 1,
  workLocation: "서울",
  summary: "소개",
  responsibilities: ["상담"],
  requirements: [],
  preferred: [],
  conditions: "연봉 4,000만원",
  process: "",
  closesOn: null,
  form: DEFAULT_FORM,
  ...over,
});
const draft = async (tx: Tx, over: Partial<PostingInput> = {}) =>
  (await createPosting(tx, input(over))).id;
const publish = async (tx: Tx, id: string) =>
  movePosting(
    tx,
    id,
    1,
    "publish",
    (await retentionSetting(tx)).days,
    (await readBrand(tx)).version,
  );
const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#336699" } });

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
      (tx) => startSubscription(tx, { module: "ats", startDate: TODAY, basis: "꾸미기 시험" }),
      { today: TODAY },
    );
  }
  photo = await normalizePicture("cover", await solid(800, 400).jpeg().toBuffer());
  shot = await normalizePicture("photo", await solid(400, 300).jpeg().toBuffer());
  logo = await normalizePicture("logo", await solid(100, 50).png().toBuffer());
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t?.client.close();
});

describe("그림", () => {
  it("위치 정보를 지우고 방향을 바로잡아 새로 저장한다", async () => {
    const source = await solid(3000, 1000)
      .withExif({
        IFD0: { Make: "SECRET-CAM" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "37/1 30/1 0/1" },
      })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect((await sharp(source).metadata()).exif).toBeDefined();
    const saved = await normalizePicture("cover", source);
    const meta = await sharp(saved).metadata();
    expect([meta.format, meta.exif, meta.xmp, meta.iptc, meta.orientation]).toEqual([
      "jpeg",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    // 옆으로 누운 사진이라 세워서 줄인다.
    expect([meta.width, meta.height]).toEqual([360, 1080]);
  });

  it("로고는 투명한 배경을 남기고 줄인다", async () => {
    const source = await sharp({
      create: { width: 900, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const meta = await sharp(await normalizePicture("logo", source)).metadata();
    expect([meta.format, meta.width, meta.hasAlpha]).toEqual(["png", 400, true]);
  });

  it("색이 복잡한 로고는 더 작게 줄여 저장한다", async () => {
    const noise = await sharp(randomBytes(800 * 800 * 3), {
      raw: { width: 800, height: 800, channels: 3 },
    })
      .png()
      .toBuffer();
    const saved = await normalizePicture("logo", noise);
    expect((await sharp(saved).metadata()).width).toBeLessThanOrEqual(400);
    expect(saved.length).toBeLessThanOrEqual(512 * 1024);
  });

  it("JPG·PNG가 아니거나 깨졌거나 너무 큰 파일은 받지 않는다", async () => {
    const jpeg = await solid(600, 600).jpeg().toBuffer();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    for (const bad of [
      svg,
      Buffer.from("<html>"),
      await solid(10, 10).webp().toBuffer(),
      await solid(10, 10).gif().toBuffer(),
      jpeg.subarray(0, jpeg.length / 2),
      await solid(8000, 6000).png().toBuffer(),
    ]) {
      await expect(normalizePicture("cover", bad)).rejects.toThrow("사진을 읽을 수 없습니다");
    }
    await expect(normalizePicture("cover", new Uint8Array(5 * 1024 * 1024 + 1))).rejects.toThrow(
      "5MB까지",
    );
  });
});

describe("회사 공통", () => {
  it("전사 HR만 바꾸고 지정 범위 HR과 경영진은 읽기만 한다", async () => {
    await trial("hrAll", async (tx) => {
      await setBrand(tx, {
        color: "#2F5BEA",
        intro: " 사람을 돕는 회사\r\n입니다 ",
        benefits: [
          { icon: "meal", name: "바꾼 이름", detail: "점심 제공" },
          { icon: "custom", name: " ", detail: "" },
        ],
        version: 0,
      });
      await setLogo(tx, 1, logo);
      expect(await readBrand(tx)).toEqual({
        color: "#2f5bea",
        intro: "사람을 돕는 회사\n입니다",
        benefits: [{ icon: "meal", name: "식대·점심", detail: "점심 제공" }],
        hasLogo: true,
        version: 2,
      });
      await as(tx, "exec");
      expect((await readBrand(tx)).version).toBe(2);
      expect(await viewPicture(tx, "logo", "")).toEqual(logo);
      expect(
        await sqlState(tx, sql`update ats_brand set color = '#000000', version = version + 1`),
      ).toBe("성공 0");
    });
    for (const user of ["hrSales", "exec", "lead1", "m2", "admin"] as const) {
      await expect(
        c.as(user, (tx) => setBrand(tx, { color: "#2f5bea", intro: "", benefits: [], version: 0 })),
      ).rejects.toThrow();
    }
  });

  it("잘못된 색, 긴 목록, 오래된 화면, 바뀐 것이 없는 저장을 거부한다", async () => {
    await trial("hrAll", async (tx) => {
      const save = (over: object) =>
        setBrand(tx, { color: "#2f5bea", intro: "", benefits: [], version: 0, ...over });
      for (const color of ["red", "#fff", "#12345g", "#2f5bea;}", "url(x)"]) {
        await expect(save({ color })).rejects.toThrow("회사 색은");
      }
      const item = (icon: string, name = "가", detail = "") => ({ icon, name, detail });
      for (const benefits of [
        null,
        "x",
        [null],
        [item("script")],
        [item("toString")],
        [item("meal"), item("meal")],
      ]) {
        await expect(save({ benefits })).rejects.toThrow("다시 선택");
      }
      await expect(save({ benefits: Array(11).fill(item("custom")) })).rejects.toThrow("10개까지");
      await expect(save({ benefits: [item("custom", "가".repeat(41))] })).rejects.toThrow("40자");
      await expect(save({ benefits: [item("meal", "", "가".repeat(101))] })).rejects.toThrow(
        "100자",
      );
      await expect(save({ benefits: [item("custom", "", "설명")] })).rejects.toThrow("이름을 적어");
      await expect(save({ intro: "가".repeat(1001) })).rejects.toThrow("1,000자까지");
      await save({});
      await expect(save({ color: "#000000" })).rejects.toThrow("그사이");
      await expect(save({ version: 1 })).rejects.toThrow("바뀐 내용이 없습니다");
      await expect(setLogo(tx, 1, null)).rejects.toThrow("지울 로고가 없습니다");
    });
  });

  it("어떤 회사 색에서도 글자 대비가 4.5:1을 넘는다", () => {
    const lum = (hex: string) =>
      [1, 3, 5]
        .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    };
    const steps = ["00", "33", "66", "77", "88", "99", "cc", "ff"];
    for (const r of steps)
      for (const g of steps)
        for (const b of steps) {
          const color = `#${r}${g}${b}`;
          expect(ratio(color, onBrand(color)), color).toBeGreaterThanOrEqual(4.5);
        }
    for (const color of Object.keys(BRAND_COLORS)) expect(onBrand(color), color).toBe("#ffffff");
  });
});

describe("공고", () => {
  const perk = (name: string, detail = "") => ({ icon: "custom" as const, name, detail });
  it("회사 소개와 복지는 게시할 때의 내용으로 고정하고, 이유가 있어야 새로 가져온다", async () => {
    await trial("hrAll", async (tx) => {
      const old = await draft(tx);
      await publish(tx, old);
      const save = (version: number, intro: string, benefits: unknown) =>
        setBrand(tx, { color: "#2f5bea", intro, benefits, version });
      await save(0, "처음 소개", [perk("시차 출퇴근")]);
      const id = await draft(tx);
      expect((await viewPosting(tx, id)).shared).toEqual({
        companyIntro: "처음 소개",
        benefits: [perk("시차 출퇴근")],
      });
      await expect(
        tx.transaction((sp) => movePosting(sp, id, 1, "publish", 90, 0)),
      ).rejects.toThrow("복지 설정이 바뀌었습니다");
      await save(1, "처음 소개", [perk("휴게실", "젊은 남성 환영")]);
      expect((await viewPosting(tx, id)).wording.length).toBeGreaterThan(0);
      await save(2, "처음 소개", [perk("시차 출퇴근")]);
      await publish(tx, id);
      expect((await viewPosting(tx, id)).sharedOutdated).toBe(false);
      await save(3, "새 소개", [{ icon: "checkup", name: "가짜 이름", detail: "매년" }]);
      const after = await viewPosting(tx, id);
      expect([after.shared.companyIntro, after.shared.benefits, after.sharedOutdated]).toEqual([
        "처음 소개",
        [perk("시차 출퇴근")],
        true,
      ]);
      expect((await viewPosting(tx, old)).shared).toEqual({ companyIntro: "", benefits: [] });
      for (const set of [
        sql`benefits = '[{"icon":"custom","name":"없는 복지","detail":""}]'`,
        sql`company_intro = '지어낸 소개'`,
      ]) {
        expect(
          await sqlState(
            tx,
            sql`update ats_postings set ${set}, change_reason = '직접', version = version + 1 where id = ${id}`,
          ),
        ).toBe("23514");
      }
      const edit = { ...input(), fairChange: true, sharedFrom: 4 };
      await expect(updatePosting(tx, id, 2, edit)).rejects.toThrow("바꾼 이유");
      await expect(
        updatePosting(tx, id, 2, { ...edit, reason: "복지 추가", sharedFrom: 3 }),
      ).rejects.toThrow("복지 설정이 바뀌었습니다");
      await updatePosting(tx, id, 2, { ...edit, reason: "복지 추가" });
      const { history, shared } = await viewPosting(tx, id);
      expect(shared.benefits).toEqual([{ icon: "checkup", name: "건강검진", detail: "매년" }]);
      expect(history[0].changes).toEqual([
        { label: "회사 소개", before: "처음 소개", after: "새 소개" },
        { label: "복지", before: "시차 출퇴근", after: "건강검진: 매년" },
      ]);
    });
  });

  it("0070은 옛 일하는 환경을 순서대로 직접 추가한 복지로 옮기고 버전은 그대로 둔다", async () => {
    const steps = readFileSync("src/db/migrations/0070_ats_sections.sql", "utf8")
      .split("--> statement-breakpoint")
      .slice(0, 8);
    await t.client.exec("begin");
    try {
      const added = ["sections", "team_intro", "space_intro", "company_intro", "benefits"];
      await t.client.exec(`
        set local session_replication_role = replica;
        alter table ats_brand drop column intro cascade, drop column benefits cascade,
          add column workplace text[] not null default '{}';
        alter table ats_postings ${added.map((x) => `drop column ${x} cascade`).join(", ")},
          add column workplace text[] not null default '{}';
        delete from ats_brand;
        insert into ats_brand (tenant_id, workplace, version)
          values ('${c.tenantId}', '{"시차 출퇴근","도서 \\"무제한\\"",건강검진}', 7);
        insert into ats_postings (tenant_id, org_id, title, employment_type, headcount, form, version, workplace)
          values ('${c.tenantId}', '${c.orgs.team1}', '옛 공고', 'regular', 1, '{}', 5, '{건강검진}'),
            ('${c.tenantId}', '${c.orgs.team1}', '빈 공고', 'regular', 1, '{}', 3, '{}');`);
      for (const step of steps) await t.client.exec(step);
      const brand = await t.client.query("select benefits, version from ats_brand");
      expect(brand.rows).toEqual([
        {
          benefits: [perk("시차 출퇴근"), perk('도서 "무제한"'), perk("건강검진")],
          version: 7,
        },
      ]);
      const posts = await t.client.query(
        "select title, benefits, version, cardinality(sections) as n from ats_postings where title in ('옛 공고', '빈 공고') order by version desc",
      );
      expect(posts.rows).toEqual([
        { title: "옛 공고", benefits: [perk("건강검진")], version: 5, n: 4 },
        { title: "빈 공고", benefits: [], version: 3, n: 4 },
      ]);
    } finally {
      await t.client.exec("rollback");
    }
  });

  it("옛 이력은 새 칸이 없어도 가짜 변경을 보이지 않는다", () => {
    const { sections, teamIntro, spaceIntro, criteria, ...rest } = input({ tagline: "소개" });
    const old = oldRevision({ ...rest, workplace: ["건강검진"] });
    const now = { ...input({ tagline: "소개" }), companyIntro: "", benefits: [perk("건강검진")] };
    expect(changedKeys(old, now)).toEqual([]);
    expect(changedKeys(old, { ...now, benefits: [] })).toEqual(["benefits"]);
  });

  it("직접 추가한 복지에 아이콘을 고르고, 기본 60개와 직접 추가 10개를 함께 저장한다", async () => {
    await trial("hrAll", async (tx) => {
      const save = (version: number, benefits: unknown) =>
        setBrand(tx, { color: "#2f5bea", intro: "", benefits, version });
      const plant = { icon: "growth", name: "반려식물 지원", detail: "" };
      const id = await draft(tx);
      await save(0, [
        { ...plant, icon: "custom", own: true },
        { icon: "growth", name: "x", detail: "" },
      ]);
      await movePosting(tx, id, 1, "publish", 90, 1);
      // 기본 항목과 같은 아이콘을 골라도 이름과 구분이 남는다.
      await save(1, [
        { ...plant, own: true },
        { icon: "growth", name: "x", detail: "" },
      ]);
      expect((await readBrand(tx)).benefits).toEqual([
        { ...plant, own: true },
        { icon: "growth", name: "자기계발·복지카드", detail: "" },
      ]);
      expect((await viewPosting(tx, id)).sharedOutdated).toBe(true);
      await updatePosting(tx, id, 2, {
        ...input(),
        reason: "아이콘",
        fairChange: true,
        sharedFrom: 2,
      });
      expect((await viewPosting(tx, id)).history[0].changes).toEqual([
        {
          label: "복지",
          before: "반려식물 지원\n자기계발·복지카드",
          after: "반려식물 지원 [아이콘: 자기계발·복지카드]\n자기계발·복지카드",
        },
      ]);
      const keys = Object.keys(BENEFITS);
      expect(keys).toHaveLength(60);
      expect(Object.values(BENEFIT_GROUPS).flat().sort()).toEqual([...keys].sort());
      const long = "가".repeat(100);
      const all = [
        ...keys.map((icon) => ({ icon, name: "", detail: long })),
        ...keys
          .slice(0, 10)
          .map((icon) => ({ icon, name: "나".repeat(40), detail: long, own: true })),
      ];
      await save(2, all);
      expect((await readBrand(tx)).benefits).toHaveLength(70);
      await expect(save(3, [...all, { ...plant, own: true }])).rejects.toThrow("10개까지");
      await expect(save(3, [{ ...plant, icon: "toString", own: true }])).rejects.toThrow(
        "다시 선택",
      );
    });
  });

  it("경력·학력 조건은 필요한 값만 남기고, 게시한 뒤에는 이유와 함께 바꾼다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await draft(tx, {
        criteria: { career: "new", min: 3, max: 5, degree: "any", expected: true },
      });
      const now = async () => (await viewPosting(tx, id)).content.criteria;
      expect(await now()).toEqual({ ...NO_CRITERIA, career: "new", degree: "any" });
      await publish(tx, id);
      const criteria = {
        career: "experienced",
        min: 3,
        max: 7,
        degree: "bachelor",
        expected: true,
      } as const;
      await expect(updatePosting(tx, id, 2, input({ criteria }))).rejects.toThrow("바꾼 이유");
      expect(
        await sqlState(
          tx,
          sql`update ats_postings set criteria = '{"career":"any"}', version = 3 where id = ${id}`,
        ),
      ).toBe("23514");
      await updatePosting(tx, id, 2, { ...input({ criteria }), reason: "조건", fairChange: true });
      expect((await viewPosting(tx, id)).history[0].changes).toEqual([
        {
          label: "지원 조건",
          before: "경력: 신입\n학력: 무관",
          after: "경력: 3~7년\n학력: 학사 이상(졸업 예정 가능)",
        },
      ]);
      // 저장 순서만 다른 같은 조건은 바뀐 것이 아니다.
      await expect(
        updatePosting(tx, id, 3, { ...input({ criteria }), reason: "같음", fairChange: true }),
      ).rejects.toThrow("바뀐 내용이 없습니다");
    });
    expect(careerText({ ...NO_CRITERIA, career: "experienced", min: 3, max: 3 })).toBe("3년");
    expect(careerText({ ...NO_CRITERIA, career: "experienced", min: 20 })).toBe("20년 이상");
    expect([careerText(NO_CRITERIA), degreeText(NO_CRITERIA)]).toEqual(["", ""]);
  });

  it("칸을 끄면 이유를 남기고, 내용이 없는 칸은 보이지 않는다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await draft(tx, { teamIntro: "세 명이 일합니다", sections: ["team", "space"] });
      const shown = async () => {
        const p = await viewPosting(tx, id);
        return shownSections({ ...p.content, ...p.shared }, p.photos).map((s) => s.key);
      };
      expect(await shown()).toEqual(["team"]);
      await publish(tx, id);
      const next = input({ teamIntro: "세 명이 일합니다", sections: ["space"] });
      await expect(updatePosting(tx, id, 2, next)).rejects.toThrow("바꾼 이유");
      await updatePosting(tx, id, 2, { ...next, reason: "정리", fairChange: true });
      expect(await shown()).toEqual([]);
      expect((await viewPosting(tx, id)).history[0].changes).toEqual([
        { label: "보이는 칸", before: "채용부서 소개, 근무환경", after: "근무환경" },
      ]);
      await expect(
        updatePosting(tx, id, 3, input({ teamIntro: "가".repeat(1001) })),
      ).rejects.toThrow("1,000자까지");
    });
  });

  it("사진은 20장까지 올리고 순서와 설명을 바꾸며, 마감하면 바꾸지 못한다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await draft(tx);
      await expect(addPhoto(tx, id, 0, { section: "benefits", image: shot })).rejects.toThrow(
        "칸을 다시 선택",
      );
      for (let n = 0; n < 20; n++) {
        await addPhoto(tx, id, n, { section: n < 2 ? "team" : "space", image: shot });
      }
      await expect(
        tx.transaction((sp) => addPhoto(sp, id, 20, { section: "space", image: shot })),
      ).rejects.toThrow("20장까지");
      expect(
        await sqlState(
          tx,
          sql`insert into ats_posting_photos (posting_id, section, position, image) values (${id}, 'space', 1, ${shot})`,
        ),
      ).toBe("23514");
      const before = await readPhotos(tx, id);
      const keep = [before[3], before[0]].map((p, i) => ({ id: p.id, caption: `설명 ${i}` }));
      await expect(tx.transaction((sp) => setPhotos(sp, id, 19, keep))).rejects.toThrow("그사이");
      await expect(
        tx.transaction((sp) => setPhotos(sp, id, 20, [...keep, keep[0]])),
      ).rejects.toThrow("사진 목록");
      await setPhotos(tx, id, 20, keep);
      expect((await readPhotos(tx, id)).map(({ id, caption }) => ({ id, caption }))).toEqual(keep);
      expect(await viewPicture(tx, "photo", keep[0].id)).toEqual(shot);
      await publish(tx, id);
      await setPhotos(tx, id, 21, []);
      await addPhoto(tx, id, 22, { section: "space", image: shot });
      await movePosting(tx, id, 2, "close");
      await expect(setPhotos(tx, id, 23, [])).rejects.toThrow("꾸밀 수 없습니다");
      expect(await sqlState(tx, sql`delete from ats_posting_photos where posting_id = ${id}`)).toBe(
        "성공 0",
      );
    });
  });

  it("사진이 있는 작성 중 공고도 지울 수 있다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await draft(tx);
      await addPhoto(tx, id, 0, { section: "space", image: shot });
      await deleteDraft(tx, id, 1);
      expect(await readPhotos(tx, id)).toEqual([]);
    });
  });

  it("한 줄 소개는 이유가 있어야 고치고 이력에 남는다. 대표 이미지는 이유 없이 바뀐다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await draft(tx);
      await publish(tx, id);
      const next = input({ tagline: "새 소개" });
      await expect(updatePosting(tx, id, 2, next)).rejects.toThrow("바꾼 이유");
      await expect(
        updatePosting(tx, id, 2, input({ tagline: "가".repeat(101), reason: "x" } as object)),
      ).rejects.toThrow("100자까지");
      await updatePosting(tx, id, 2, { ...next, reason: "문구 정리", fairChange: true });
      await setCover(tx, id, 0, { preset: 2 });
      await setCover(tx, id, 1, { image: photo });
      const view = await viewPosting(tx, id);
      expect(view.version).toBe(3);
      expect(view.cover).toEqual({ preset: 2, hasImage: true, version: 2 });
      expect(view.history[0].changes).toEqual([
        { label: "한 줄 소개", before: "고객의 문제를 먼저 듣습니다", after: "새 소개" },
      ]);
      expect(await viewPicture(tx, "cover", id)).toEqual(photo);
      await expect(setCover(tx, id, 1, { preset: 1 })).rejects.toThrow("그사이");
      await expect(setCover(tx, id, 2, { preset: 4 })).rejects.toThrow("다시 선택");
      await setCover(tx, id, 2, { preset: 2 });
      expect(await viewPicture(tx, "cover", id)).toBeNull();
      await movePosting(tx, id, 3, "close");
      await expect(setCover(tx, id, 3, { preset: 1 })).rejects.toThrow("꾸밀 수 없습니다");
      expect(
        await sqlState(
          tx,
          sql`update ats_posting_looks set preset = 1, version = 4 where posting_id = ${id}`,
        ),
      ).toBe("23514");
    });
  });

  it("한 줄 소개가 생기기 전의 이력은 바뀐 것으로 보이지 않는다", async () => {
    let id = "";
    await c.as("hrAll", async (tx) => {
      id = await draft(tx, { tagline: "" });
      await publish(tx, id);
    });
    await t.db.execute(
      sql`update ats_posting_revisions set content = content - 'tagline' where posting_id = ${id}`,
    );
    await trial("hrAll", async (tx) => {
      await updatePosting(tx, id, 2, {
        ...input({ tagline: "", title: "새 제목" }),
        reason: "제목",
        fairChange: true,
      });
      const { history } = await viewPosting(tx, id);
      expect(history[0].changes.map((x) => x.label)).toEqual(["공고 제목"]);
    });
  });

  it("공고를 고칠 수 없는 사람과 다른 회사는 대표 이미지를 바꾸지 못한다", async () => {
    const id = await c.as("hrAll", (tx) => draft(tx));
    await c.as("hrAll", (tx) => setCover(tx, id, 0, { image: photo }));
    await expect(c.as("exec", (tx) => setCover(tx, id, 1, { preset: 1 }))).rejects.toThrow();
    await expect(c.as("m2", (tx) => viewPicture(tx, "cover", id))).rejects.toThrow();
    await trial("exec", async (tx) => {
      expect(await viewPicture(tx, "cover", id)).toEqual(photo);
      expect(
        await sqlState(
          tx,
          sql`update ats_posting_looks set preset = 3, version = 2 where posting_id = ${id}`,
        ),
      ).toBe("성공 0");
    });
    await expect(other.as("hrAll", (tx) => setCover(tx, id, 0, { preset: 1 }))).rejects.toThrow(
      "찾을 수 없습니다",
    );
    expect(await other.as("hrAll", (tx) => viewPicture(tx, "cover", id))).toBeNull();
    const flow = await other.as("hrAll", (tx) =>
      tx.execute<{ f: string[] }>(sql`select app_ats_posting_flow(${id}::uuid) as f`),
    );
    expect(flow.rows[0].f).toEqual([]);
  });

  it("DB는 서버가 저장한 형식이 아닌 그림을 받지 않는다", async () => {
    await trial("hrAll", async (tx) => {
      const id = await draft(tx);
      const html = Buffer.from("<html>");
      expect(
        await sqlState(
          tx,
          sql`insert into ats_posting_looks (posting_id, image) values (${id}, ${html})`,
        ),
      ).toBe("23514");
      expect(await sqlState(tx, sql`insert into ats_brand (logo) values (${html})`)).toBe("23514");
    });
  });
});

describe("채용 페이지", () => {
  it("게시한 공고의 그림과 전형 절차만 밖에서 보인다", async () => {
    const intake = new CareerIntake(t.db, { today: TODAY });
    const ids = await c.as("hrAll", async (tx) => {
      const hidden = await draft(tx);
      const shown = await draft(tx);
      const photos = [];
      for (const id of [hidden, shown]) {
        await setCover(tx, id, 0, { image: photo });
        await addPhoto(tx, id, 1, { section: "space", image: shot });
        photos.push((await readPhotos(tx, id))[0].id);
      }
      await publish(tx, shown);
      await setLogo(tx, 0, logo);
      await setCareer(tx, {
        slug: "looks-co",
        open: true,
        version: (await retentionSetting(tx)).version,
        confirmed: true,
      });
      return { hidden, shown, photos };
    });
    const page = await intake.posting("looks-co", ids.shown);
    expect(page.flow).toEqual(["서류", "면접", "최종", "최종 합격"]);
    expect(page.brand).toEqual({ color: "#1b1d22", hasLogo: true, version: 1 });
    expect(Object.keys(page.posting).sort()).toEqual(
      ["content", "id", "retentionDays", "version"].sort(),
    );
    expect(await intake.picture("looks-co", "cover", ids.shown)).toEqual(photo);
    expect(await intake.picture("looks-co", "logo", "")).toEqual(logo);
    expect(page.sections.map((s) => [s.key, s.photos.length])).toEqual([["space", 1]]);
    expect(await intake.picture("looks-co", "photo", ids.photos[1])).toEqual(shot);
    for (const id of [ids.photos[0], ids.shown, "없음"]) {
      await expect(intake.picture("looks-co", "photo", id)).rejects.toThrow("없는 공고");
    }
    // 칸을 끄면 글도 사진도 나가지 않는다.
    await c.as("hrAll", (tx) =>
      updatePosting(tx, ids.shown, 2, {
        ...input({ sections: ["company"], spaceIntro: "숨길 글" }),
        reason: "칸 정리",
        fairChange: true,
      }),
    );
    const off = await intake.posting("looks-co", ids.shown);
    expect(off.sections).toEqual([]);
    expect(JSON.stringify(off)).not.toContain("숨길 글");
    await expect(intake.picture("looks-co", "photo", ids.photos[1])).rejects.toThrow("없는 공고");
    for (const id of [ids.hidden, "없음", ""]) {
      await expect(intake.picture("looks-co", "cover", id)).rejects.toThrow("없는 공고");
    }

    await c.as("hrAll", async (tx) => {
      const editor = await stageEditor(tx, ids.shown);
      await setStages(tx, ids.shown, editor.version, [
        ...editor.stages.slice(0, 1).map((s) => ({ ...s, name: "서류 검토" })),
        { id: "", name: "1차 실무면접", kind: "interview" },
        { id: "", name: "최종 합격", kind: "other" },
      ]);
    });
    expect((await intake.posting("looks-co", ids.shown)).flow).toEqual([
      "서류 검토",
      "1차 실무면접",
      "최종 합격",
    ]);
    expect((await c.as("exec", (tx) => viewPosting(tx, ids.shown))).flow).toHaveLength(3);

    await c.as("hrAll", async (tx) =>
      setCareer(tx, {
        slug: "looks-co",
        open: false,
        version: (await retentionSetting(tx)).version,
        confirmed: true,
      }),
    );
    for (const kind of ["cover", "logo"] as const) {
      await expect(intake.picture("looks-co", kind, ids.shown)).rejects.toThrow(
        "채용 페이지를 찾을 수 없습니다",
      );
    }
  });
});
