import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(() => ({})),
  todayOf: vi.fn(async () => "2026-11-13"),
  dataStartDate: vi.fn<() => Promise<string | null>>(async () => null),
  orgChartAsOf: vi.fn(),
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
  orgChartAsOf: mocks.orgChartAsOf,
  getTenant: async () => ({ name: "시험회사" }),
  flattenOrgChart: (root: unknown) => [root],
  orgPath: () => [],
}));
vi.mock("../session", () => ({ requireSession: async () => ({ email: "hr@sample.test" }) }));
vi.mock("./toolbar", () => ({ PrintToolbar: () => null }));

import OrgPrintPage from "./page";

describe("조직도 출력 페이지 연결", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dataStartDate.mockResolvedValue(null);
    mocks.orgChartAsOf.mockResolvedValue({
      id: "root",
      name: "시험회사",
      isRoot: true,
      leaders: [],
      totalHeadcount: 50,
      leaveCount: 2,
      limited: false,
      children: [],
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
      expect(mocks.orgChartAsOf).not.toHaveBeenCalled();
      expect(mocks.recordAudit).not.toHaveBeenCalled();
    },
  );

  it.each(["0001-01-01", "1899-12-31"])(
    "데이터 시작 전 %s 는 조직도를 조회하지 않는다",
    async (date) => {
      const html = renderToStaticMarkup(
        await OrgPrintPage({ searchParams: Promise.resolve({ date }) }),
      );
      expect(html).toContain("조회할 데이터가 없습니다");
      expect(html).toContain("1900-01-01");
      expect(mocks.orgChartAsOf).not.toHaveBeenCalled();
    },
  );

  it("이관 데이터 시작 전은 거부하고 시작일은 조회한다", async () => {
    mocks.dataStartDate.mockResolvedValue("2020-01-01");
    const html = renderToStaticMarkup(
      await OrgPrintPage({ searchParams: Promise.resolve({ date: "2019-12-31" }) }),
    );
    expect(html).toContain("2020-01-01");
    expect(mocks.orgChartAsOf).not.toHaveBeenCalled();
    await OrgPrintPage({ searchParams: Promise.resolve({ date: "2020-01-01" }) });
    expect(mocks.orgChartAsOf).toHaveBeenCalledWith(expect.anything(), "2020-01-01");
  });

  it.each([true, false])("권한 범위 제한 %s 를 실제 SVG에 반영한다", async (limited) => {
    mocks.orgChartAsOf.mockResolvedValueOnce({
      id: "root",
      name: "시험회사",
      isRoot: true,
      leaders: [],
      totalHeadcount: 50,
      leaveCount: 2,
      limited,
      children: [],
    });
    const html = renderToStaticMarkup(await OrgPrintPage({ searchParams: Promise.resolve({}) }));
    expect(html.includes("인원 비공개")).toBe(limited);
    expect(html.includes("50명")).toBe(!limited);
    expect(html.includes("휴직 2")).toBe(!limited);
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "view.org_chart_print",
        asOf: "2026-11-13",
      }),
    );
  });

  it("부모·자식의 권한 범위가 달라도 각 조직의 인원을 따로 숨긴다", async () => {
    const child = (id: string, totalHeadcount: number, limited: boolean) => ({
      id,
      name: id,
      isRoot: false,
      leaders: [],
      totalHeadcount,
      leaveCount: 0,
      limited,
      children: [],
    });
    mocks.orgChartAsOf.mockResolvedValueOnce({
      id: "root",
      name: "시험회사",
      isRoot: true,
      leaders: [],
      totalHeadcount: 99,
      leaveCount: 2,
      limited: true,
      children: [child("범위 안 팀", 7, false), child("범위 밖 팀", 22, true)],
    });
    const html = renderToStaticMarkup(await OrgPrintPage({ searchParams: Promise.resolve({}) }));
    expect(html.match(/>인원 비공개</g)).toHaveLength(2);
    expect(html).toContain("7명");
    expect(html).not.toContain("99명");
    expect(html).not.toContain("22명");
    expect(html).not.toContain("휴직 2");
  });
});
