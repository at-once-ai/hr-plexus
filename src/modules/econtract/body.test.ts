import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/test/db";
import { legacySnapshot, syntheticContent } from "@/test/econtract-fixture";
import { setupSigning } from "@/test/signing-fixture";
import { ContractDocuments, ContractTemplates } from ".";
import { bodyChanges, packBase, unpackBase } from "./body";
import { BUILTIN } from "./builtin";
import { type Content, defaults, type Kind, missingFields, parseContent } from "./content";
import { seal } from "./crypto";
import { contractRevisions } from "./schema";

const copy = (kind: Kind = "employment"): Content => structuredClone(BUILTIN[kind]);
const original = BUILTIN.employment;
const shapes = original.fields.map(({ value: _, hint: __, ...f }) => f);
const at = (content: Content, title: string) => content.clauses.findIndex((c) => c.title === title);
const changesOf = (content: Content) => bodyChanges(content, packBase(original, content));

describe("원래 서식과 달라진 곳", () => {
  it("그대로이거나 순서만 바꾸면 표시하지 않는다", () => {
    expect(changesOf(copy())).toBeNull();
    const moved = copy();
    moved.clauses.reverse();
    expect(changesOf(moved)).toBeNull();
  });
  it("추가·수정·삭제를 구분하고 원래 조항을 되살릴 수 있다", () => {
    const content = copy();
    content.clauses[at(content, "임금")].title = "급여";
    content.clauses[at(content, "사회보험")].text += " 덧붙임";
    content.clauses.splice(at(content, "계약서 교부"), 1);
    content.clauses.unshift({ topic: null, title: "새 조항", text: "새 내용" });
    const base = packBase(original, content);
    const changes = bodyChanges(content, base);
    expect(changes?.removed).toEqual(["계약서 교부"]);
    expect(
      Object.fromEntries(
        content.clauses.map((c, i) => [c.title, changes?.clauses[i]]).filter(([, v]) => v),
      ),
    ).toEqual({ "새 조항": "added", 급여: "changed", 사회보험: "changed" });
    expect(unpackBase(content, base)).toEqual({
      clauses: original.clauses,
      fields: shapes,
    });
    // 같은 조항은 번호로만 남겨 저장 크기를 줄인다.
    expect(base?.clauses.filter((item) => typeof item !== "number")).toHaveLength(3);
  });
  it("문구가 같아도 칸의 종류·필수 여부·선택 항목이 바뀌면 고친 조항이다", () => {
    const content = copy();
    const address = content.fields.find((f) => f.name === "직원 주소");
    if (address) address.required = false;
    const changes = changesOf(content);
    expect(content.clauses.filter((_, i) => changes?.clauses[i]).map((c) => c.title)).toEqual([
      "당사자 표시",
    ]);
  });
  it("필수 조항에서 빼거나 이름을 바꾼 칸을 모두 알리고, 다른 칸을 넣어도 가려지지 않는다", () => {
    const content = copy();
    const swap = (from: string, to: string) => {
      for (const c of content.clauses) c.text = c.text.replaceAll(`{${from}}`, to);
    };
    swap("근무 장소", "추후 협의");
    content.fields = content.fields.filter((f) => f.name !== "근무 장소");
    swap("휴게시간", "{쉬는 시간}");
    for (const f of content.fields) if (f.name === "휴게시간") f.name = "쉬는 시간";
    parseContent("employment", content);
    expect(changesOf(content)?.dropped).toEqual(["근무 장소", "휴게시간"]);
    const place = content.clauses.find((c) => c.topic === "place");
    if (place) place.text += " {계약 시작일}";
    expect(changesOf(content)?.dropped).toEqual(["근무 장소", "휴게시간"]);
  });
  it("같은 조항이 두 번 있어도 하나는 추가로 본다", () => {
    const content = copy();
    content.clauses.push({ ...content.clauses[0] });
    expect(changesOf(content)?.clauses.at(-1)).toBe("added");
  });
});

