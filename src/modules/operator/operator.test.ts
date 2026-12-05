import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthError,
  consumeEmailToken,
  login,
  withContext,
  withSession,
  withUser,
} from "@/modules/auth";
import { auditLogs, users } from "@/modules/auth/schema";
import { orgChartAsOf } from "@/modules/core-hr";
import { migrationStatus } from "@/modules/migration";
import {
  changeEndDate,
  listPeriods,
  recordCreditUsage,
  SubscriptionError,
} from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { listTenants, OperatorError, openTenant, statusOf } from ".";

// 검증 시나리오 (docs/phase0-7-plan.md). 오늘은 2026-10-30(auth-fixture TODAY).

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

const AT_TODAY = { today: TODAY };
const SYSTEM = { kind: "system" } as const;
let seq = 0;
const email = () => {
  seq += 1;
  return `admin${seq}@open${seq}.test`;
};
const uniqueName = (base: string) => {
  seq += 1;
  return `${base}${seq}`;
};

async function counts() {
  const r = await testDb.db.execute(sql`
    select (select count(*) from tenants)::int as tenants, (select count(*) from users)::int as users,
      (select count(*) from organizations)::int as orgs
  `);
  return r.rows[0] as { tenants: number; users: number; orgs: number };
}

async function summaryOf(tenantId: string, today = TODAY) {
  const list = await listTenants(testDb.db, { today });
  const found = list.find((t) => t.tenantId === tenantId);
  if (!found) throw new Error("목록에 없음");
  return found;
}

describe("1. 이름·관리자 이메일만으로 개통", () => {
  it("고객사와 최상위 조직, 시스템 관리자와 초대 토큰 해시가 생긴다", async () => {
    const name = uniqueName("가나다상사");
    const admin = email();
    const r = await openTenant(testDb.db, { name, adminEmail: admin }, AT_TODAY);
    expect(r.inviteToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.modules).toEqual([]);

    await withContext(
      testDb.db,
      r.tenantId,
      SYSTEM,
      async (tx) => {
        const chart = await orgChartAsOf(tx, TODAY);
        expect(chart.name).toBe(name);
        const accounts = await tx.select().from(users);
        expect(accounts).toHaveLength(1);
        expect(accounts[0].email).toBe(admin);
        expect(accounts[0].employeeId).toBeNull();
        expect(accounts[0].mustChangePassword).toBe(true);
        expect(accounts[0].passwordHash).not.toContain(r.inviteToken);
        expect(accounts[0].passwordHash).toMatch(/^\$2[aby]\$\d{2}\$/);
        const tokens = await tx.execute(sql`select token_hash from auth_email_tokens`);
        expect(tokens.rows).toHaveLength(1);
        expect((tokens.rows[0] as { token_hash: string }).token_hash).toMatch(/^[a-f0-9]{64}$/);
        expect((tokens.rows[0] as { token_hash: string }).token_hash).not.toBe(r.inviteToken);
        const roles = await tx.execute(sql`select role::text from user_roles`);
        expect(roles.rows).toEqual([{ role: "sysadmin" }]);
        expect(await listPeriods(tx)).toEqual([]);
      },
      AT_TODAY,
    );
    const s = await summaryOf(r.tenantId);
    expect(s.status).toBe("도입 준비");
    expect(s.timezone).toBe("Asia/Seoul");
  });
});

describe("2. 받은 계정으로 로그인", () => {
  it("로그인하면 비밀번호 변경을 요구하고, 바꾼 뒤 데이터 이관 화면을 쓸 수 있다", async () => {
    const admin = email();
    const r = await openTenant(testDb.db, { name: uniqueName("로그인상사"), adminEmail: admin });
    await consumeEmailToken(testDb.db, {
      token: r.inviteToken,
      purpose: "invite",
      password: "first-admin-77",
    });
    const { session } = await login(testDb.db, { email: admin, password: "first-admin-77" });
    expect(session.mustChangePassword).toBe(false);
    const status = await withSession(testDb.db, session, migrationStatus);
    expect(status.canMigrate).toBe(true);
    expect(status.baseDate).toBeNull();
  });
});

