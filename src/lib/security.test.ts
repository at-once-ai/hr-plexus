import { deflateRawSync } from "node:zlib";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { IssueTable } from "@/app/(app)/migration/migration-form";
import { readUpload } from "@/app/api/migration/upload";
import { sessionCookieOptions } from "@/app/session";
import { AuthError, listAuditLogs, login, withContext } from "@/modules/auth";
import { users } from "@/modules/auth/schema";
import {
  addHire,
  CoreHrError,
  confirmChange,
  correctEmployee,
  createChange,
  employeesAsOf,
  findEmployeeByEmpNo,
} from "@/modules/core-hr";
import { validateMigration } from "@/modules/migration";
import { contentSecurityPolicy, proxy } from "@/proxy";
import { PASSWORD, setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { BASE_DATE, makeFile, sampleData, setupEmptyCompany } from "@/test/migration-fixture";
import { findForbidden } from "./forbidden-code";

// 검증 시나리오 (docs/phase0-security-plan.md, PRD 14.4-13)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());
afterEach(() => {
  vi.unstubAllEnvs();
});

const SYSTEM = { kind: "system" } as const;
const INJECTION = "'; drop table employees; --";

const uploadRequest = (form: FormData | null, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/migration/validate", {
    method: "POST",
    body: form ?? undefined,
    headers,
  });

// 브라우저가 보내는 것처럼 크기를 붙인 이관 요청
async function multipart(form: FormData) {
  const body = new Response(form);
  const bytes = new Uint8Array(await body.arrayBuffer());
  return new Request("http://localhost:3000/api/migration/validate", {
    method: "POST",
    body: bytes,
    headers: {
      "content-type": body.headers.get("content-type") as string,
      "content-length": String(bytes.byteLength),
    },
  });
}

describe("가. 입력 검증", () => {
  it("254자를 넘는 이메일이나 128자를 넘는 비밀번호로 로그인하면 해시 계산 없이 거부된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const longEmail = `${"a".repeat(250)}@x.test`;
    for (const input of [
      { email: longEmail, password: PASSWORD },
      { email: c.email("a1"), password: "a1".repeat(65) },
    ]) {
      const error = await login(testDb.db, input).catch((e) => e);
      expect(error).toBeInstanceOf(AuthError);
      expect(error.code).toBe("INPUT_TOO_LONG");
    }
    // 계정 찾기 전에 거부해 로그인 실패 횟수·기록도 남지 않는다
    const failed = await c.as("admin", (tx) => listAuditLogs(tx, { action: "login.fail" }));
    expect(failed).toEqual([]);
  });

  it("이관 API에 날짜 형식이 아닌 기준일이나 파일이 아닌 값을 보내면 처리하지 않고 사유를 알려 준다", async () => {
    const file = await makeFile(sampleData(5));
    const badDate = new FormData();
    badDate.set("file", new File([file as Uint8Array<ArrayBuffer>], "a.xlsx"));
    badDate.set("baseDate", "2026-10-01'; --");
    expect(await readUpload(await multipart(badDate))).toEqual({
      error: "날짜 형식: 이관 기준일을 2026-11-01처럼 고르세요.",
      status: 400,
    });
    const notFile = new FormData();
    notFile.set("file", "그냥 글자");
    notFile.set("baseDate", BASE_DATE);
    expect(await readUpload(await multipart(notFile))).toEqual({
      error: "파일을 고르세요.",
      status: 400,
    });
    const ok = new FormData();
    ok.set("file", new File([file as Uint8Array<ArrayBuffer>], "a.xlsx"));
    ok.set("baseDate", BASE_DATE);
    expect(await readUpload(await multipart(ok))).toMatchObject({ baseDate: BASE_DATE });
  });

  it("100자를 넘는 이름, 2,000자를 넘는 정정 사유는 거부된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const longName = "가".repeat(101);
    const hireError = await c
      .as("hrAll", async (tx) => {
        const ch = await createChange(tx, { kind: "hire", effectiveDate: "2026-11-01" });
        await addHire(tx, ch, { empNo: "L1", name: longName, orgId: c.orgs.team1 });
      })
      .catch((e) => e);
    expect(hireError).toBeInstanceOf(CoreHrError);
    expect(hireError.message).toBe("이름은(는) 100자까지 입력할 수 있습니다.");

    const reasonError = await c
      .as("hrAll", (tx) =>
        correctEmployee(tx, c.people.a1, { name: "나영업" }, { reason: "가".repeat(2001) }),
      )
      .catch((e) => e);
    expect(reasonError.message).toBe("정정 사유은(는) 2,000자까지 입력할 수 있습니다.");
    // 100자 이름, 2,000자 사유는 된다
    await c.as("hrAll", (tx) =>
      correctEmployee(tx, c.people.a1, { name: "가".repeat(100) }, { reason: "가".repeat(2000) }),
    );
  });
});

