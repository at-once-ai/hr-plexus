import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "./client";
import { checkDb } from "./health";

// 테스트는 메모리 DB를 써서 개발 데이터에 영향을 주지 않는다.
const { client, db } = createDb();

beforeAll(() => client.waitReady);
afterAll(() => client.close());

describe("DB 연결", () => {
  it("PostgreSQL에 쿼리를 실행할 수 있다", async () => {
    const result = await checkDb(db);
    expect(result.ok).toBe(true);
    expect(result.version).toContain("PostgreSQL");
  });
});
