import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Tx } from "@/db/client";
import { AccessDeniedError, withContext } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { addPersonnelAction, runDailyEvents } from "@/modules/core-hr";
import {
  deliverEvents,
  type EventMessage,
  listEvents,
  registerSubscriber,
  STOPPED_REASON,
} from "@/modules/events";
import { deliveries } from "@/modules/events/schema";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved, hire } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import {
  ALWAYS_INCLUDED,
  cancelReservation,
  changeEndDate,
  correctCreditUsage,
  creditMonthlyTotals,
  findModule,
  isSubscribed,
  listCreditUsages,
  listPeriods,
  NOT_SUBSCRIBED,
  recordCreditUsage,
  requireSubscribed,
  SubscriptionError,
  startSubscription,
  subscriptionStatus,
} from ".";

// 검증 시나리오 (docs/phase0-6-plan.md). 오늘은 2026-10-30(auth-fixture TODAY).

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

const SYSTEM = { kind: "system" } as const;

// 시험 받는 모듈: HRIS(hris), 근태(attendance)
const received: Record<string, EventMessage[]> = { hris: [], attendance: [] };
const failHrisFor = new Set<string>();
registerSubscriber(
  "HRIS 시험",
  async (_tx, event) => {
    if (failHrisFor.has(event.subjectId)) throw new Error("HRIS 시험 처리 실패");
    received.hris.push(event);
  },
  { module: "hris" },
);
registerSubscriber(
  "근태 시험",
  async (_tx, event) => {
    received.attendance.push(event);
  },
  { module: "attendance" },
);
beforeEach(() => {
  received.hris = [];
  received.attendance = [];
  failHrisFor.clear();
});

// 그 날 고객사 시간대 오전 9시
const at = (date: string) => new Date(`${date}T09:00:00+09:00`);

async function setup() {
  const c = await setupAuthCompany(testDb.db);
  // 운영사 명령(시스템 문맥), 오늘 지정
  const op = <T>(fn: (tx: Tx) => Promise<T>, today = TODAY) =>
    withContext(testDb.db, c.tenantId, SYSTEM, fn, { today });
  const start = (module: string, startDate = TODAY, endDate?: string, today = TODAY) =>
    op((tx) => startSubscription(tx, { module, startDate, endDate, basis: "계약 C-001" }), today);
  const deliver = (date = TODAY) =>
    deliverEvents(testDb.db, { tenantId: c.tenantId, now: at(date) });
  const daily = (date: string) =>
    runDailyEvents(testDb.db, {
      tenantId: c.tenantId,
      now: new Date(`${date}T00:01:00+09:00`),
    });
  const audits = (action: string) =>
    op((tx) => tx.select().from(auditLogs)).then((rows) => rows.filter((r) => r.action === action));
  const subscribed = (module: string, date: string) => op((tx) => isSubscribed(tx, module, date));
  // 준비 중 생긴 이벤트(조직·입사)는 구독 전이라 받는 모듈이 없다
  return { ...c, op, start, deliver, daily, audits, subscribed };
}

type Company = Awaited<ReturnType<typeof setup>>;

const rejects = async (p: Promise<unknown>, message: RegExp | string) => {
  const error = await p.then(
    () => null,
    (e) => e,
  );
  expect(error).toBeInstanceOf(Error);
  // DB 오류는 drizzle이 감싸므로 원래 오류(cause)의 메시지도 함께 본다
  const cause = (error as { cause?: Error }).cause;
  expect(`${(error as Error).message} ${cause?.message ?? ""}`).toMatch(message);
};

const deliveriesOf = (c: Company) =>
  c.op((tx) => tx.select().from(deliveries).orderBy(deliveries.createdAt));