describe("나. 비밀번호", () => {
  it("DB에는 비밀번호 원문이 없고, 같은 비밀번호도 사람마다 다른 해시로 저장된다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const rows = await withContext(testDb.db, c.tenantId, SYSTEM, (tx) =>
      tx.select({ hash: users.passwordHash }).from(users),
    );
    // 시험 계정은 모두 같은 비밀번호다
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) {
      expect(r.hash).not.toContain(PASSWORD);
      expect(r.hash).toMatch(/^\$2b\$/);
    }
    expect(new Set(rows.map((r) => r.hash)).size).toBe(rows.length);
  });

  it("로그인 실패·잠금 감사 로그와 오류 메시지에 입력한 비밀번호가 남지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const wrong = "wrong-secret-9876";
    const messages: string[] = [];
    for (let i = 0; i < 6; i++) {
      const error = await login(testDb.db, { email: c.email("a1"), password: wrong }).catch(
        (e) => e,
      );
      messages.push(error.message);
    }
    expect(messages.join(" ")).not.toContain(wrong);
    const logs = await c.as("admin", (tx) => listAuditLogs(tx, { limit: 500 }));
    expect(logs.some((l) => l.action === "login.locked")).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(wrong);
    expect(JSON.stringify(logs)).not.toContain(PASSWORD);
  });
});

