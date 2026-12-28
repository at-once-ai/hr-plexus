import { describe, expect, it, vi } from "vitest";

// 검증 시나리오 14 (docs/phase0-security-plan.md, PRD 14.4-13)

const checkDb = vi.fn();
vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: () => ({}),
}));
vi.mock("@/db/health", () => ({ checkDb: (...args: unknown[]) => checkDb(...args) }));

describe("마. 파일·오류", () => {
  it("서버 내부 오류가 나도 응답에는 내부 오류 내용이 없다(`/api/health` 포함)", async () => {
    checkDb.mockRejectedValueOnce(
      new Error('relation "secret_table" does not exist at C:\\app\\src\\db\\client.ts:12'),
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { GET } = await import("./route");
    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ app: "ok", db: { ok: false } });
    expect(text).not.toContain("secret_table");
    expect(text).not.toContain("client.ts");
    // 내부 내용은 서버 로그에만 남는다
    expect(String(logged.mock.calls[0]?.[1])).toContain("secret_table");
    logged.mockRestore();

    // 정상일 때도 DB 종류·버전 같은 내부 정보는 담지 않고 캐시를 끈다
    checkDb.mockResolvedValueOnce({ ok: true, version: "PostgreSQL 18.6" });
    const okResponse = await GET();
    expect(okResponse.status).toBe(200);
    expect(okResponse.headers.get("cache-control")).toBe("no-store");
    const ok = await okResponse.text();
    expect(JSON.parse(ok)).toEqual({ app: "ok", db: { ok: true } });
    expect(ok).not.toContain("PostgreSQL");
  });
});