describe("연봉계약서와 임원임용계약서", () => {
  it.each([
    ["salary", ["적용 기간", "연봉과 지급"], "연봉 총액", "적용 종료일"],
    [
      "executive",
      ["직위와 위임 업무", "임기", "보수", "퇴직금", "겸직과 경업", "해임과 사임"],
      "연간 보수",
      "임기 종료일",
    ],
  ] as const)("%s은 정한 필수 조항과 금액·기간 칸을 뺄 수 없다", (kind, titles, money, end) => {
    expect(missingFields(BUILTIN[kind], defaults(BUILTIN[kind]))).toContain(money);
    for (const title of titles) {
      const content = copy(kind);
      content.clauses.splice(at(content, title), 1);
      expect(() => parseContent(kind, content), title).toThrow(title);
    }
    for (const name of [money, end]) {
      const content = copy(kind);
      content.fields = content.fields.filter((f) => f.name !== name);
      for (const c of content.clauses) c.text = c.text.replaceAll(`{${name}}`, "별도 협의");
      expect(() => parseContent(kind, content), name).toThrow("칸이 있어야 합니다");
    }
  });
  it("종료일은 같은 조항의 시작일과 비교해야 한다", () => {
    const content = copy("fixed-term");
    content.fields.push({ name: "다른 날", type: "date", required: true, value: "" });
    content.clauses[0].text += " {다른 날}";
    for (const f of content.fields) if (f.after) f.after = "다른 날";
    expect(() => parseContent("fixed-term", content)).toThrow("종료일 칸");
  });
  it("다른 종류의 필수 조항을 섞어 쓸 수 없다", () => {
    const content = copy("salary");
    content.clauses.push({ ...original.clauses[at(copy(), "임금")] });
    expect(() => parseContent("salary", content)).toThrow("종류");
    expect(() => parseContent("executive", copy("salary"))).toThrow();
  });
});

