import { beforeEach, expect, it, vi } from "vitest";
import { AtsError } from "@/modules/ats";

const mocks = vi.hoisted(() => ({ session: vi.fn(), page: vi.fn() }));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("../../../session", () => ({ currentSession: mocks.session }));
vi.mock("@/modules/auth", async (load) => ({
  ...(await load<object>()),
  withSession: (_db: unknown, _session: unknown, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("@/modules/ats", async (load) => ({
  ...(await load<object>()),
  applicantPage: mocks.page,
}));

import { GET } from "./route";

const get = (query: string) => GET(new Request(`https://hr.test/api/ats/page?${query}`));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-29T00:00:00Z") });
  mocks.session.mockReset().mockResolvedValue({ userId: "u1" });
  mocks.page.mockReset().mockResolvedValue(Buffer.from([0xff, 0xd8]));
});

it("로그인하지 않았거나 비밀번호를 바꿔야 하는 사람은 조회하지 않고 거부한다", async () => {
  for (const session of [null, { userId: "u1", mustChangePassword: true }]) {
    mocks.session.mockResolvedValue(session);
    expect((await get("id=a&file=1&page=1")).status).toBe(401);
  }
  expect(mocks.page).not.toHaveBeenCalled();
});

it("거부 이유와 내부 오류를 알려 주지 않는다", async () => {
  for (const [error, status] of [
    [new AtsError("NOT_FOUND", "비밀 이유"), 404],
    [new Error("비밀 오류"), 503],
  ] as const) {
    mocks.page.mockRejectedValue(error);
    const response = await get("id=x&file=1&page=1");
    expect(response.status).toBe(status);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toContain("no-store");
  }
});

it("같은 파일은 10분 안에 한 번만 기록하고, 실패한 열람은 기록한 것으로 치지 않는다", async () => {
  const recorded = () => mocks.page.mock.lastCall?.[4];
  mocks.page.mockRejectedValueOnce(new Error("실패"));
  await get("id=b&file=1&page=1");
  const image = await get("id=b&file=1&page=1");
  expect(recorded()).toBe(true);
  expect(image.headers.get("content-type")).toBe("image/jpeg");
  expect(image.headers.get("cache-control")).toContain("no-store");
  await get("id=B&file=1&page=2");
  expect(recorded()).toBe(false);
  await get("id=b&file=2&page=1");
  expect(recorded()).toBe(true);
  mocks.session.mockResolvedValue({ userId: "u2" });
  await get("id=b&file=1&page=1");
  expect(recorded()).toBe(true);
  mocks.session.mockResolvedValue({ userId: "u1" });
  vi.advanceTimersByTime(10 * 60_000 + 1);
  await get("id=b&file=1&page=1");
  expect(recorded()).toBe(true);
});
