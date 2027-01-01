import sharp from "sharp";
import { expect, it } from "vitest";
import { BENEFITS, DEFAULT_FORM, NO_CRITERIA, SECTION_KEYS } from "@/modules/ats/labels";
import { GET } from "./api/careers/icon/route";
import { BENEFIT_ICONS } from "./benefit-icons";
import { type PortalPosting, portalHtml } from "./portal-html";

const bad = `<script>alert(1)</script>"'&<img src=x onerror=y>`;
const posting = (over: Partial<PortalPosting> = {}): PortalPosting => ({
  company: "가상회사",
  color: "#ffe066",
  logo: "/api/careers/picture?kind=logo&slug=co&v=1",
  cover: null,
  path: "/careers/co/p1",
  flow: ["서류 검토", "1차 면접", "2차 면접", "처우 협의", "최종 합격"],
  content: {
    title: "영업 담당자",
    tagline: "",
    employmentType: "regular",
    headcount: 2,
    workLocation: "서울",
    summary: "첫 줄\n둘째 줄",
    responsibilities: ["상담"],
    requirements: [],
    preferred: [],
    conditions: "연봉 4,000만원",
    process: "",
    closesOn: null,
    form: DEFAULT_FORM,
    sections: SECTION_KEYS,
    teamIntro: "",
    spaceIntro: "",
    criteria: NO_CRITERIA,
  },
  sections: [
    {
      key: "benefits",
      text: "",
      benefits: [{ icon: "meal", name: "식대·점심", detail: "점심 제공" }],
      photos: [],
    },
    {
      key: "space",
      text: "조용한 사무실",
      benefits: [],
      photos: [
        { section: "space", caption: "회의실", src: "/api/careers/picture?kind=photo&id=1" },
      ],
    },
  ],
  ...over,
});

it("잡포털이 막을 수 있는 태그를 쓰지 않고 그림과 지원 주소는 전체 주소로 적는다", () => {
  const html = portalHtml(posting(), "https://hr.test");
  const tags = new Set([...html.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]));
  for (const tag of ["script", "style", "svg", "iframe", "form", "link"]) {
    expect(tags.has(tag), tag).toBe(false);
  }
  expect(html).not.toMatch(/\sclass=|\son[a-z]+=/);
  const urls = [...html.matchAll(/(?:src|href)="([^"]*)"/g)].map((m) => m[1]);
  expect(urls).toHaveLength(4);
  for (const url of urls) expect(url.startsWith("https://hr.test/")).toBe(true);
  expect(html).toContain("첫 줄<br>둘째 줄");
  // 밝은 회사 색 위의 글자는 검은색이다.
  expect(html).toContain("background-color:#ffe066;color:#000000;");
  expect(html.match(/<tr>/g)?.length).toBe(html.match(/<\/tr>/g)?.length);
});

it("정한 조건만 윗부분에 보인다", () => {
  const base = posting();
  expect(portalHtml(base, "https://hr.test")).not.toContain("학력");
  const criteria = {
    career: "experienced",
    min: 3,
    max: null,
    degree: "any",
    expected: false,
  } as const;
  const html = portalHtml({ ...base, content: { ...base.content, criteria } }, "https://hr.test");
  expect(html).toContain("<strong>3년 이상</strong>");
  expect(html).toContain("<strong>무관</strong>");
});

it("공고에 적은 글은 태그로 해석되지 않는다", () => {
  const base = posting();
  const html = portalHtml(
    posting({
      company: bad,
      flow: [bad],
      content: {
        ...base.content,
        title: bad,
        tagline: bad,
        workLocation: bad,
        summary: bad,
        responsibilities: [bad],
        requirements: [bad],
        preferred: [bad],
        conditions: bad,
        process: bad,
      },
      sections: [
        {
          key: "benefits",
          text: bad,
          benefits: [{ icon: "custom", name: bad, detail: bad }],
          photos: [],
        },
        {
          key: "space",
          text: bad,
          benefits: [],
          photos: [{ section: "space", caption: bad, src: "/x" }],
        },
      ],
    }),
    "https://hr.test",
  );
  expect(html).not.toContain("<script");
  expect(html).not.toContain("<img src=x");
  expect(html.match(/&lt;script&gt;/g)?.length).toBeGreaterThan(15);
});

it("복지 아이콘은 모두 그려지고 다른 사이트에서 불러올 수 있다", async () => {
  expect(Object.keys(BENEFITS)).toHaveLength(60);
  const seen = new Set<string>();
  for (const name of Object.keys(BENEFIT_ICONS)) {
    const reply = await GET(new Request(`https://hr.test/api/careers/icon?name=${name}`));
    expect(reply.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    const image = Buffer.from(await reply.arrayBuffer());
    const { channels } = await sharp(image).stats();
    expect(channels[3].max, name).toBeGreaterThan(200);
    seen.add(image.toString("base64"));
  }
  expect(seen.size).toBe(61);
  for (const name of ["", "toString", "../x"]) {
    const reply = await GET(
      new Request(`https://hr.test/api/careers/icon?name=${encodeURIComponent(name)}`),
    );
    expect(reply.status).toBe(404);
  }
});