describe("계약별 본문 고치기", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t?.client.close();
  });
  const edited = () => {
    const content = copy();
    content.fields.push({ name: "수습 기간", type: "text", required: true, value: "" });
    content.clauses.splice(2, 0, {
      topic: null,
      title: "수습",
      text: "수습 기간은 {수습 기간}으로 한다.",
    });
    content.clauses.splice(at(content, "계약서 교부"), 1);
    return content;
  };
  const values = (over: Record<string, string> = {}) =>
    syntheticContent({ "수습 기간": "3개월", ...over });
  async function fresh() {
    const c = await setupSigning(t.db);
    const templates = new ContractTemplates(() => c.contractKeys);
    const create = (user: "hrAll" | "hrSales", body: unknown, content: unknown = values()) =>
      c.as(user, (tx) => c.drafts.create(tx, { ...c.parties, body, content }));
    const get = (id: string, revision?: number) =>
      c.as("hrAll", (tx) => c.drafts.get(tx, id, revision));
    return { ...c, templates, create, get };
  }

  it("지정 범위 HR도 자기 계약의 본문을 고치고, 서식과 다른 계약은 그대로다", async () => {
    const c = await fresh();
    const { id } = await c.create("hrSales", edited());
    const saved = await c.get(id);
    expect(saved.missing).toEqual([]);
    expect(saved.snapshot.content.clauses[2].title).toBe("수습");
    expect(bodyChanges(saved.snapshot.content, saved.snapshot.base)).toMatchObject({
      removed: ["계약서 교부"],
    });
    const plain = await c.create("hrAll", null, syntheticContent());
    const other = (await c.get(plain.id)).snapshot;
    expect([other.content, other.base]).toEqual([BUILTIN.employment, undefined]);
    expect((await c.as("hrAll", (tx) => c.templates.read(tx, "employment"))).content).toEqual(
      BUILTIN.employment,
    );
  });

  it("다시 고쳐도 처음 서식과 비교하고, 되돌리면 표시가 사라지며, 이전 판은 그대로다", async () => {
    const c = await fresh();
    const { id } = await c.create("hrAll", edited());
    const revise = (revision: number, content: unknown, body?: unknown) =>
      c.as("hrAll", (tx) => c.drafts.revise(tx, id, revision, content, body));
    // 본문을 보내지 않으면 고친 본문을 이어 쓴다.
    await revise(1, values({ "월 임금": "3100000" }));
    expect((await c.get(id)).snapshot.content.clauses[2].title).toBe("수습");
    const again = edited();
    again.clauses[2].text = "수습 기간은 {수습 기간}이며 임금은 같다.";
    await revise(2, values(), again);
    const third = (await c.get(id)).snapshot;
    expect(unpackBase(third.content, third.base).clauses).toEqual(original.clauses);
    await revise(3, syntheticContent(), copy());
    expect((await c.get(id)).snapshot.base).toBeUndefined();
    expect((await c.get(id, 1)).snapshot.content.clauses[2].text).toContain("으로 한다");
  });

  it("필수 조항을 빼거나 본문에 없는 칸을 보내면 저장하지 않는다", async () => {
    const c = await fresh();
    const noWage = edited();
    noWage.clauses = noWage.clauses.filter((x) => x.topic !== "wage");
    for (const [body, content] of [
      [noWage, values()],
      [edited(), syntheticContent()],
      [copy(), values()],
      ["본문", values()],
      [{ ...edited(), base: [] }, values()],
    ] as const)
      await expect(c.create("hrAll", body, content)).rejects.toMatchObject({ code: "INPUT" });
    const long = edited();
    for (const clause of long.clauses.slice(0, 5)) clause.text += "가".repeat(2850);
    await expect(
      c.create("hrAll", long, values({ "담당 업무": "나".repeat(1900), 특약: "다".repeat(1900) })),
    ).rejects.toThrow("너무 깁니다");
  });

  it("서명을 요청한 뒤에는 고칠 수 없고, 달라진 곳은 회사 서명자에게만 보이며 PDF까지 이어진다", async () => {
    const c = await fresh();
    const exec = await c.open("exec");
    const member = await c.open("a1");
    const { code } = await c.enroll(exec);
    const { id } = await c.create("hrAll", edited());
    await c.as("hrAll", (tx) => c.drafts.request(tx, id, 1, 7));
    await expect(
      c.as("hrAll", (tx) => c.drafts.revise(tx, id, 1, values(), edited())),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await c.as("exec", (tx) => c.signing.get(tx, id))).snapshot.base).toBeDefined();
    await exec.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(id, { signature: { type: "typed", name: "차대표" }, code: code() }),
        c.client,
      ),
    );
    const mine = await c.as("a1", (tx) => c.signing.get(tx, id));
    expect(mine.snapshot.content.clauses[2].title).toBe("수습");
    expect(JSON.stringify(mine)).not.toContain("계약서 교부");
    await member.run((tx, s) => c.signing.sign(tx, s, c.input(id), c.client));
    const documents = new ContractDocuments(() => c.contractKeys);
    expect((await c.as("a1", (tx) => documents.info(tx, id)))?.number).toBeTruthy();
  });

  it("연봉·임원임용 계약도 만들어 요청할 수 있다", async () => {
    const c = await fresh();
    for (const [kind, extra] of [
      [
        "salary",
        {
          "적용 시작일": "2027-01-01",
          "적용 종료일": "2027-12-31",
          "연봉 총액": "48000000",
          "연봉 구성과 계산 방법": "기본급",
        },
      ],
      [
        "executive",
        {
          직위: "전무",
          "등기 여부": "미등기 임원",
          "위임 업무": "합성 업무",
          "임기 시작일": "2027-01-01",
          "임기 종료일": "2029-12-31",
          "연간 보수": "120000000",
          "보수 구성과 지급 방법": "매월 지급",
        },
      ],
    ] as const) {
      const content = {
        values: {
          ...defaults(BUILTIN[kind]).values,
          "회사 서명자 직함": "대표이사",
          "회사 주소": "합성",
          "회사 대표자": "합성",
          "직원 주소": "합성",
          ...extra,
        },
        confirmed: true,
      };
      const { id } = await c.as("hrAll", (tx) =>
        c.drafts.create(tx, { ...c.parties, template: { id: null, kind, revision: 1 }, content }),
      );
      await c.as("hrAll", (tx) => c.drafts.request(tx, id, 1, 7));
      expect((await c.get(id)).summary.template).toBe(`${kind}-v2`);
    }
  });

  it("예전 형식의 계약은 본문을 고칠 수 없다", async () => {
    const c = await fresh();
    const { id } = await c.create("hrAll", null, syntheticContent());
    const sealed = seal(
      legacySnapshot(),
      { tenant: c.tenantId, document: id, revision: 1 },
      c.contractKeys,
    );
    await t.db
      .update(contractRevisions)
      .set({ sealed })
      .where(eq(contractRevisions.documentId, id));
    const { snapshot } = await c.get(id);
    await expect(
      c.as("hrAll", (tx) =>
        c.drafts.revise(tx, id, 1, { values: snapshot.values, confirmed: true }, snapshot.content),
      ),
    ).rejects.toThrow("예전 형식");
  });
});
