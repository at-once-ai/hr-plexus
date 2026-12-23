import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(() => ({})),
  todayOf: vi.fn(async () => "2026-11-13"),
  dataStartDate: vi.fn<() => Promise<string | null>>(async () => null),
  orgDisplayAsOf: vi.fn(),
  recordAudit: vi.fn(),
}));
vi.mock("@/db/client", () => ({ getDb: mocks.getDb }));
vi.mock("@/modules/auth", () => ({
  todayOf: mocks.todayOf,
  recordAudit: mocks.recordAudit,
  withSession: async (_db: unknown, _session: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({}),
}));
vi.mock("@/modules/core-hr", () => ({
  BEGINNING: "1900-01-01",
  dataStartDate: mocks.dataStartDate,
  orgDisplayAsOf: mocks.orgDisplayAsOf,
  getTenant: async () => ({ name: "시험회사" }),
  flattenOrgDisplay: (root: unknown) => [root],
}));
vi.mock("../session", () => ({ requireSession: async () => ({ email: "hr@sample.test" }) }));
vi.mock("./toolbar", () => ({ PrintToolbar: () => null }));

import OrgPrintPage from "./page";

const chart = (
  people:
    | { name: string; duty: string | null; concurrent: boolean; leader: boolean }[]
    | null = null,
) => ({
  id: "root",
  code: "ROOT",
  name: "시험회사",
  isRoot: true,
  kind: "regular",
  unit: null,
  headcount: 0,
  totalHeadcount: 50,
  people,
  children: [],
});

describe("조직도 기본/상세 출력 연결", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dataStartDate.mockResolvedValue(null);
    mocks.orgDisplayAsOf.mockResolvedValue({
      chart: chart(),
      canShowPeople: true,
      showPeople: false,
      peopleOrgIds: [],
    });
  });

  it.each(["2026-02-30", "2026-13-01", "0000-01-01", "bad"])(
    "잘못된 날짜 %s 는 DB 조회 전에 안내한다",
    async (date) => {
      const html = renderToStaticMarkup(
        await OrgPrintPage({ searchParams: Promise.resolve({ date }) }),
      );
      expect(html).toContain("실제 존재하는 날짜");
      expect(mocks.getDb).not.toHaveBeenCalled();
      expect(mocks.orgDisplayAsOf).not.toHaveBeenCalled();
      expect(mocks.recordAudit).not.toHaveBeenCalled();
    },
  );

  it.each(["0001-01-01", "1899-12-31"])("데이터 시작 전 %s 는 조회하지 않는다", async (date) => {
    const html = renderToStaticMarkup(
      await OrgPrintPage({ searchParams: Promise.resolve({ date }) }),
    );
    expect(html).toContain("조회할 데이터가 없습니다");
    expect(mocks.orgDisplayAsOf).not.toHaveBeenCalled();
  });

  it("이관 데이터 시작 전은 거부하고 시작일은 조회한다", async () => {
    mocks.dataStartDate.mockResolvedValue("2020-01-01");
    const html = renderToStaticMarkup(
      await OrgPrintPage({ searchParams: Promise.resolve({ date: "2019-12-31" }) }),
    );
    expect(html).toContain("2020-01-01");
    expect(mocks.orgDisplayAsOf).not.toHaveBeenCalled();
    await OrgPrintPage({ searchParams: Promise.resolve({ date: "2020-01-01" }) });
    expect(mocks.orgDisplayAsOf).toHaveBeenCalledWith(expect.anything(), "2020-01-01", false);
  });

  it("기본은 인원수를 표시하고 구성원 이름·휴직정보를 넣지 않는다", async () => {
    const html = renderToStaticMarkup(await OrgPrintPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("50명");
    expect(html).not.toContain("인원 비공개");
    expect(html).not.toContain("휴직");
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "view.org_chart_print",
        asOf: "2026-11-13",
        detail: expect.objectContaining({ view: "basic" }),
      }),
    );
  });

  it("허용된 상세버전의 이름·직책·겸직을 출력하고 복귀링크/감사에도 버전을 유지한다", async () => {
    mocks.orgDisplayAsOf.mockResolvedValueOnce({
      chart: chart([{ name: "합성 구성원", duty: "팀장", concurrent: true, leader: true }]),
      canShowPeople: true,
      showPeople: true,
    });
    const html = renderToStaticMarkup(
      await OrgPrintPage({ searchParams: Promise.resolve({ view: "people" }) }),
    );
    expect(html).toContain("합성 구성원");
    expect(html).toContain("팀장");
    expect(html).toContain("겸직");
    expect(html).toContain("view=people");
    expect(mocks.orgDisplayAsOf).toHaveBeenCalledWith(expect.anything(), "2026-11-13", true);
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ detail: expect.objectContaining({ view: "people" }) }),
    );
  });

  it("상세권한 없는 URL 변조는 서버 기본결과만 출력하며 상세선택지도 숨긴다", async () => {
    mocks.orgDisplayAsOf.mockResolvedValueOnce({
      chart: chart(),
      canShowPeople: false,
      showPeople: false,
    });
    const html = renderToStaticMarkup(
      await OrgPrintPage({ searchParams: Promise.resolve({ view: "people" }) }),
    );
    expect(html).toContain("상세 조직도를 볼 권한이 없어");
    expect(html).not.toContain('<option value="people"');
    expect(html).toContain("50명");
    expect(html).toContain("view=basic");
  });

  it("기존 인원수 숨김 선택을 SVG에 반영한다", async () => {
    const html = renderToStaticMarkup(
      await OrgPrintPage({ searchParams: Promise.resolve({ count: "off" }) }),
    );
    expect(html).not.toContain("50명");
  });
});
