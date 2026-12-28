import { beforeEach, describe, expect, test, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  session: vi.fn(),
  withSession: vi.fn(),
  list: vi.fn(),
}));

vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("../../../session", () => ({
  currentSession: stubs.session,
}));
vi.mock("@/modules/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth")>()),
  withSession: stubs.withSession,
}));
vi.mock("@/modules/support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/support")>()),
  listPublishedAnnouncements: stubs.list,
}));

import { AuthError } from "@/modules/auth";
import { GET } from "./route";

describe("GET /api/support/announcements (1-9 S3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubs.withSession.mockImplementation(async (_db, _session, fn) => fn({}));
  });

  test("미로그인 또는 비활성·만료 세션은 401과 비저장 헤더로 차단한다", async () => {
    stubs.session.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  test("임시 비밀번호 변경 필요 계정은 403으로 차단한다", async () => {
    stubs.session.mockResolvedValue({
      sessionId: "s1",
      tenantId: "t1",
      userId: "u1",
      email: "user@example.com",
      mustChangePassword: true,
    });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(stubs.withSession).not.toHaveBeenCalled();
  });

  test("활성 세션은 게시 공지 최소 필드만 반환한다", async () => {
    stubs.session.mockResolvedValue({
      sessionId: "s1",
      tenantId: "t1",
      userId: "u1",
      email: "user@example.com",
      mustChangePassword: false,
    });
    stubs.list.mockResolvedValue([
      {
        id: "00000000-0000-4000-8000-000000000001",
        kind: "maintenance",
        title: "점검 안내",
        body: "점검 예정입니다.",
        maintenanceStart: new Date("2026-12-30T01:00:00Z"),
        maintenanceEnd: new Date("2026-12-30T02:00:00Z"),
        publishedAt: new Date("2026-12-28T09:00:00Z"),
      },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const json = await res.json();
    expect(json).toEqual({
      announcements: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          kind: "maintenance",
          title: "점검 안내",
          body: "점검 예정입니다.",
          maintenanceStart: "2026-12-30T01:00:00.000Z",
          maintenanceEnd: "2026-12-30T02:00:00.000Z",
          publishedAt: "2026-12-28T09:00:00.000Z",
        },
      ],
    });
  });

  test("내부 DB 오류는 상세 문자열을 응답에 노출하지 않고 503을 반환한다", async () => {
    stubs.session.mockResolvedValue({
      sessionId: "s1",
      tenantId: "t1",
      userId: "u1",
      email: "user@example.com",
      mustChangePassword: false,
    });
    stubs.withSession.mockRejectedValueOnce(new Error("relation operator_announcements secret"));
    const res = await GET();
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain("operator_announcements");
    expect(text).not.toContain("secret");

    stubs.withSession.mockRejectedValueOnce(new AuthError("DENIED", "권한이 없습니다."));
    const authRes = await GET();
    expect(authRes.status).toBe(403);

    stubs.session.mockRejectedValueOnce(new Error("db connection lost secret-host"));
    const sessionErrRes = await GET();
    expect(sessionErrRes.status).toBe(503);
    expect(sessionErrRes.headers.get("cache-control")).toBe("private, no-store");
    expect(await sessionErrRes.text()).not.toContain("secret-host");
  });
});