describe("3·4. 구독과 함께 개통", () => {
  it("오늘 시작이면 구독 기간이 생기고 '사용 중', 감사 로그에 개통·구독 시작", async () => {
    const r = await openTenant(
      testDb.db,
      {
        name: uniqueName("구독상사"),
        adminEmail: email(),
        modules: ["hris", "hr_ops", "hris"],
        startDate: TODAY,
        basis: "계약 C-001",
      },
      AT_TODAY,
    );
    expect(r.modules).toEqual(["hris", "hr_ops"]);
    const s = await summaryOf(r.tenantId);
    expect(s.status).toBe("사용 중");
    expect(s.modules).toEqual(["HRIS", "HR Operations"]);
    const actions = await withContext(testDb.db, r.tenantId, SYSTEM, (tx) =>
      tx.select({ action: auditLogs.action }).from(auditLogs),
    );
    const names = actions.map((a) => a.action);
    expect(names.filter((a) => a === "tenant.open")).toHaveLength(1);
    expect(names.filter((a) => a === "subscription.start")).toHaveLength(2);
  });

  it("미래 시작일이면 '개통 예정'", async () => {
    const r = await openTenant(
      testDb.db,
      {
        name: uniqueName("예약상사"),
        adminEmail: email(),
        modules: ["attendance"],
        startDate: "2026-12-01",
        basis: "계약 C-002",
      },
      AT_TODAY,
    );
    const s = await summaryOf(r.tenantId);
    expect(s.status).toBe("개통 예정");
    expect(s.modules).toEqual([]);
    expect((await summaryOf(r.tenantId, "2026-12-01")).status).toBe("사용 중");
  });
});

describe("5. 잘못된 입력은 모두 거부하고 아무것도 만들지 않는다", () => {
  it("이미 있는 이메일, 잘못된 이메일, 없는 시간대, 빈 이름, 101자 이름, 없는 모듈, 과거 시작일, 근거 없는 구독", async () => {
    const taken = email();
    await openTenant(testDb.db, { name: uniqueName("먼저상사"), adminEmail: taken }, AT_TODAY);
    const ok = () => ({ name: uniqueName("거부상사"), adminEmail: email() });
    const cases: [string, Parameters<typeof openTenant>[1], unknown][] = [
      ["이미 있는 이메일", { ...ok(), adminEmail: taken.toUpperCase() }, AuthError],
      ["잘못된 이메일", { ...ok(), adminEmail: "not-an-email" }, AuthError],
      ["없는 시간대", { ...ok(), timezone: "Asia/Nowhere" }, OperatorError],
      ["빈 이름", { ...ok(), name: "   " }, OperatorError],
      ["101자 이름", { ...ok(), name: "가".repeat(101) }, OperatorError],
      ["줄바꿈 이름", { ...ok(), name: "가나\n다" }, OperatorError],
      ["없는 모듈", { ...ok(), modules: ["crm"], startDate: TODAY, basis: "계약" }, OperatorError],
      [
        "과거 시작일",
        { ...ok(), modules: ["hris"], startDate: "2026-10-01", basis: "계약" },
        SubscriptionError,
      ],
      ["근거 없는 구독", { ...ok(), modules: ["hris"], startDate: TODAY }, SubscriptionError],
      ["모듈 없이 시작일만", { ...ok(), startDate: TODAY, basis: "계약" }, OperatorError],
      ["모듈은 있는데 시작일 없음", { ...ok(), modules: ["hris"], basis: "계약" }, OperatorError],
    ];
    const before = await counts();
    for (const [label, input, errorClass] of cases) {
      await expect(openTenant(testDb.db, input, AT_TODAY), label).rejects.toBeInstanceOf(
        errorClass,
      );
    }
    expect(await counts()).toEqual(before);
  });

  it("100자 이름과 다른 시간대는 받는다", async () => {
    const r = await openTenant(
      testDb.db,
      {
        name: `${uniqueName("뉴욕")}${"가".repeat(90)}`.slice(0, 100),
        adminEmail: email(),
        timezone: "America/New_York",
      },
      AT_TODAY,
    );
    expect((await summaryOf(r.tenantId)).timezone).toBe("America/New_York");
  });
});

describe("6. 같은 이름 고객사", () => {
  it("--확인 없으면 경고 후 중단, 있으면 개통", async () => {
    const name = uniqueName("동명상사");
    const first = await openTenant(testDb.db, { name, adminEmail: email() }, AT_TODAY);
    const before = await counts();
    const error = await openTenant(
      testDb.db,
      { name: ` ${name.toUpperCase()} `, adminEmail: email() },
      AT_TODAY,
    ).catch((e) => e);
    expect(error).toBeInstanceOf(OperatorError);
    expect(error.code).toBe("DUPLICATE_NAME");
    expect(error.message).toContain(first.tenantId);
    expect(await counts()).toEqual(before);
    const second = await openTenant(
      testDb.db,
      { name, adminEmail: email(), confirmDuplicateName: true },
      AT_TODAY,
    );
    expect(second.tenantId).not.toBe(first.tenantId);
  });
});

