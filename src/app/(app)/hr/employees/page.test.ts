import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ employeeList: vi.fn() }));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/modules/auth", () => ({
  todayOf: async () => "2026-12-22",
  withSession: async (_db: unknown, _session: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({}),
}));
vi.mock("@/modules/core-hr", () => ({ employeeList: mocks.employeeList }));
vi.mock("../../shell", () => ({ loadShell: async () => ({ session: {}, hr: true }) }));

import EmployeesPage from "./page";

beforeEach(() => {
  mocks.employeeList.mockReset();
  mocks.employeeList.mockResolvedValue({ orgs: [], rows: [], total: 0, page: 1, hasMore: false });
});

test("검색은 정규화한 서버 조회값으로 표시하며 초기화에 기준일만 남긴다", async () => {
  const html = renderToStaticMarkup(
    await EmployeesPage({
      searchParams: Promise.resolve({
        date: "2026-12-01",
        q: "<script>시험</script>",
        status: "leave",
        page: "3",
      }),
    }),
  );
  expect(html).toContain('aria-label="적용된 조회 조건"');
  expect(html).toContain("&lt;script&gt;시험&lt;/script&gt;");
  expect(html).not.toContain("<script>시험</script>");
  expect(html).toContain("상태 휴직");
  expect(html).toContain('href="/hr/employees?date=2026-12-01"');
  expect(html).toContain("기준일 유지하고 조건 초기화");
  expect(mocks.employeeList).toHaveBeenCalledWith(
    {},
    expect.objectContaining({
      date: "2026-12-01",
      q: "<script>시험</script>",
      status: "leave",
      page: 3,
    }),
  );
});

test("기본 빈결과는 권한·기준일 안내를 제공하고 불필요한 초기화는 만들지 않는다", async () => {
  const html = renderToStaticMarkup(await EmployeesPage({ searchParams: Promise.resolve({}) }));
  expect(html).toContain("조회 가능한 조직 범위");
  expect(html).not.toContain("조건 초기화");
  expect(html).toContain('tabindex="0"');
  expect(html).toContain('aria-describedby="employee-table-note"');
});

test("허용되지 않은 상태·조직과 긴 검색어는 정규화 후 표시한다", async () => {
  const html = renderToStaticMarkup(
    await EmployeesPage({
      searchParams: Promise.resolve({ status: "secret", org: "bad", q: "가".repeat(110) }),
    }),
  );
  expect(mocks.employeeList).toHaveBeenCalledWith(
    {},
    expect.objectContaining({ status: undefined, orgId: undefined, q: "가".repeat(100) }),
  );
  expect(html).not.toContain("secret");
  expect(html).not.toContain("가".repeat(101));
});

test("잘못된 날짜는 사원 조회 전에 차단한다", async () => {
  const html = renderToStaticMarkup(
    await EmployeesPage({ searchParams: Promise.resolve({ date: "2026-02-30" }) }),
  );
  expect(html).toContain("조회 날짜 확인");
  expect(mocks.employeeList).not.toHaveBeenCalled();
});
