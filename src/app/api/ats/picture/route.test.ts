import { beforeEach, expect, it, vi } from "vitest";
import { AtsError } from "@/modules/ats";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  brand: vi.fn(),
  cover: vi.fn(),
  normalize: vi.fn(),
  addPhoto: vi.fn(),
  setCover: vi.fn(),
  setLogo: vi.fn(),
  view: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("../../../session", () => ({ currentSession: mocks.session }));
vi.mock("@/modules/auth", async (load) => ({
  ...(await load<object>()),
  withSession: (_db: unknown, _session: unknown, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("@/modules/ats", async (load) => ({
  ...(await load<object>()),
  requireBrandEditor: mocks.brand,
  requireCoverEditor: mocks.cover,
  normalizePicture: mocks.normalize,
  addPhoto: mocks.addPhoto,
  setCover: mocks.setCover,
  setLogo: mocks.setLogo,
  viewPicture: mocks.view,
}));

import { picture } from "./reply";
import { GET, POST } from "./route";

const URL_ = "https://hr.test/api/ats/picture";
function post(headers: Record<string, string> = {}, size = 10) {
  const body = new FormData();
  body.set("file", new File([new Uint8Array(size)], "a.jpg", { type: "image/jpeg" }));
  return POST(
    new Request(URL_, {
      method: "POST",
      body,
      headers: {
        origin: "https://hr.test",
        "content-length": String(size + 200),
        "x-ats-kind": "cover",
        "x-ats-id": "p1",
        "x-ats-version": "3",
        ...headers,
      },
    }),
  );
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.session.mockResolvedValue({ userId: "u1" });
  mocks.normalize.mockResolvedValue(Buffer.from([1]));
});

it("로그인, 출처, 종류, 권한을 본문보다 먼저 확인한다", async () => {
  expect((await post({ origin: "https://evil.test" })).status).toBe(403);
  expect((await post({ "x-ats-kind": "other" })).status).toBe(400);
  expect((await post({ "x-ats-version": "-1" })).status).toBe(400);
  mocks.session.mockResolvedValue(null);
  expect((await post()).status).toBe(401);
  expect((await GET(new Request(`${URL_}?kind=logo`))).status).toBe(401);
  mocks.session.mockResolvedValue({ userId: "u1" });
  mocks.cover.mockRejectedValue(new AtsError("NOT_FOUND", "없음"));
  expect((await post()).status).toBe(404);
  expect(mocks.normalize).not.toHaveBeenCalled();
});

it("5MB를 넘는 요청은 사진을 풀지 않고 거부한다", async () => {
  expect((await post({ "content-length": String(6 * 1024 * 1024) })).status).toBe(413);
  expect(mocks.normalize).not.toHaveBeenCalled();
});

it("새로 저장한 그림을 종류에 맞는 곳에 넣고, 내부 오류는 알려 주지 않는다", async () => {
  expect((await post()).status).toBe(200);
  expect(mocks.setCover).toHaveBeenCalledWith({}, "p1", 3, { image: Buffer.from([1]) });
  expect((await post({ "x-ats-kind": "logo" })).status).toBe(200);
  expect(mocks.setLogo).toHaveBeenCalledWith({}, 3, Buffer.from([1]));
  expect((await post({ "x-ats-kind": "photo", "x-ats-section": "space" })).status).toBe(200);
  expect(mocks.addPhoto).toHaveBeenCalledWith({}, "p1", 3, {
    section: "space",
    image: Buffer.from([1]),
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.setCover.mockRejectedValue(new Error("비밀 오류"));
  const failed = await post();
  expect(failed.status).toBe(500);
  expect(await failed.text()).not.toContain("비밀");
  expect(JSON.stringify(log.mock.calls)).not.toContain("비밀");
  log.mockRestore();
});

it("그림은 형식을 고정해 보내고, 없거나 볼 수 없으면 404다", async () => {
  mocks.view.mockResolvedValue(Buffer.from([1, 2]));
  const image = await GET(new Request(`${URL_}?kind=logo`));
  expect(image.headers.get("content-type")).toBe("image/png");
  expect(image.headers.get("x-content-type-options")).toBe("nosniff");
  // 로그인한 사람의 미리 보기 그림은 다른 사이트에서 쓸 수 없고, 공개한 그림만 쓸 수 있다.
  expect(image.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  const open = picture("photo", Buffer.from([1]), true);
  expect(open.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  expect(open.headers.get("content-type")).toBe("image/jpeg");
  mocks.view.mockResolvedValue(null);
  expect((await GET(new Request(`${URL_}?kind=cover&id=x`))).status).toBe(404);
  mocks.view.mockRejectedValue(new Error("비밀"));
  expect((await GET(new Request(`${URL_}?kind=cover&id=x`))).status).toBe(503);
});
