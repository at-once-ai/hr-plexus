import { spawnSync } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EnvError, loadEnv } from "@/config/env";
import { AuthError, login, withContext } from "@/modules/auth";
import {
  hashPassword,
  PASSWORD_TOO_LONG,
  passwordProblem,
  verifyPassword,
} from "@/modules/auth/password";
import { users } from "@/modules/auth/schema";
import { PASSWORD, setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { findForbidden } from "./forbidden-code";

// 검증 시나리오 (docs/phase0-security2-plan.md, PRD 14.4-13)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());
afterEach(() => {
  vi.unstubAllEnvs();
});

const SYSTEM = { kind: "system" } as const;
const run = (command: string, env: Record<string, string> = {}) =>
  spawnSync(command, { encoding: "utf8", shell: true, env: { ...process.env, ...env } });

describe("가. 비밀값·환경변수", () => {
  it("코드·설정 파일에 API 키 형식, 비밀번호가 든 DB 접속 주소, 개인키가 있으면 코드 검사가 실패한다", () => {
    // 이 파일 자체가 검사에 걸리지 않도록 조각으로 만든다
    const samples = [
      `const key = "${["sk", "ant", "a".repeat(30)].join("-")}";`,
      `const aws = "${"AKIA"}${"ABCDEFGHIJKLMNOP"}";`,
      `const url = "${"postgres"}://hr:${"s3cret"}@db.example.com/hr";`,
      `${"-----BEGIN"} RSA PRIVATE KEY-----`,
      `const t = "${"ghp"}_${"x".repeat(36)}";`,
    ];
    for (const line of samples) expect(findForbidden("src/x.ts", line), line).toHaveLength(1);
    // env.ts 밖에서 환경변수를 읽으면 실패하고, env.ts 안에서는 된다
    const read = `const dir = ${"process"}.env.PGLITE_DATA_DIR;`;
    expect(findForbidden("src/db/client.ts", read)).toHaveLength(1);
    expect(findForbidden("src/config/env.ts", read)).toEqual([]);
    // 비밀번호 없는 주소, 환경변수 이름은 괜찮다
    expect(findForbidden("src/x.ts", 'const u = "postgres://db.example.com/hr";')).toEqual([]);
    // 지금 저장소 전체 검사가 통과한다
    expect(run("npx tsx scripts/security-check.mts").status).toBe(0);
  });

  it("운영 모드에서 DB 위치 환경변수가 없으면 앱이 시작하지 않고, 오류에는 변수 이름만 나오고 다른 환경변수 값은 나오지 않는다", () => {
    const secret = "very-secret-value-123";
    const error = (() => {
      try {
        loadEnv({ NODE_ENV: "production", SOME_API_KEY: secret, BCRYPT_COST: "4" });
      } catch (e) {
        return e as EnvError;
      }
    })();
    expect(error).toBeInstanceOf(EnvError);
    expect(error?.message).toContain("PGLITE_DATA_DIR");
    expect(error?.message).not.toContain(secret);
    // 접속 주소에 든 비밀번호도 오류에 나오지 않는다(잘못된 스킴·원격 TLS 비활성화 포함)
    const withBadUrl = (() => {
      try {
        loadEnv({
          NODE_ENV: "production",
          DATABASE_URL: ["mysql://hr:", secret, "@db/hr"].join(""),
        });
      } catch (e) {
        return (e as Error).message;
      }
    })();
    expect(withBadUrl).toContain("DATABASE_URL");
    expect(withBadUrl).not.toContain(secret);
    const withRemoteNoTls = (() => {
      try {
        loadEnv({
          NODE_ENV: "production",
          DATABASE_URL: ["postgres://hr:", secret, "@db/hr"].join(""),
          DATABASE_SSL_MODE: "disable",
        });
      } catch (e) {
        return (e as Error).message;
      }
    })();
    expect(withRemoteNoTls).toContain("DATABASE_SSL_MODE");
    expect(withRemoteNoTls).not.toContain(secret);
    // 운영에서는 비용을 낮출 수 없고, 위치를 주면 시작한다
    expect(
      loadEnv({ NODE_ENV: "production", PGLITE_DATA_DIR: "/srv/hr", BCRYPT_COST: "4" }),
    ).toEqual({ production: true, pgliteDataDir: "/srv/hr", postgres: null, bcryptCost: 12 });
    // 개발 PC는 기본 위치를 쓴다
    expect(loadEnv({ NODE_ENV: "development" }).pgliteDataDir).toBe("./.data/pglite");
  });

  it("`.env`, `.env.local`은 깃이 무시하고, `.env.example`은 올라가며 값이 비어 있다", () => {
    for (const name of [".env", ".env.local", ".env.production"]) {
      expect(run(`git check-ignore -q ${name}`).status, name).toBe(0);
    }
    expect(run("git check-ignore -q .env.example").status).toBe(1);
    const lines = readFileSync(".env.example", "utf8")
      .split("\n")
      .filter((l) => l.trim() && !l.startsWith("#"));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/^[A-Z_]+=$/);
  });

  it("운영 모드에서는 샘플 회사 생성 명령이 실행되지 않는다", () => {
    const result = run("npx tsx scripts/db-seed.mts empty", {
      NODE_ENV: "production",
      PGLITE_DATA_DIR: "./.data/should-not-be-created",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("운영 모드에서는 샘플 회사를 만들 수 없습니다.");
  });
});

describe("나. 비밀번호", () => {
  it("새 비밀번호는 bcrypt(비용 12)로 저장되고, 같은 비밀번호도 사람마다 다른 해시가 된다", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PGLITE_DATA_DIR", "./.data/unused");
    const a = await hashPassword(PASSWORD);
    const b = await hashPassword(PASSWORD);
    expect(a).toMatch(/^\$2b\$12\$/);
    expect(b).toMatch(/^\$2b\$12\$/);
    expect(a).not.toBe(b); // 솔트가 다르다
    expect(a).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, a)).toBe(true);
    expect(await verifyPassword("다른-비밀번호-1", a)).toBe(false);
  });

  it("72바이트를 넘는 비밀번호(영문 73자, 한글 25자)는 거부된다", async () => {
    expect(passwordProblem(`a1${"b".repeat(71)}`)).toBe(PASSWORD_TOO_LONG); // 영문·숫자 73자
    expect(passwordProblem(`a1${"b".repeat(70)}`)).toBeNull(); // 72자
    expect(passwordProblem(`a1${"가".repeat(24)}`)).toBe(PASSWORD_TOO_LONG); // 2 + 72바이트
    expect(passwordProblem(`a1${"가".repeat(23)}`)).toBeNull(); // 71바이트
    expect(PASSWORD_TOO_LONG).toBe(
      "비밀번호는 72바이트(영문·숫자 72자, 한글 24자)까지 입력할 수 있습니다.",
    );
    // 로그인도 해시 계산 전에 거부한다
    const c = await setupAuthCompany(testDb.db);
    const error = await login(testDb.db, { email: c.email("a1"), password: "가".repeat(25) }).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(AuthError);
    expect(error.code).toBe("INPUT_TOO_LONG");
  });

  it("기존 scrypt로 저장된 계정은 로그인에 성공하면 bcrypt로 바뀌어 저장되고, 다음 로그인도 된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    // 0-S까지 쓰던 형식: scrypt$N$r$p$솔트$키
    const salt = randomBytes(16);
    const key = scryptSync(PASSWORD, salt, 64, { N: 16384, r: 8, p: 1 });
    const legacy = `scrypt$16384$8$1$${salt.toString("base64")}$${key.toString("base64")}`;
    const hashOf = () =>
      withContext(testDb.db, c.tenantId, SYSTEM, async (tx) => {
        const [u] = await tx.select().from(users).where(eq(users.id, c.users.a1));
        return u.passwordHash;
      });
    await withContext(testDb.db, c.tenantId, SYSTEM, (tx) =>
      tx.update(users).set({ passwordHash: legacy }).where(eq(users.id, c.users.a1)),
    );
    expect(await hashOf()).toBe(legacy);

    // 틀린 비밀번호로는 바뀌지 않는다
    await login(testDb.db, { email: c.email("a1"), password: "wrong-pass-123" }).catch(() => {});
    expect(await hashOf()).toBe(legacy);

    await login(testDb.db, { email: c.email("a1"), password: PASSWORD });
    const upgraded = await hashOf();
    expect(upgraded).toMatch(/^\$2b\$/);
    await expect(
      login(testDb.db, { email: c.email("a1"), password: PASSWORD }),
    ).resolves.toMatchObject({ session: { userId: c.users.a1 } });
    expect(await hashOf()).toBe(upgraded); // 이미 bcrypt면 다시 바꾸지 않는다
  });
});