describe("가. 구독", () => {
  it("1. 새 고객사는 9개 모듈이 모두 꺼져 있고 공통 기능은 항상 포함이다", async () => {
    const c = await setup();
    const status = await c.as("admin", (tx) => subscriptionStatus(tx));
    expect(status.modules).toHaveLength(9);
    expect(status.modules.every((m) => !m.subscribed && m.periods.length === 0)).toBe(true);
    expect(status.modules.map((m) => m.label)).toContain("근태·휴가");
    expect(status.alwaysIncluded).toEqual([...ALWAYS_INCLUDED]);
    expect(status.alwaysIncluded).toContain("Core HR");
  });

  it('2. 운영사가 HRIS를 오늘 켜면 오늘부터 구독 중이고 감사 로그 1건, HRIS에만 "구독 시작" 이벤트 1건이 간다', async () => {
    const c = await setup();
    const { id } = await c.start("hris");
    expect(await c.subscribed("hris", TODAY)).toBe(true);
    expect(await c.subscribed("hris", "2026-10-29")).toBe(false);
    const logs = await c.audits("subscription.start");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      actorUserId: null,
      targetId: id,
      detail: { operator: true, module: "hris", startDate: TODAY, endDate: null },
    });
    await c.deliver();
    await c.deliver();
    expect(received.hris.map((e) => [e.kind, e.phase, e.subjectType])).toEqual([
      ["subscription", "effective", "tenant"],
    ]);
    expect(received.hris[0]).toMatchObject({
      subjectId: c.tenantId,
      effectiveDate: TODAY,
      payload: { module: "hris", subscriptionId: id },
    });
    expect(received.attendance).toEqual([]);
  });

  it('3. 근태·휴가를 다음 달 1일로 예약하면 오늘은 꺼져 있고 11월 1일부터 켜지며, "구독 시작" 이벤트는 그날 매일 처리에서 나간다', async () => {
    const c = await setup();
    await c.start("attendance", "2026-11-01");
    expect(await c.subscribed("attendance", TODAY)).toBe(false);
    expect(await c.subscribed("attendance", "2026-11-01")).toBe(true);
    await c.deliver();
    expect(received.attendance).toEqual([]);
    await c.daily("2026-10-31");
    await c.deliver("2026-10-31");
    expect(received.attendance).toEqual([]);
    const result = await c.daily("2026-11-01");
    expect(result.emitted).toBe(1);
    await c.deliver("2026-11-01");
    expect(received.attendance.map((e) => [e.kind, e.effectiveDate])).toEqual([
      ["subscription", "2026-11-01"],
    ]);
    expect(received.hris).toEqual([]);
  });

  it("4. 과거 시작일, 없는 모듈, Core HR, 근거 없음, 겹치는 기간, 종료일이 시작일보다 앞, 고객사 계정의 켜기는 거부된다", async () => {
    const c = await setup();
    await rejects(c.start("hris", "2026-10-29"), /시작일은 오늘 이후여야 합니다/);
    await rejects(c.start("없는모듈"), "없는 모듈입니다.");
    await rejects(c.start("core_hr"), "없는 모듈입니다.");
    expect(findModule("Core HR")).toBe("always");
    expect(findModule("근태휴가")).toBe("attendance");
    expect(findModule("근태·휴가")).toBe("attendance");
    expect(findModule("그룹웨어")).toBeNull();
    await rejects(
      c.op((tx) => startSubscription(tx, { module: "hris", startDate: TODAY, basis: "  " })),
      "근거(계약 번호 등)을(를) 입력하세요.",
    );
    await rejects(
      c.op((tx) =>
        startSubscription(tx, { module: "hris", startDate: TODAY, basis: "가".repeat(2001) }),
      ),
      /2,000자까지/,
    );
    await rejects(c.start("hris", "2026-11-31"), /없는 날짜|날짜로 입력/);
    await rejects(c.start("hris", "2026-11-10", "2026-11-09"), "종료일은 시작일 이후여야 합니다.");
    await c.start("hris", TODAY, "2026-11-30");
    await rejects(c.start("hris", "2026-11-30"), "같은 모듈의 다른 구독 기간과 겹칩니다.");
    await c.start("hris", "2026-12-01");
    // 고객사 시스템 관리자도 켤 수 없다(운영사만)
    await rejects(
      c.as("admin", (tx) =>
        startSubscription(tx, { module: "ats", startDate: TODAY, basis: "셀프" }),
      ),
      "운영사만 할 수 있습니다.",
    );
    expect(await c.op((tx) => listPeriods(tx))).toHaveLength(2);
  });

  it("5. 종료일이 있는 기간은 종료일까지 켜져 있고 다음 날 자동으로 꺼진다", async () => {
    const c = await setup();
    await c.start("hris", TODAY, "2026-11-15");
    expect(await c.subscribed("hris", "2026-11-15")).toBe(true);
    expect(await c.subscribed("hris", "2026-11-16")).toBe(false);
  });

  it("6. 운영사 실수 보정: 종료일을 사유와 함께 늘리고, 사유 없음·과거 날짜·끝난 기간은 거부된다", async () => {
    const c = await setup();
    const { id } = await c.start("hris", TODAY, "2026-11-15");
    await rejects(
      c.op((tx) => changeEndDate(tx, { subscriptionId: id, endDate: "2026-11-18", reason: "" })),
      "사유을(를) 입력하세요.",
    );
    await c.op((tx) =>
      changeEndDate(tx, {
        subscriptionId: id,
        endDate: "2026-11-18",
        reason: "개통 3일 지연 보정",
      }),
    );
    expect(await c.subscribed("hris", "2026-11-18")).toBe(true);
    expect(await c.subscribed("hris", "2026-11-19")).toBe(false);
    expect((await c.audits("subscription.end_change"))[0].detail).toMatchObject({
      before: "2026-11-15",
      after: "2026-11-18",
      reason: "개통 3일 지연 보정",
    });
    await rejects(
      c.op((tx) =>
        changeEndDate(tx, { subscriptionId: id, endDate: "2026-10-29", reason: "과거" }),
      ),
      "종료일은 오늘 이후로만 바꿀 수 있습니다.",
    );
    // 11월 20일에는 이미 끝난 기간이라 바꿀 수 없다(새 기간을 연다)
    await rejects(
      c.op(
        (tx) => changeEndDate(tx, { subscriptionId: id, endDate: "2026-12-31", reason: "재계약" }),
        "2026-11-20",
      ),
      /이미 끝난 기간은 바꿀 수 없습니다/,
    );
    await c.start("hris", "2026-11-20", undefined, "2026-11-20");
    expect(await c.subscribed("hris", "2026-11-19")).toBe(false);
    expect(await c.subscribed("hris", "2026-11-20")).toBe(true);
  });

  it("7. 중도 해지는 종료일을 앞당기고, 시작 전 예약은 사유와 함께 취소된다(시작한 기간은 취소 불가)", async () => {
    const c = await setup();
    const { id } = await c.start("hris");
    await c.op((tx) =>
      changeEndDate(tx, { subscriptionId: id, endDate: "2026-11-05", reason: "중도 해지" }),
    );
    expect(await c.subscribed("hris", "2026-11-05")).toBe(true);
    expect(await c.subscribed("hris", "2026-11-06")).toBe(false);
    await rejects(
      c.op((tx) => cancelReservation(tx, { subscriptionId: id, reason: "취소" })),
      /이미 시작한 기간은 취소할 수 없습니다/,
    );

    const reserved = await c.start("attendance", "2026-11-01");
    await c.op((tx) => cancelReservation(tx, { subscriptionId: reserved.id, reason: "계약 무산" }));
    expect(await c.subscribed("attendance", "2026-11-01")).toBe(false);
    expect((await c.op((tx) => listPeriods(tx))).map((p) => p.module)).toEqual(["hris"]);
    expect(await c.audits("subscription.cancel")).toHaveLength(1);
    // 예약했던 구독 시작 이벤트도 나가지 않는다
    await c.daily("2026-11-01");
    await c.deliver("2026-11-01");
    expect(received.attendance).toEqual([]);
  });

  it("8. 끈 뒤 다시 켜면 기간이 2개가 되고, 끈 동안의 날짜는 꺼짐이다", async () => {
    const c = await setup();
    await c.start("hris", TODAY, "2026-10-31");
    await c.start("hris", "2026-11-03", undefined, "2026-11-03");
    const status = await c.as("admin", (tx) => subscriptionStatus(tx, "2026-11-02"));
    const hris = status.modules.find((m) => m.module === "hris");
    expect(hris?.subscribed).toBe(false);
    expect(hris?.periods.map((p) => [p.startDate, p.endDate])).toEqual([
      [TODAY, "2026-10-31"],
      ["2026-11-03", null],
    ]);
    expect(await c.subscribed("hris", "2026-11-03")).toBe(true);
  });

  it("9. 구독 중인 HRIS와 구독하지 않은 근태가 있을 때 입사를 확정하면 전달은 HRIS에만 생긴다", async () => {
    const c = await setup();
    await c.start("hris");
    await c.deliver();
    received.hris = [];
    await c.op((tx) =>
      hire(tx, TODAY, { name: "신입", orgId: c.orgs.team1, gradeId: c.codes.staff }),
    );
    await c.deliver();
    expect(received.hris.map((e) => [e.kind, e.phase])).toEqual([
      ["hire", "confirmed"],
      ["hire", "effective"],
    ]);
    expect(received.attendance).toEqual([]);
    const rows = await deliveriesOf(c);
    expect(rows.every((d) => d.subscriber === "HRIS 시험")).toBe(true);
  });

  it("10. 다음 달 효력 발령을 확정한 뒤 효력일 전에 구독이 끝나면, 확정 이벤트는 가고 효력 발생 이벤트는 가지 않는다", async () => {
    const c = await setup();
    await c.start("hris", TODAY, "2026-11-10");
    await c.deliver();
    received.hris = [];
    await c.op((tx) =>
      approved(tx, "2026-11-20", (ch) =>
        addPersonnelAction(tx, ch, c.people.a1, { orgId: c.orgs.team2 }),
      ),
    );
    await c.deliver();
    expect(received.hris.map((e) => e.phase)).toEqual(["confirmed"]);
    await c.daily("2026-11-20");
    await c.deliver("2026-11-20");
    expect(received.hris.map((e) => e.phase)).toEqual(["confirmed"]);
    const effective = await c.op((tx) => listEvents(tx, { phase: "effective", status: "emitted" }));
    const personnel = effective.find(
      (e) => e.kind === "personnel" && e.effectiveDate === "2026-11-20",
    );
    expect(personnel?.effectiveDate).toBe("2026-11-20");
    const rows = await deliveriesOf(c);
    expect(rows.filter((d) => d.eventId === personnel?.id)).toEqual([]);
  });

  it('11. 미전달 건이 남은 채 구독이 끝나면 "구독 종료로 중단"이 되고, 다시 켜도 보내지 않고 "구독 시작"만 간다', async () => {
    const c = await setup();
    const { id } = await c.start("hris");
    await c.deliver();
    received.hris = [];
    failHrisFor.add(c.people.a2);
    await c.op((tx) =>
      approved(tx, TODAY, (ch) => addPersonnelAction(tx, ch, c.people.a2, { orgId: c.orgs.team2 })),
    );
    await c.deliver();
    expect(received.hris).toEqual([]);
    await c.op((tx) => changeEndDate(tx, { subscriptionId: id, endDate: TODAY, reason: "해지" }));
    failHrisFor.clear();
    await c.deliver("2026-10-31");
    expect(received.hris).toEqual([]);
    const stopped = (await deliveriesOf(c)).filter((d) => d.status === "stopped");
    expect(stopped).toHaveLength(2);
    expect(stopped.every((d) => d.lastError === STOPPED_REASON)).toBe(true);

    await c.start("hris", "2026-11-02", undefined, "2026-11-02");
    await c.deliver("2026-11-02");
    await c.deliver("2026-11-02");
    expect(received.hris.map((e) => e.kind)).toEqual(["subscription"]);
    expect((await deliveriesOf(c)).filter((d) => d.status === "stopped")).toHaveLength(2);
  });

  it("12. 공통 확인 기능: 구독 중은 통과, 구독 안 함·예약일 전·종료 후는 막힌다", async () => {
    const c = await setup();
    await c.start("hris", TODAY, "2026-11-10");
    await c.start("attendance", "2026-11-05");
    const check = (module: string, today: string) =>
      c
        .as("a1", (tx) => requireSubscribed(tx, module), { today })
        .then(
          () => "통과",
          (e: Error) => e.message,
        );
    expect(await check("hris", TODAY)).toBe("통과");
    expect(await check("payroll", TODAY)).toBe(NOT_SUBSCRIBED);
    expect(await check("attendance", TODAY)).toBe(NOT_SUBSCRIBED);
    expect(await check("hris", "2026-11-11")).toBe(NOT_SUBSCRIBED);
    expect(await check("attendance", "2026-11-05")).toBe("통과");
  });

  it("13. 구독 현황은 시스템 관리자만 자기 회사 것을 본다. HR 담당자·구성원은 볼 수 없고 다른 고객사 것은 0건이다", async () => {
    const a = await setup();
    const b = await setup();
    await a.start("hris");
    await a.start("payroll");
    const mine = await a.as("admin", (tx) => subscriptionStatus(tx));
    expect(mine.modules.filter((m) => m.subscribed).map((m) => m.module)).toEqual([
      "hris",
      "payroll",
    ]);
    await expect(a.as("hrAll", (tx) => subscriptionStatus(tx))).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
    await expect(a.as("a1", (tx) => subscriptionStatus(tx))).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
    // RLS: HR 담당자가 직접 읽어도 0건, 다른 고객사 관리자에게도 0건
    expect(await a.as("hrAll", (tx) => listPeriods(tx))).toEqual([]);
    expect(await b.as("admin", (tx) => listPeriods(tx))).toEqual([]);
    const other = await b.as("admin", (tx) => subscriptionStatus(tx));
    expect(other.modules.some((m) => m.subscribed)).toBe(false);
  });
});

