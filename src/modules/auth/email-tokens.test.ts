import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PASSWORD, setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import {
  consumeEmailToken,
  createInvitedUser,
  login,
  prepareAccountEmail,
  requestPasswordReset,
  withContext,
} from ".";
import { auditLogs, emailTokens, sessions, users } from "./schema";

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

describe("1-6 이메일 초대·비밀번호 재설정", () => {
  it("초대 링크는 해시만 저장하고 한 번만 비밀번호를 설정한다", async () => {
    const company = await setupAuthCompany(testDb.db);
    const invited = await company.as("admin", (tx) =>
      createInvitedUser(tx, { email: company.email("invite"), employeeId: company.people.m1 }),
    );
    const [stored] = await testDb.db
      .select()
      .from(emailTokens)
      .where(eq(emailTokens.userId, invited.userId));
    expect(stored.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.tokenHash).not.toBe(invited.token);
    expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBe(24 * 60 * 60_000);

    await consumeEmailToken(testDb.db, {
      token: invited.token,
      purpose: "invite",
      password: "invite-password-77",
    });
    await expect(
      consumeEmailToken(testDb.db, {
        token: invited.token,
        purpose: "invite",
        password: "invite-password-88",
      }),
    ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
    const { session } = await login(testDb.db, {
      email: invited.email,
      password: "invite-password-77",
    });
    expect(session.mustChangePassword).toBe(false);
    const logs = await testDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.targetId, invited.userId));
    expect(JSON.stringify(logs)).not.toContain(invited.token);
  });

  it("초대 재발급은 옛 링크를 무효화한다", async () => {
    const company = await setupAuthCompany(testDb.db);
    const invited = await company.as("admin", (tx) =>
      createInvitedUser(tx, { email: company.email("resend") }),
    );
    const resent = await company.as("admin", (tx) =>
      prepareAccountEmail(tx, invited.userId, "invite"),
    );
    await expect(
      consumeEmailToken(testDb.db, {
        token: invited.token,
        purpose: "invite",
        password: "invite-password-77",
      }),
    ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
    await consumeEmailToken(testDb.db, {
      token: resent.token,
      purpose: "invite",
      password: "invite-password-77",
    });
  });

  it("초대/재설정 중 하나로 비밀번호를 설정하면 다른 목적의 링크도 무효화한다", async () => {
    const company = await setupAuthCompany(testDb.db);
    const invited = await company.as("admin", (tx) =>
      createInvitedUser(tx, { email: company.email("cross-purpose") }),
    );
    const reset = await company.as("admin", (tx) =>
      prepareAccountEmail(tx, invited.userId, "reset"),
    );
    const concurrentInvite = randomBytes(32).toString("base64url");
    const now = new Date();
    await withContext(testDb.db, company.tenantId, { kind: "system" }, (tx) =>
      tx.insert(emailTokens).values({
        tenantId: company.tenantId,
        userId: invited.userId,
        purpose: "invite",
        tokenHash: createHash("sha256").update(concurrentInvite).digest("hex"),
        createdAt: now,
        expiresAt: new Date(now.getTime() + 24 * 60 * 60_000),
      }),
    );
    await expect(
      consumeEmailToken(testDb.db, {
        token: invited.token,
        purpose: "invite",
        password: "invite-password-77",
      }),
    ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
    await consumeEmailToken(testDb.db, {
      token: reset.token,
      purpose: "reset",
      password: "reset-password-77",
    });
    await expect(
      consumeEmailToken(testDb.db, {
        token: concurrentInvite,
        purpose: "invite",
        password: "invite-password-77",
      }),
    ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
    await expect(
      consumeEmailToken(testDb.db, {
        token: reset.token,
        purpose: "reset",
        password: "reset-password-88",
      }),
    ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
  });

  it("비밀번호 재설정 응답은 계정 존재 여부를 드러내지 않고 완료 시 기존 세션을 끝낸다", async () => {
    const company = await setupAuthCompany(testDb.db);
    const active = await login(testDb.db, {
      email: company.email("a1"),
      password: PASSWORD,
    });
    let resetToken = "";
    const sender = async (message: { text: string }) => {
      const line = message.text.split("\n").find((part) => part.startsWith("http"));
      if (!line) throw new Error("메일 링크 없음");
      resetToken = new URLSearchParams(new URL(line).hash.slice(1)).get("token") ?? "";
      return "mocked" as const;
    };
    await requestPasswordReset(testDb.db, company.email("a1"), sender);
    expect(resetToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await requestPasswordReset(testDb.db, "missing@example.test", sender);
    expect(
      await testDb.db.select().from(sessions).where(eq(sessions.id, active.session.sessionId)),
    ).toHaveLength(1);

    await consumeEmailToken(testDb.db, {
      token: resetToken,
      purpose: "reset",
      password: "reset-password-77",
    });
    const [oldSession] = await testDb.db
      .select()
      .from(sessions)
      .where(eq(sessions.id, active.session.sessionId));
    expect(oldSession.endedAt).not.toBeNull();
    await expect(
      login(testDb.db, { email: company.email("a1"), password: PASSWORD }),
    ).rejects.toMatchObject({
      code: "LOGIN_FAILED",
    });
    await expect(
      login(testDb.db, { email: company.email("a1"), password: "reset-password-77" }),
    ).resolves.toBeDefined();
  });

  it("만료 토큰과 목적이 다른 토큰은 거부한다", async () => {
    const company = await setupAuthCompany(testDb.db);
    const invited = await company.as("admin", (tx) =>
      createInvitedUser(tx, { email: company.email("expired") }),
    );
    const wrongPurpose = await company.as("admin", (tx) =>
      prepareAccountEmail(tx, invited.userId, "invite"),
    );
    await expect(
      consumeEmailToken(testDb.db, {
        token: wrongPurpose.token,
        purpose: "reset",
        password: "invite-password-77",
      }),
    ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
    await expect(
      consumeEmailToken(
        testDb.db,
        { token: wrongPurpose.token, purpose: "invite", password: "invite-password-77" },
        { now: new Date(Date.now() + 24 * 60 * 60_000 + 1) },
      ),
    ).rejects.toMatchObject({ code: "INVALID_EMAIL_TOKEN" });
    const [user] = await testDb.db.select().from(users).where(eq(users.id, invited.userId));
    expect(user.mustChangePassword).toBe(true);
  });
});