describe("7. 고객사 목록은 숫자·설정만", () => {
  it("재직 인원·계정 수·이번 달 크레딧을 보여 주고 사원 이름·조직 이름·이메일은 없다", async () => {
    const company = await setupAuthCompany(testDb.db);
    const expected = await withContext(
      testDb.db,
      company.tenantId,
      SYSTEM,
      async (tx) => {
        const r = await tx.execute(sql`
          select (select count(*) from users)::int as accounts,
            (select string_agg(name, '|') from employees) as names,
            (select string_agg(email, '|') from users) as emails,
            (select string_agg(text_value, '|') from org_facts where dimension = 'name') as orgs
        `);
        return r.rows[0] as { accounts: number; names: string; emails: string; orgs: string };
      },
      AT_TODAY,
    );

    // 구독·크레딧이 있는 새 고객사
    const admin = email();
    const opened = await openTenant(
      testDb.db,
      {
        name: uniqueName("크레딧상사"),
        adminEmail: admin,
        modules: ["hr_ops"],
        startDate: TODAY,
        basis: "계약 C-003",
      },
      AT_TODAY,
    );
    await withUser(
      testDb.db,
      { tenantId: opened.tenantId, userId: opened.adminUserId },
      (tx) => recordCreditUsage(tx, { module: "hr_ops", feature: "규정 Q&A 시험", credits: 7 }),
      AT_TODAY,
    );

    const list = await listTenants(testDb.db, AT_TODAY);
    const sample = list.find((t) => t.tenantId === company.tenantId);
    expect(sample?.headcount).toBeGreaterThan(0);
    expect(sample?.accounts).toBe(expected.accounts);
    const credited = list.find((t) => t.tenantId === opened.tenantId);
    expect(credited).toMatchObject({ headcount: 0, accounts: 1, creditsThisMonth: 7 });
    expect(Object.keys(credited ?? {}).sort()).toEqual(
      [
        "accounts",
        "creditsThisMonth",
        "headcount",
        "modules",
        "name",
        "openedOn",
        "status",
        "tenantId",
        "timezone",
        "today",
      ].sort(),
    );

    // 회사 이름(최상위 조직 이름과 같음)을 빼고는 인사 데이터가 목록 어디에도 없다
    const text = JSON.stringify(list.map(({ name: _name, ...rest }) => rest));
    for (const value of [
      ...expected.names.split("|"),
      ...expected.emails.split("|"),
      ...expected.orgs.split("|").filter((o) => o !== "회사"),
      admin,
    ]) {
      expect(text).not.toContain(value);
    }
  });
});

describe("8. 구독을 끝낸 고객사", () => {
  it("종료일이 지나면 '구독 없음'", async () => {
    const r = await openTenant(
      testDb.db,
      {
        name: uniqueName("해지상사"),
        adminEmail: email(),
        modules: ["lms"],
        startDate: TODAY,
        basis: "계약 C-004",
      },
      AT_TODAY,
    );
    await withContext(
      testDb.db,
      r.tenantId,
      SYSTEM,
      async (tx) => {
        const [period] = await listPeriods(tx);
        await changeEndDate(tx, { subscriptionId: period.id, endDate: TODAY, reason: "중도 해지" });
      },
      AT_TODAY,
    );
    expect((await summaryOf(r.tenantId)).status).toBe("사용 중");
    expect((await summaryOf(r.tenantId, "2026-10-31")).status).toBe("구독 없음");
  });

  it("상태 계산 규칙", () => {
    expect(statusOf([], TODAY)).toBe("도입 준비");
    expect(statusOf([{ startDate: "2026-11-01", endDate: null }], TODAY)).toBe("개통 예정");
    expect(statusOf([{ startDate: "2026-01-01", endDate: "2026-10-29" }], TODAY)).toBe("구독 없음");
    expect(
      statusOf(
        [
          { startDate: "2026-01-01", endDate: "2026-10-29" },
          { startDate: "2026-12-01", endDate: null },
        ],
        TODAY,
      ),
    ).toBe("개통 예정");
    expect(statusOf([{ startDate: TODAY, endDate: TODAY }], TODAY)).toBe("사용 중");
  });
});

describe("9. 개통 감사 로그", () => {
  it("새 고객사 감사 로그에 운영사 개통 1건, 비밀번호는 어디에도 없다", async () => {
    const name = uniqueName("감사상사");
    const r = await openTenant(
      testDb.db,
      { name, adminEmail: email(), timezone: "Asia/Tokyo" },
      AT_TODAY,
    );
    const logs = await withContext(testDb.db, r.tenantId, SYSTEM, (tx) =>
      tx.select().from(auditLogs),
    );
    const open = logs.filter((l) => l.action === "tenant.open");
    expect(open).toHaveLength(1);
    expect(open[0].detail).toEqual({
      operator: true,
      name,
      timezone: "Asia/Tokyo",
      adminUserId: r.adminUserId,
      modules: [],
    });
    expect(JSON.stringify(logs)).not.toContain(r.inviteToken);
  });
});