describe("나. 크레딧", () => {
  const use = (c: Company, module: string, feature: string, credits: number, today = TODAY) =>
    c.as("a1", (tx) => recordCreditUsage(tx, { module, feature, credits }), { today });

  it("14. 구독 중인 모듈에서 사용 기록 3건을 남기면 내용 열 없이 3건이 기록되고 월별 합계가 맞다", async () => {
    const c = await setup();
    await c.start("hr_ops");
    await use(c, "hr_ops", "챗봇 답변", 2);
    await use(c, "hr_ops", "챗봇 답변", 3);
    await use(c, "hr_ops", "규정 요약", 5);
    const rows = await c.as("admin", (tx) => listCreditUsages(tx, { month: "2026-10" }));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      kind: "use",
      module: "hr_ops",
      label: "HR Operations",
      feature: "챗봇 답변",
      credits: 2,
      userEmail: c.email("a1"),
      month: "2026-10",
    });
    // 저장하는 열에 질문·답변·문서 내용이 없다
    const columns = await c.op((tx) =>
      tx.execute(sql`select column_name from information_schema.columns
        where table_name = 'credit_usages' order by ordinal_position`),
    );
    expect((columns.rows as { column_name: string }[]).map((r) => r.column_name)).toEqual([
      "id",
      "tenant_id",
      "kind",
      "module",
      "feature",
      "credits",
      "user_id",
      "billing_month",
      "corrects_id",
      "reason",
      "occurred_at",
    ]);
    const totals = await c.as("admin", (tx) => creditMonthlyTotals(tx));
    expect(totals).toEqual([
      {
        month: "2026-10",
        module: "hr_ops",
        label: "HR Operations",
        total: 10,
        used: 10,
        corrected: 0,
        count: 3,
      },
    ]);
  });

  it("15. 구독 안 한 모듈, 0 이하·소수 크레딧, 너무 긴 기능 이름, 없는 모듈, 로그인하지 않은 처리는 거부된다", async () => {
    const c = await setup();
    await c.start("hr_ops");
    await rejects(use(c, "ats", "이력서 요약", 1), NOT_SUBSCRIBED);
    await rejects(use(c, "hr_ops", "챗봇 답변", 0), /1 이상/);
    await rejects(use(c, "hr_ops", "챗봇 답변", -3), /1 이상/);
    await rejects(use(c, "hr_ops", "챗봇 답변", 1.5), /정수/);
    await rejects(use(c, "hr_ops", "가".repeat(101), 1), /100자까지/);
    await rejects(use(c, "hr_ops", " ", 1), "기능 이름을 입력하세요.");
    await rejects(use(c, "없는모듈", "챗봇", 1), "없는 모듈입니다.");
    await rejects(
      c.op((tx) => recordCreditUsage(tx, { module: "hr_ops", feature: "챗봇", credits: 1 })),
      /로그인한 사용자만/,
    );
    // DB도 구독하지 않은 모듈의 기록을 막는다(코드 확인을 건너뛰어도)
    await rejects(
      c.as("a1", (tx) =>
        tx.execute(sql`insert into credit_usages (kind, module, feature, credits, user_id, billing_month)
          values ('use', 'ats', '직접', 1, app_user_id(), '2026-10-01')`),
      ),
      /row-level security|policy/,
    );
    expect(await c.as("admin", (tx) => listCreditUsages(tx))).toEqual([]);
  });

  it("16. 사용 기록은 앱 계정으로 고치거나 지울 수 없다(DB에서 막음)", async () => {
    const c = await setup();
    await c.start("hr_ops");
    const { id } = await use(c, "hr_ops", "챗봇 답변", 4);
    await rejects(
      c.op((tx) => tx.execute(sql`update credit_usages set credits = 1 where id = ${id}`)),
      /permission denied/,
    );
    await rejects(
      c.op((tx) => tx.execute(sql`delete from credit_usages where id = ${id}`)),
      /permission denied/,
    );
    const rows = await c.as("admin", (tx) => listCreditUsages(tx));
    expect(rows.map((r) => r.credits)).toEqual([4]);
  });

  it("17. 운영사 바로잡기: 원래 기록의 달 합계가 줄고 감사 로그 1건. 사유 없음·남은 크레딧 초과·고객사 계정은 거부된다", async () => {
    const c = await setup();
    await c.start("hr_ops");
    const { id } = await use(c, "hr_ops", "챗봇 답변", 10);
    await use(c, "hr_ops", "챗봇 답변", 2, "2026-11-02");
    const fix = (credits: number, reason: string, today = "2026-11-05") =>
      c.op((tx) => correctCreditUsage(tx, { usageId: id, credits, reason }), today);
    await rejects(fix(5, " "), "사유를 입력하세요.");
    await fix(5, "중복 기록 정정");
    await rejects(fix(6, "추가 정정"), /남은 크레딧\(5\)보다 많이/);
    await fix(5, "나머지 정정");
    await rejects(fix(1, "또 정정"), /남은 크레딧\(0\)/);
    await rejects(
      c.as("admin", (tx) => correctCreditUsage(tx, { usageId: id, credits: 1, reason: "셀프" })),
      "운영사만 할 수 있습니다.",
    );
    const totals = await c.as("admin", (tx) => creditMonthlyTotals(tx));
    expect(totals.map((t) => [t.month, t.total, t.used, t.corrected])).toEqual([
      ["2026-11", 2, 2, 0],
      ["2026-10", 0, 10, -10],
    ]);
    const logs = await c.audits("credit.correct");
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ actorUserId: null, targetId: id });
    const rows = await c.as("admin", (tx) => listCreditUsages(tx, { month: "2026-10" }));
    expect(rows.filter((r) => r.kind === "correction").map((r) => [r.credits, r.reason])).toEqual([
      [-5, "중복 기록 정정"],
      [-5, "나머지 정정"],
    ]);
  });

  it("18. 해지한 모듈의 지난 기록도 바로잡을 수 있다", async () => {
    const c = await setup();
    await c.start("hr_ops", TODAY, TODAY);
    const { id } = await use(c, "hr_ops", "챗봇 답변", 3);
    await c.op(
      (tx) => correctCreditUsage(tx, { usageId: id, credits: 3, reason: "오류 기록" }),
      "2026-12-01",
    );
    const totals = await c.as("admin", (tx) => creditMonthlyTotals(tx));
    expect(totals.map((t) => [t.month, t.total])).toEqual([["2026-10", 0]]);
  });

  it("19. 크레딧 내역은 시스템 관리자만 자기 회사 것을 본다", async () => {
    const a = await setup();
    const b = await setup();
    await a.start("hr_ops");
    await use(a, "hr_ops", "챗봇 답변", 1);
    expect(await a.as("admin", (tx) => listCreditUsages(tx))).toHaveLength(1);
    for (const who of ["hrAll", "exec", "a1"] as const) {
      await expect(a.as(who, (tx) => listCreditUsages(tx))).rejects.toBeInstanceOf(
        AccessDeniedError,
      );
      await expect(a.as(who, (tx) => creditMonthlyTotals(tx))).rejects.toBeInstanceOf(
        AccessDeniedError,
      );
    }
    expect(await b.as("admin", (tx) => listCreditUsages(tx))).toEqual([]);
    expect(await b.as("admin", (tx) => creditMonthlyTotals(tx))).toEqual([]);
    await rejects(
      a.as("admin", (tx) => listCreditUsages(tx, { month: "2026-13" })),
      /2026-11 같은 형식/,
    );
  });
});

it("SubscriptionError는 사용자에게 보여 줄 메시지를 담는다", () => {
  expect(new SubscriptionError(NOT_SUBSCRIBED).message).toBe("구독하지 않은 모듈입니다.");
});
