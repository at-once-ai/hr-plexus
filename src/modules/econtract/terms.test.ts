import { describe, expect, it } from "vitest";
import { blankContent, legacySnapshot, syntheticContent } from "@/test/econtract-fixture";
import { BUILTIN } from "./builtin";
import {
  CONFIRM,
  type Content,
  type Field,
  fillable,
  KINDS,
  type Kind,
  missingFields,
  parseContent,
  parseFilled,
  renderClauses,
} from "./content";
import { readSnapshot } from "./snapshot";
import { expectedRevision, nextRevision } from "./terms";

const base = BUILTIN.employment;
const copy = (): Content => structuredClone(base);
const read = (content: Content, values: Record<string, string>) =>
  renderClauses(content, values)
    .map((c) => c.parts.map((p) => ("text" in p ? p.text : `[${p.value}]`)).join(""))
    .join("\n");

describe("서식 본문과 변동 칸", () => {
  it.each(Object.keys(KINDS) as Kind[])("기본 서식 %s은 그대로 회사 서식으로 저장된다", (kind) => {
    expect(parseContent(kind, BUILTIN[kind])).toEqual(BUILTIN[kind]);
  });

  it("같은 칸은 여러 곳에 함께 채워지고 날짜와 금액은 읽기 쉽게 바뀐다", () => {
    const text = read(base, {
      ...syntheticContent().values,
      회사명: "합성회사",
      "직원 이름": "나영업",
    });
    expect(text.split("[나영업]")).toHaveLength(3);
    expect(text).toContain("[2026년 11월 1일]부터 기간의 정함이 없는");
    expect(text).toContain("월 임금: [3,000,000원]");
    // 꼭 채우지 않아도 되는 빈 칸
    expect(text).toContain("[해당 없음]");
    const empty = renderClauses(base, {}).flatMap((c) => c.parts);
    expect(empty).toContainEqual({ field: "월 임금", value: "월 임금", empty: true });
  });

  const broken: [string, (c: Content) => void, string][] = [
    [
      "없는 칸",
      (c) => {
        c.clauses[0].text += "{없는 칸}";
      },
      "없는 칸",
    ],
    [
      "빈 중괄호",
      (c) => {
        c.clauses[0].text += "{}";
      },
      "없는 칸",
    ],
    [
      "짝이 맞지 않는 중괄호",
      (c) => {
        c.clauses[0].text += "{월 임금";
      },
      "중괄호",
    ],
    [
      "제목의 중괄호",
      (c) => {
        c.clauses[0].title = "{월 임금}";
      },
      "중괄호",
    ],
    [
      "금액 확인을 칸으로 사용",
      (c) => {
        c.clauses[0].text += `{${CONFIRM}}`;
      },
      "없는 칸",
    ],
    [
      "빈 조항",
      (c) => {
        c.clauses[0].text = " ";
      },
      "제목과 내용",
    ],
    [
      "제어문자",
      (c) => {
        c.clauses[0].text += "\0";
      },
      "입력하세요",
    ],
    [
      "법정 항목 조항 삭제",
      (c) => {
        c.clauses = c.clauses.filter((x) => x.topic !== "wage");
      },
      "임금",
    ],
    ["법정 항목 중복", (c) => void c.clauses.push({ ...c.clauses[1] }), "계약 기간"],
    [
      "모르는 조항 종류",
      (c) => {
        c.clauses[0].topic = "constructor" as never;
      },
      "종류",
    ],
    [
      "조항 41개",
      (c) => {
        c.clauses = Array(41).fill(c.clauses[0]);
      },
      "40개",
    ],
    [
      "본문에 없는 칸",
      (c) => void c.fields.push({ name: "빈칸", type: "text", required: true, value: "" }),
      "본문에 넣지 않은",
    ],
    ["칸 이름 중복", (c) => void c.fields.push({ ...c.fields[0] }), "같은 이름"],
    [
      "자동 칸과 같은 이름",
      (c) => {
        c.fields[0].name = "직원 이름";
      },
      "같은 이름",
    ],
    [
      "직함과 같은 이름",
      (c) => {
        c.fields[0].name = "회사 서명자 직함";
      },
      "같은 이름",
    ],
    [
      "모르는 칸 종류",
      (c) => {
        c.fields[0].type = "file" as never;
      },
      "종류",
    ],
    [
      "틀린 기본값",
      (c) => {
        c.fields[0].value = "2026-02-30";
      },
      "실제 날짜",
    ],
    [
      "없는 날짜와 비교",
      (c) => {
        c.fields[0].after = "월 임금";
      },
      "비교할 날짜",
    ],
    ["지원하지 않는 항목", (c) => void Object.assign(c, { script: "x" }), "지원하지 않는"],
    [
      "너무 긴 서식",
      (c) => {
        for (const x of c.clauses) x.text += "가".repeat(2000);
      },
      "너무 깁니다",
    ],
  ];
  it.each(broken)("서식을 저장하지 않는다: %s", (_, change, message) => {
    const content = copy();
    change(content);
    expect(() => parseContent("employment", content)).toThrow(message);
  });
  it.each([null, [], "text", {}, { clauses: [], fields: [] }, { clauses: [null], fields: [] }])(
    "서식 형식이 아니면 거부한다: %j",
    (input) => {
      expect(() => parseContent("employment", input)).toThrow();
    },
  );

  // 법정 항목을 비우고도 요청할 수 있는 서식은 만들 수 없다.
  it.each([
    ["월 임금", "임금 조항에는 금액 칸"],
    ["계약 시작일", "시작일 칸"],
  ])("법정 조항에서 %s을 빼거나 선택 칸으로 바꿀 수 없다", (name, message) => {
    const optional = copy();
    for (const f of optional.fields) if (f.name === name) f.required = false;
    expect(() => parseContent("employment", optional)).toThrow("비워 둘 수 없습니다");
    const removed = copy();
    removed.fields = removed.fields.filter((f) => f.name !== name);
    for (const c of removed.clauses) c.text = c.text.replaceAll(`{${name}}`, "별도 협의");
    expect(() => parseContent("employment", removed)).toThrow(message);
  });
  it("계약직은 종료일 칸이 있어야 하고 정규직 본문으로 바꿔 저장할 수 없다", () => {
    expect(() => parseContent("fixed-term", BUILTIN.employment)).toThrow("종료일 칸");
  });
  it.each(["__proto__", "constructor", "toString"])(
    "객체에 이미 있는 이름 %s은 칸 이름이 될 수 없다",
    (name) => {
      const content = copy();
      content.fields.push({ name, type: "text", required: false, value: "" });
      content.clauses[0].text += `{${name}}`;
      expect(() => parseContent("employment", content)).toThrow("칸 이름");
    },
  );

  it("선택 칸은 정해진 항목만 받는다", () => {
    const content = copy();
    const field: Field = {
      name: "근무 형태",
      type: "choice",
      required: true,
      value: "",
      options: ["사무실", "재택"],
    };
    content.fields.push(field);
    content.clauses[0].text += "{근무 형태}";
    const parsed = parseContent("employment", content);
    const fill = (value: string) => {
      const filled = syntheticContent({ "근무 형태": value });
      return parseFilled(parsed, filled).values["근무 형태"];
    };
    expect(fill("재택")).toBe("재택");
    expect(() => fill("해외")).toThrow("정해진 항목");
    for (const options of [undefined, ["하나"], ["같음", "같음"], ["가", " "]]) {
      const wrong = structuredClone(content);
      wrong.fields[wrong.fields.length - 1].options = options;
      expect(() => parseContent("employment", wrong)).toThrow("선택 항목");
    }
  });
});

