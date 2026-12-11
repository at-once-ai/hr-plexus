import { afterAll, beforeAll, expect, test } from "vitest";
import { getSession, login, logout } from "@/modules/auth";
import { PASSWORD, setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { subscribeForTest } from "@/test/subscription-fixture";
import { validateHelpdeskSession, withHelpdeskSession } from "./session";

let db: Awaited<ReturnType<typeof createTestDb>>["db"],
  client: Awaited<ReturnType<typeof createTestDb>>["client"];
beforeAll(async () => {
  ({ db, client } = await createTestDb());
});
afterAll(async () => {
  await client?.close();
});
async function fixture() {
  const c = await setupAuthCompany(db);
  await subscribeForTest(db, c.tenantId, ["hr_ops"]);
  const signed = await login(db, { email: c.email("a1"), password: PASSWORD });
  const session = await getSession(db, signed.token);
  if (!session) throw new Error("합성 세션 누락");
  return { c, signed, session };
}
test("정상 세션은 통과하고 미리 인증했어도 로그아웃 완료 뒤에는 업무를 실행하지 않는다", async () => {
  const f = await fixture();
  expect(await withHelpdeskSession(db, f.signed.token, async () => true)).toBe(true);
  await logout(db, f.signed.token);
  await expect(f.c.as("a1", (tx) => validateHelpdeskSession(tx, f.session))).rejects.toMatchObject({
    code: "LOGIN_FAILED",
  });
  await expect(withHelpdeskSession(db, f.signed.token, async () => true)).rejects.toMatchObject({
    code: "LOGIN_FAILED",
  });
});
test("잠금 뒤 현재 시각으로 유휴/절대 만료와 세션/배우 불일치를 재검사한다", async () => {
  const f = await fixture();
  for (const future of [31 * 60_000, 13 * 3600_000])
    await expect(
      f.c.as("a1", (tx) =>
        validateHelpdeskSession(tx, f.session, () => new Date(Date.now() + future)),
      ),
    ).rejects.toMatchObject({ code: "LOGIN_FAILED" });
  await expect(
    f.c.as("hrAll", (tx) => validateHelpdeskSession(tx, f.session)),
  ).rejects.toMatchObject({ code: "LOGIN_FAILED" });
});