describe("다. 주입·XSS", () => {
  it("이름과 정정 사유에 `'; drop table employees; --`를 넣으면 글자 그대로 저장·조회되고 다른 데이터에 영향이 없다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const before = await c.run((tx) => employeesAsOf(tx, TODAY));
    const id = await c.as("hrAll", async (tx) => {
      const ch = await createChange(tx, { kind: "hire", effectiveDate: "2026-10-01" });
      const hired = await addHire(tx, ch, { empNo: "INJ1", name: INJECTION, orgId: c.orgs.team1 });
      await confirmChange(tx, ch);
      await correctEmployee(tx, c.people.a2, { name: "다영업2" }, { reason: INJECTION });
      return hired;
    });
    const after = await c.run(async (tx) => ({
      people: await employeesAsOf(tx, TODAY),
      found: await findEmployeeByEmpNo(tx, "INJ1"),
    }));
    expect(after.found).toMatchObject({ id, name: INJECTION });
    expect(after.people).toHaveLength(before.length + 1);
  });

  it("사원 이름이 `<script>alert(1)</script>`인 파일을 이관하면 오류 목록·결과 화면에 글자로 보이고 실행되지 않는다", async () => {
    const c = await setupEmptyCompany(testDb.db);
    const script = "<script>alert(1)</script>";
    const data = sampleData(5);
    data.employees[0][1] = script; // 이름
    data.employees[1][4] = script; // 없는 직급 → 오류 메시지에 값이 들어감
    const file = await makeFile(data);
    const result = await c.asAdmin((tx) => validateMigration(tx, { file, baseDate: BASE_DATE }));
    expect(result.errors[0].message).toContain(script);
    const html = renderToStaticMarkup(
      createElement(IssueTable, { issues: result.errors, caption: "오류 목록" }),
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("문자열 이어 붙인 SQL이나 HTML 직접 넣기 코드가 있으면 코드 검사가 실패한다", () => {
    // 이 파일 자체가 검사에 걸리지 않도록 금지 코드를 조각으로 만든다
    const samples = [
      ["sql", '.raw("select * from users where id = " + id)'],
      ["<div dangerously", "SetInnerHTML={{ __html: name }} />"],
      ["el.inner", "HTML = name;"],
      ["ev", "al(code)"],
      ["new Fun", "ction(code)"],
    ].map((parts) => parts.join(""));
    for (const line of samples) {
      expect(findForbidden("sample.ts", line), line).toHaveLength(1);
    }
    // 매개변수 SQL과 React 출력은 괜찮다
    expect(findForbidden("ok.ts", "tx.execute(sql`select 1 where id = $1`)")).toEqual([]);
    expect(findForbidden("ok.tsx", "<td>{i.message}</td>")).toEqual([]);
  });

  it("모든 화면과 API 응답에 CSP, 형식 추측 금지, 끼워 넣기 금지, 주소 정보 제한 헤더가 있다", () => {
    for (const path of ["/login", "/migration", "/api/health"]) {
      const response = proxy(new NextRequest(`http://localhost:3000${path}`));
      const csp = response.headers.get("Content-Security-Policy") ?? "";
      expect(csp, path).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("X-Frame-Options")).toBe("DENY");
      expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    }
    // nonce는 요청마다 다르고, 운영 CSP에는 개발용 eval 허용이 없다
    const nonceOf = (r: Response) =>
      /nonce-([^']+)/.exec(r.headers.get("Content-Security-Policy") ?? "")?.[1];
    const a = proxy(new NextRequest("http://localhost:3000/"));
    const b = proxy(new NextRequest("http://localhost:3000/"));
    expect(nonceOf(a)).not.toBe(nonceOf(b));
    expect(contentSecurityPolicy("n", false)).not.toContain("unsafe-eval");
    expect(contentSecurityPolicy("n", false)).not.toContain("unsafe-inline");
  });
});

describe("라. HTTPS·요청 출처", () => {
  it("운영 모드에서 HTTP로 들어온 요청은 HTTPS로 이동하고, 응답에 HSTS 헤더가 있으며 세션 쿠키는 Secure다", () => {
    vi.stubEnv("NODE_ENV", "production");
    const http = proxy(
      new NextRequest("http://hr.example.com/login?next=1", {
        headers: { host: "hr.example.com", "x-forwarded-proto": "http" },
      }),
    );
    expect(http.status).toBe(308);
    expect(http.headers.get("location")).toBe("https://hr.example.com/login?next=1");

    const https = proxy(
      new NextRequest("https://hr.example.com/login", {
        headers: { host: "hr.example.com", "x-forwarded-proto": "https" },
      }),
    );
    expect(https.status).toBe(200);
    expect(https.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(sessionCookieOptions()).toMatchObject({ secure: true, httpOnly: true, sameSite: "lax" });

    // 개발 모드(localhost)는 HTTP를 쓰고 HSTS를 붙이지 않는다
    vi.stubEnv("NODE_ENV", "development");
    const dev = proxy(new NextRequest("http://localhost:3000/login"));
    expect(dev.status).toBe(200);
    expect(dev.headers.get("Strict-Transport-Security")).toBeNull();
  });

  it("다른 사이트 출처에서 보낸 이관·로그인 요청은 거부된다", async () => {
    for (const path of ["/api/migration/apply", "/api/migration/validate", "/login"]) {
      const cross = proxy(
        new NextRequest(`http://localhost:3000${path}`, {
          method: "POST",
          headers: { host: "localhost:3000", origin: "https://evil.example" },
        }),
      );
      expect(cross.status, path).toBe(403);
      expect(await cross.json()).toEqual({
        error: "다른 사이트에서 보낸 요청은 처리하지 않습니다.",
      });
    }
    const same = proxy(
      new NextRequest("http://localhost:3000/api/migration/apply", {
        method: "POST",
        headers: { host: "localhost:3000", origin: "http://localhost:3000" },
      }),
    );
    expect(same.status).toBe(200);
  });
});

describe("마. 파일·오류", () => {
  it("요청 크기가 10MB를 넘으면 파일을 읽기 전에 거부된다", async () => {
    let pulled = false;
    // 미리 채워 두지 않는 스트림: 누가 읽을 때만 pull이 불린다
    const body = new ReadableStream(
      {
        pull() {
          pulled = true;
          throw new Error("읽으면 안 됨");
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request("http://localhost:3000/api/migration/validate", {
      method: "POST",
      body,
      headers: {
        "content-type": "multipart/form-data; boundary=x",
        "content-length": String(11 * 1024 * 1024),
      },
      duplex: "half",
    } as RequestInit);
    expect(await readUpload(request)).toEqual({
      error: "크기 제한: 파일은 10MB까지 올릴 수 있습니다.",
      status: 413,
    });
    expect(pulled).toBe(false);
    // 크기를 알 수 없는 요청도 읽지 않는다
    expect(await readUpload(uploadRequest(null))).toMatchObject({ status: 411 });
  });

  it("압축을 풀면 50MB를 넘는 엑셀 파일은 거부된다", async () => {
    const c = await setupEmptyCompany(testDb.db);
    const bomb = zipWithOneFile("xl/worksheets/sheet1.xml", Buffer.alloc(60 * 1024 * 1024, 0x20));
    expect(bomb.byteLength).toBeLessThan(1024 * 1024); // 올린 파일은 작다
    const result = await c.asAdmin((tx) =>
      validateMigration(tx, { file: bomb, baseDate: BASE_DATE }),
    );
    expect(result.errors.map((e) => e.message)).toEqual([
      "크기 제한: 압축을 푼 크기가 50MB를 넘는 파일은 올릴 수 없습니다.",
    ]);
  });
});

// 파일 1개짜리 ZIP(압축). 로컬 헤더 + 데이터 + 중앙 디렉터리 + 끝 레코드
function zipWithOneFile(name: string, content: Buffer) {
  const data = deflateRawSync(content);
  const nameBytes = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  const centralOffset = local.length + nameBytes.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + nameBytes.length, 12);
  end.writeUInt32LE(centralOffset, 16);
  return new Uint8Array(Buffer.concat([local, nameBytes, data, central, nameBytes, end]));
}

it("AI 공급자 연결은 공통 창구 밖의 어떤 파일에서도 쓸 수 없다", () => {
  // 이 파일도 검사 대상이라 금지된 이름을 한 줄에 그대로 적지 않는다.
  const from = (name: string) => `import x from "${name}";`;
  const lines = [
    from(["open", "ai"].join("")),
    `const x = await import("${["@anthropic", "-ai/sdk"].join("")}");`,
    from(["@aws-sdk/client", "-bedrock-runtime"].join("")),
    from(["@modelcontext", "protocol/sdk/client"].join("")),
    `fetch("https://api.${["open", "ai.com"].join("")}/v2")`,
    `fetch(base + "${["/v1/chat", "/completions"].join("")}")`,
    `fetch(base + "${["/chat", "/completions"].join("")}")`,
    from(["groq", "-sdk"].join("")),
    from(["@mistral", "ai/mistralai"].join("")),
    `fetch(host + "${["/api", "/chat"].join("")}")`,
  ];
  for (const line of lines) {
    for (const file of ["src/modules/helpdesk/x.ts", "src/x.test.ts", "scripts/x.mts"])
      expect(findForbidden(file, line), line).toHaveLength(1);
    for (const file of ["src/modules/ai/x.ts", "src\\modules\\ai\\x.ts"])
      expect(findForbidden(file, line), line).toEqual([]);
  }
  expect(findForbidden("x.ts", 'import { AiGateway } from "@/modules/ai";')).toEqual([]);
  for (const ok of ["./email", "airtable", "./ai", "@/modules/ai"])
    expect(findForbidden("x.ts", from(ok)), ok).toEqual([]);
});

it("유료 평가용 AI 연결과 키는 앱 코드에서 쓸 수 없다", () => {
  // 이 파일도 검사 대상이라 금지된 이름을 한 줄에 그대로 적지 않는다.
  const lines = [
    `new ${["OpenAi", "EvaluationConnection"].join("")}(model, key, report)`,
    `new AiGateway(connection, { ${["evaluation", ": true"].join("")} })`,
    `const key = ${["aiEvaluation", "Key"].join("")}();`,
  ];
  for (const line of lines) {
    for (const file of ["src/modules/helpdesk/x.ts", "src/app/api/x/route.ts", "scripts/x.mts"])
      expect(findForbidden(file, line), line).toHaveLength(1);
    for (const file of ["src/modules/ai/x.ts", "src\\test\\x.ts", "scripts/ai-evaluate.mts"])
      expect(findForbidden(file, line), line).toEqual([]);
  }
});