describe("변동 칸 채우기", () => {
  it("빈 칸도 저장하고, 하나씩 비우면 그 칸만 빠진 것으로 알린다", () => {
    expect(missingFields(base, syntheticContent())).toEqual([]);
    for (const field of fillable(base)) {
      const filled = parseFilled(base, syntheticContent({ [field.name]: "  " }));
      expect(missingFields(base, filled)).toEqual(field.required ? [field.name] : []);
    }
    expect(missingFields(base, { ...syntheticContent(), confirmed: false })).toEqual([CONFIRM]);
    expect(missingFields(base, blankContent())).toContain("월 임금");
  });
  it.each([
    [{ "계약 시작일": "2026-02-30" }, "실제 날짜"],
    [{ "월 임금": "0" }, "1원 이상"],
    [{ "월 임금": "-1" }, "1원 이상"],
    [{ "월 임금": "3,000,000" }, "1원 이상"],
    [{ "월 임금": "1000000000001" }, "1조원"],
    [{ "근무 장소": "가".repeat(201) }, "200자"],
    [{ "근무 장소": "한 줄\n두 줄" }, "200자"],
    [{ "담당 업무": "가".repeat(2001) }, "2000자"],
    [{ "담당 업무": "값\0" }, "2000자"],
    [{ "직원 이름": "다른 사람" }, "지원하지 않는"],
    [{ 없는칸: "x" }, "지원하지 않는"],
    [{ "월 임금": 3000000 as never }, "입력하세요"],
  ])("틀린 값을 저장하지 않는다: %j", (patch, message) => {
    expect(() => parseFilled(base, syntheticContent(patch))).toThrow(message);
  });
  it("빠진 칸 이름이나 확인값 형식이 다르면 거부한다", () => {
    const { "근무 장소": _, ...values } = syntheticContent().values;
    expect(() => parseFilled(base, { values, confirmed: true })).toThrow();
    expect(() => parseFilled(base, { ...syntheticContent(), confirmed: "true" })).toThrow();
    expect(() => parseFilled(base, null)).toThrow();
  });
  it("계약직은 종료일이 필요하고 시작일보다 앞설 수 없다", () => {
    const content = BUILTIN["fixed-term"];
    const fill = (end: string) => parseFilled(content, syntheticContent({ "계약 종료일": end }));
    expect(missingFields(content, fill(""))).toEqual(["계약 종료일"]);
    expect(missingFields(content, fill("2027-10-31"))).toEqual([]);
    expect(() => fill("2026-10-31")).toThrow("계약 시작일보다");
  });
});

