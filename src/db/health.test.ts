import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/test/db";
import { checkDb } from "./health";

let testDb: Awaited<ReturnType<typeof createTestDb>>;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

describe("DB 연결", () => {
  it("PostgreSQL에 쿼리를 실행할 수 있다", async () => {
    const result = await checkDb(testDb.db);
    expect(result.ok).toBe(true);
    expect(result.version).toContain("PostgreSQL");
  });
});