it("예전 계약은 항목과 값을 그대로 조항으로 옮기고 없던 문구를 더하지 않는다", () => {
  const old = readSnapshot(legacySnapshot() as never);
  const lines = read(old.content, { ...old.system, ...old.values }).split("\n");
  expect(lines).toContain("[3,000,000원]");
  expect(lines).toContain("[기간의 정함 없음]");
  expect(lines).toHaveLength(17);
  expect(lines).toContain("[2024년 1월 1일]");
  expect(lines.every((line) => /^\[.*\]$/.test(line))).toBe(true);
  // 예전에는 없던 직함만 채우면 이어서 쓸 수 있다.
  expect(missingFields(old.content, old)).toEqual(["회사 서명자 직함"]);
  const next = { ...old.values, "회사 서명자 직함": "대표이사" };
  expect(parseFilled(old.content, { values: next, confirmed: true }).values["월 임금"]).toBe(
    "3000000",
  );
  // 기간의 정함이 없던 계약에 임의의 글을 넣거나, 종료일이 있던 계약에 틀린 날짜를 넣을 수 없다.
  const patch =
    (from: typeof old, end: string, wage = "기본급") =>
    () =>
      parseFilled(from.content, {
        values: { ...next, "계약 종료일": end, "임금 구성·계산 방법": wage },
        confirmed: true,
      });
  expect(patch(old, "abc")).toThrow("정해진 항목");
  const fixed = readSnapshot(legacySnapshot({ endDate: "2027-10-31" }) as never);
  expect(fixed.values["계약 종료일"]).toBe("2027-10-31");
  expect(patch(fixed, "2026-10-31")).toThrow("앞설 수 없습니다");
  expect(patch(fixed, "2027-12-31", "가".repeat(2000))).not.toThrow();
  const open = readSnapshot(legacySnapshot({ endDate: "", monthlyWage: null }) as never);
  expect(missingFields(open.content, open)).toEqual(["회사 서명자 직함", "계약 종료일", "월 임금"]);
});

describe("문서 판", () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    "잘못된 기대 판 %s 거부",
    (number) => {
      expect(() => expectedRevision(number)).toThrow();
    },
  );
  it("최대 판도 조회/취소용 검증은 허용하고 새 판 생성만 제한한다", () => {
    expect(() => expectedRevision(2_147_483_647)).not.toThrow();
    expect(nextRevision(2_147_483_646)).toBe(2_147_483_647);
    expect(() => nextRevision(2_147_483_647)).toThrow("한도");
  });
});
