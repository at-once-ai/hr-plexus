import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Tx } from "@/db/client";
import { assignRole, createUser, withContext, withUser } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import {
  addConcurrent,
  addHires,
  addOrgCreate,
  addPersonnelAction,
  cancelChange,
  confirmChange,
  correctEmpFact,
  correctEmployee,
  createChange,
  createCode,
  createSampleCompany,
  employeeHistory,
  rejectChange,
  runDailyEvents,
} from "@/modules/core-hr";
import { approved, hire, setupCompany } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { subscribeForTest } from "@/test/subscription-fixture";
import {
  deliverEvents,
  type EventMessage,
  listDeliveries,
  listEvents,
  redeliver,
  registerSubscriber,
} from ".";
import { events } from "./schema";

// 검증 시나리오 (docs/phase0-4-plan.md)

let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.client.close());

const TODAY = "2026-10-30";
const SYSTEM = { kind: "system" } as const;

// 테스트용 받는 모듈 2개. 급여 시험은 지정한 대상에서 실패하게 할 수 있다.
const received: Record<string, EventMessage[]> = { onboarding: [], payroll: [] };
const failPayrollFor = new Set<string>();
registerSubscriber(
  "온보딩 시험",
  async (_tx, event) => {
    received.onboarding.push(event);
  },
  { module: "hris" },
);
registerSubscriber(
  "급여 시험",
  async (_tx, event) => {
    if (failPayrollFor.has(event.subjectId)) throw new Error("급여 시험 처리 실패");
    received.payroll.push(event);
  },
  { module: "payroll" },
);
beforeEach(() => {
  received.onboarding = [];
  received.payroll = [];
  failPayrollFor.clear();
});

async function setup(opts: { timezone?: string } = {}) {
  const company = await setupCompany(testDb.db, "회사", opts);
  await subscribeForTest(testDb.db, company.tenantId);
  const { codes, tenantId } = company;
  const sys = <T>(fn: (tx: Tx) => Promise<T>, today = TODAY) =>
    withContext(testDb.db, tenantId, SYSTEM, fn, { today });
  const data = await sys(async (tx) => {
    const { result: orgs } = await approved(tx, "2020-01-01", async (c) => ({
      team1: await addOrgCreate(tx, c, { name: "영업1팀" }),
      team2: await addOrgCreate(tx, c, { name: "영업2팀" }),
    }));
    const jobs = {
      sales: await createCode(tx, { kind: "job", code: "J1", name: "영업" }),
      marketing: await createCode(tx, { kind: "job", code: "J2", name: "마케팅" }),
    };
    const h = (name: string) =>
      hire(tx, "2024-01-01", { name, orgId: orgs.team1, gradeId: codes.staff, jobId: jobs.sales });
    return { orgs, jobs, p1: await h("가사원"), p2: await h("나사원"), p3: await h("다사원") };
  });
  // 준비 중에 생긴 이벤트는 비운다
  await deliverEvents(testDb.db, { tenantId });
  received.onboarding = [];
  received.payroll = [];
  return {
    ...company,
    ...data,
    sys,
    events: (filter: Parameters<typeof listEvents>[1] = {}) => sys((tx) => listEvents(tx, filter)),
    daily: (iso: string) => runDailyEvents(testDb.db, { tenantId, now: new Date(iso) }),
    deliver: (iso?: string) =>
      deliverEvents(testDb.db, { tenantId, now: iso ? new Date(iso) : undefined }),
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;
const transfer = (c: Setup, date: string, who: string, orgId: string) =>
  c.sys((tx) => approved(tx, date, (ch) => addPersonnelAction(tx, ch, who, { orgId })));
const effectiveOf = async (c: Setup, changeId: string) =>
  (await c.events({ changeId })).filter((e) => e.phase === "effective");

describe("가. 확정 이벤트", () => {
  it("입사 건을 확정하면 사원별 입사 확정 이벤트가 1건씩 기록된다", async () => {
    const c = await setup();
    const { changeId, result: ids } = await c.sys((tx) =>
      approved(
        tx,
        "2026-11-15",
        (ch) =>
          addHires(tx, ch, [
            { empNo: "N1", name: "신입일", orgId: c.orgs.team1 },
            { empNo: "N2", name: "신입이", orgId: c.orgs.team2 },
          ]),
        "hire",
      ),
    );
    const confirmed = await c.events({ changeId, phase: "confirmed" });
    expect(confirmed.map((e) => [e.kind, e.status, e.subjectId]).sort()).toEqual(
      ids.map((id) => ["hire", "emitted", id]).sort(),
    );
    expect((await effectiveOf(c, changeId)).map((e) => e.status)).toEqual([
      "scheduled",
      "scheduled",
    ]);
  });

  it("승인대기·반려 건은 이벤트가 생기지 않는다", async () => {
    const c = await setup();
    const changeId = await c.sys(async (tx) => {
      const ch = await createChange(tx, { kind: "personnel", effectiveDate: "2026-11-02" });
      await addPersonnelAction(tx, ch, c.p1, { orgId: c.orgs.team2 });
      return ch;
    });
    expect(await c.events({ changeId })).toEqual([]);
    await c.sys((tx) => rejectChange(tx, changeId));
    expect(await c.events({ changeId })).toEqual([]);
  });

  it("같은 날 승진과 전보를 한 건으로 확정하면 발령 이벤트 1건에 바뀐 항목 2개와 변경 전후 값이 담긴다", async () => {
    const c = await setup();
    const { changeId } = await c.sys((tx) =>
      approved(tx, "2026-11-02", (ch) =>
        addPersonnelAction(tx, ch, c.p1, { orgId: c.orgs.team2, gradeId: c.codes.senior }),
      ),
    );
    const [event] = await c.events({ changeId, phase: "confirmed" });
    expect(event.kind).toBe("personnel");
    expect(event.payload).toMatchObject({
      name: "가사원",
      items: expect.arrayContaining([
        {
          item: "org",
          before: { id: c.orgs.team1, name: "영업1팀" },
          after: { id: c.orgs.team2, name: "영업2팀" },
        },
        {
          item: "grade",
          before: { id: c.codes.staff, name: "사원" },
          after: { id: c.codes.senior, name: "대리" },
        },
      ]),
    });
    expect((event.payload as { items: unknown[] }).items).toHaveLength(2);
  });

  it("조직개편 일괄 건(조직 신설 + 3명 전보)을 확정하면 조직 이벤트 1건과 사원별 발령 이벤트 3건이 같은 건 번호로 기록된다", async () => {
    const c = await setup();
    const { changeId } = await c.sys((tx) =>
      approved(tx, "2026-11-02", async (ch) => {
        const team3 = await addOrgCreate(tx, ch, { name: "영업3팀" });
        for (const p of [c.p1, c.p2, c.p3]) {
          await addPersonnelAction(tx, ch, p, { orgId: team3 });
        }
      }),
    );
    const confirmed = await c.events({ changeId, phase: "confirmed" });
    expect(confirmed.filter((e) => e.kind === "org")).toHaveLength(1);
    expect(confirmed.filter((e) => e.kind === "personnel")).toHaveLength(3);
    expect(
      confirmed.every((e) => e.changeId === changeId && (e.payload as { batch: boolean }).batch),
    ).toBe(true);
    expect(confirmed.find((e) => e.kind === "org")?.payload).toMatchObject({
      name: "영업3팀",
      items: expect.arrayContaining([{ item: "created", endDate: null }]),
    });
  });

  it("확정 처리가 규칙 위반으로 되돌려지면 이벤트도 남지 않는다", async () => {
    const c = await setup();
    const second = await c.sys(async (tx) => {
      await approved(tx, "2026-11-02", (ch) =>
        addPersonnelAction(tx, ch, c.p1, { orgId: c.orgs.team2 }),
      );
      const ch = await createChange(tx, { kind: "personnel", effectiveDate: "2026-11-02" });
      await addPersonnelAction(tx, ch, c.p1, { orgId: c.orgs.team1 });
      await expect(confirmChange(tx, ch)).rejects.toMatchObject({ code: "DUPLICATE_SAME_DAY" });
      return ch;
    });
    expect(await c.events({ changeId: second })).toEqual([]);
  });
});

describe("나. 효력 발생 이벤트", () => {
  it("효력일이 미래인 발령은 효력일 전날 처리에서는 나가지 않고, 효력일 0시 처리에서 효력 발생 이벤트가 나간다", async () => {
    const c = await setup();
    const { changeId } = await transfer(c, "2026-11-02", c.p1, c.orgs.team2);
    await c.daily("2026-11-01T00:10:00+09:00");
    expect((await effectiveOf(c, changeId)).map((e) => e.status)).toEqual(["scheduled"]);
    await c.daily("2026-11-02T00:05:00+09:00");
    expect((await effectiveOf(c, changeId)).map((e) => e.status)).toEqual(["emitted"]);
  });

  it("효력일이 지난 소급 발령을 확정하면 확정 이벤트 바로 뒤에 효력 발생 이벤트가 나가고 원래 효력일이 기록된다", async () => {
    const c = await setup();
    const { changeId } = await transfer(c, "2026-10-01", c.p1, c.orgs.team2);
    const list = await c.events({ changeId });
    expect(list.map((e) => [e.phase, e.status, e.effectiveDate])).toEqual([
      ["confirmed", "emitted", "2026-10-01"],
      ["effective", "emitted", "2026-10-01"],
    ]);
    expect((list[1].emitSeq as number) - (list[0].emitSeq as number)).toBe(1);
  });

  it("휴직 확정 이벤트에는 복직 예정일이 담기고, 휴직 종료일 다음 날 복직 효력 발생 이벤트가 자동으로 나간다", async () => {
    const c = await setup();
    const { changeId } = await c.sys((tx) =>
      approved(tx, "2026-11-03", (ch) =>
        addPersonnelAction(tx, ch, c.p1, { status: "leave", leaveEndDate: "2026-11-10" }),
      ),
    );
    const [confirmed] = await c.events({ changeId, phase: "confirmed" });
    expect(confirmed).toMatchObject({ kind: "leave", payload: { returnDate: "2026-11-11" } });
    await c.daily("2026-11-10T09:00:00+09:00");
    const returnEvent = () =>
      c.events({ subjectId: c.p1 }).then((l) => l.find((e) => e.kind === "return"));
    expect((await returnEvent())?.status).toBe("scheduled");
    await c.daily("2026-11-11T00:01:00+09:00");
    expect(await returnEvent()).toMatchObject({
      status: "emitted",
      effectiveDate: "2026-11-11",
      payload: { auto: true },
    });
  });

  it("겸직 종료일 다음 날 겸직 종료 이벤트가, 한시 조직 종료일 다음 날 조직 종료 이벤트가 나간다", async () => {
    const c = await setup();
    const tft = await c.sys(async (tx) => {
      const { result } = await approved(tx, "2026-11-01", (ch) =>
        addOrgCreate(tx, ch, { name: "신사업TFT", endDate: "2026-11-07" }),
      );
      await approved(tx, "2026-11-01", (ch) =>
        addConcurrent(tx, ch, c.p2, { orgId: result, endDate: "2026-11-05" }),
      );
      return result;
    });
    await c.daily("2026-11-06T00:01:00+09:00");
    const concurrentEnd = (await c.events({ subjectId: c.p2 })).find(
      (e) => (e.payload as { auto?: boolean }).auto,
    );
    expect(concurrentEnd).toMatchObject({
      status: "emitted",
      effectiveDate: "2026-11-06",
      payload: { items: [{ item: "concurrent", org: { id: tft }, after: null }] },
    });
    await c.daily("2026-11-08T00:01:00+09:00");
    const orgEnd = (await c.events({ subjectId: tft })).find(
      (e) => (e.payload as { auto?: boolean }).auto,
    );
    expect(orgEnd).toMatchObject({
      kind: "org",
      status: "emitted",
      effectiveDate: "2026-11-08",
      payload: { items: [{ item: "closed" }] },
    });
  });

  it("처리가 3일 동안 멈췄다가 다시 돌면 밀린 효력 발생 이벤트가 효력일 순서대로 한 번씩만 나간다", async () => {
    const c = await setup();
    const a = await transfer(c, "2026-11-03", c.p1, c.orgs.team2);
    const b = await transfer(c, "2026-11-01", c.p2, c.orgs.team2);
    const d = await transfer(c, "2026-11-02", c.p3, c.orgs.team2);
    await c.daily("2026-11-04T00:01:00+09:00");
    const effective = [
      ...(await effectiveOf(c, b.changeId)),
      ...(await effectiveOf(c, d.changeId)),
      ...(await effectiveOf(c, a.changeId)),
    ];
    expect(effective.map((e) => e.status)).toEqual(["emitted", "emitted", "emitted"]);
    const seqs = effective.map((e) => e.emitSeq as number);
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
  });

  it("같은 날 처리를 두 번 돌려도 이벤트는 한 번만 나간다", async () => {
    const c = await setup();
    await transfer(c, "2026-11-02", c.p1, c.orgs.team2);
    expect((await c.daily("2026-11-02T00:01:00+09:00")).emitted).toBe(1);
    expect((await c.daily("2026-11-02T06:00:00+09:00")).emitted).toBe(0);
    await c.deliver();
    expect(received.onboarding.filter((e) => e.phase === "effective")).toHaveLength(1);
  });

  it("시간대가 America/Los_Angeles인 고객사는 그 시간대의 0시를 기준으로 처리한다", async () => {
    const c = await setup({ timezone: "America/Los_Angeles" });
    const { changeId } = await transfer(c, "2026-11-02", c.p1, c.orgs.team2);
    // 2026-11-02 07:30 UTC = 로스앤젤레스 11월 1일 23:30(서울은 11월 2일 16:30)
    await c.daily("2026-11-02T07:30:00Z");
    expect((await effectiveOf(c, changeId)).map((e) => e.status)).toEqual(["scheduled"]);
    // 2026-11-02 08:30 UTC = 로스앤젤레스 11월 2일 00:30
    await c.daily("2026-11-02T08:30:00Z");
    expect((await effectiveOf(c, changeId)).map((e) => e.status)).toEqual(["emitted"]);
  });
});

describe("다. 취소·정정", () => {
  it("효력일 전에 확정 건을 취소하면 취소 이벤트가 나가고, 효력일이 와도 효력 발생 이벤트는 나가지 않는다", async () => {
    const c = await setup();
    const { changeId } = await transfer(c, "2026-11-02", c.p1, c.orgs.team2);
    await c.sys((tx) => cancelChange(tx, changeId));
    await c.daily("2026-11-02T00:01:00+09:00");
    const list = await c.events({ changeId });
    expect(list.map((e) => [e.phase, e.status])).toEqual([
      ["confirmed", "emitted"],
      ["cancelled", "emitted"],
      ["effective", "void"],
    ]);
  });

  it("소속을 정정하면 변경 전후 값이 담긴 정정 이벤트가 나가고, 이름을 정정하면 이벤트가 생기지 않는다", async () => {
    const c = await setup();
    await c.sys(async (tx) => {
      const orgFact = (await employeeHistory(tx, c.p1)).find((f) => f.dimension === "primary_org");
      await correctEmpFact(
        tx,
        orgFact?.factId as string,
        { orgId: c.orgs.team2 },
        { reason: "입력 실수" },
      );
      await correctEmployee(tx, c.p2, { name: "나사원수정" }, { reason: "이름 오타" });
    });
    const corrected = await c.events({ phase: "corrected" });
    expect(corrected).toHaveLength(1);
    expect(corrected[0]).toMatchObject({
      subjectId: c.p1,
      payload: {
        items: [{ item: "org", before: { id: c.orgs.team1 }, after: { id: c.orgs.team2 } }],
      },
    });
  });

  it("직책·직무를 정정해도 정정 이벤트가 나간다", async () => {
    const c = await setup();
    await c.sys(async (tx) => {
      await approved(tx, "2026-10-01", (ch) =>
        addPersonnelAction(tx, ch, c.p1, { dutyId: c.codes.teamLead }),
      );
      const history = await employeeHistory(tx, c.p1);
      const duty = history.find((f) => f.dimension === "duty");
      const job = history.find((f) => f.dimension === "job");
      await correctEmpFact(
        tx,
        duty?.factId as string,
        { codeId: c.codes.officeHead },
        { reason: "직책 오기" },
      );
      await correctEmpFact(
        tx,
        job?.factId as string,
        { codeId: c.jobs.marketing },
        { reason: "직무 오기" },
      );
    });
    const items = (await c.events({ phase: "corrected" })).map(
      (e) => (e.payload as { items: { item: string }[] }).items[0].item,
    );
    expect(items.sort()).toEqual(["duty", "job"]);
  });

  it("같은 건에서 한 항목의 날짜를 고쳐도 다른 항목은 원래 날짜와 값을 유지한다", async () => {
    const c = await setup();
    const { changeId } = await c.sys((tx) =>
      approved(tx, "2026-12-01", (ch) =>
        addPersonnelAction(tx, ch, c.p1, { gradeId: c.codes.manager, dutyId: c.codes.teamLead }),
      ),
    );
    await c.sys(async (tx) => {
      const fact = (await employeeHistory(tx, c.p1)).find(
        (f) => f.changeId === changeId && f.dimension === "grade",
      );
      if (!fact) throw new Error("직급 이력이 필요합니다.");
      await correctEmpFact(
        tx,
        fact.factId,
        { codeId: c.codes.senior, effectiveFrom: "2026-12-03" },
        { reason: "직급과 효력일 오기" },
      );
    });
    const scheduled = (await c.events({ changeId, phase: "effective" })).filter(
      (e) => e.status === "scheduled",
    );
    expect(scheduled).toHaveLength(2);
    expect(scheduled.find((e) => e.effectiveDate === "2026-12-03")?.payload).toMatchObject({
      items: [{ item: "grade", after: { id: c.codes.senior } }],
    });
    expect(scheduled.find((e) => e.effectiveDate === "2026-12-01")?.payload).toMatchObject({
      items: [{ item: "duty" }],
    });
  });

  it("아직 효력 발생 전인 발령의 효력일을 정정하면 새 효력일에 효력 발생 이벤트가 나간다", async () => {
    const c = await setup();
    const { changeId } = await transfer(c, "2026-11-05", c.p1, c.orgs.team2);
    await c.sys(async (tx) => {
      const fact = (await employeeHistory(tx, c.p1)).find(
        (f) => f.changeId === changeId && f.dimension === "primary_org",
      );
      await correctEmpFact(
        tx,
        fact?.factId as string,
        { effectiveFrom: "2026-11-03" },
        { reason: "효력일 오기" },
      );
    });
    await c.daily("2026-11-03T00:01:00+09:00");
    expect(await effectiveOf(c, changeId)).toMatchObject([
      { status: "emitted", effectiveDate: "2026-11-03" },
    ]);
  });
});

describe("라. 전달", () => {
  it("등록된 받는 모듈 2개가 같은 이벤트를 각각 한 번씩 받는다", async () => {
    const c = await setup();
    await transfer(c, "2026-10-01", c.p1, c.orgs.team2);
    await c.deliver();
    expect(received.onboarding.map((e) => e.phase)).toEqual(["confirmed", "effective"]);
    expect(received.payroll.map((e) => e.id)).toEqual(received.onboarding.map((e) => e.id));
  });

  it("같은 이벤트를 두 번 전달해도 받는 모듈의 처리는 한 번만 된다", async () => {
    const c = await setup();
    await transfer(c, "2026-10-01", c.p1, c.orgs.team2);
    await c.deliver();
    await c.deliver();
    expect(received.onboarding).toHaveLength(2);
    expect(new Set(received.onboarding.map((e) => e.id)).size).toBe(2);
  });

  it("받는 모듈이 처리에 실패하면 정해진 간격으로 다시 시도하고, 총 6번 실패하면 전달 실패 목록에 남는다. 다른 모듈은 계속 받는다", async () => {
    const c = await setup();
    const { changeId } = await c.sys((tx) =>
      approved(tx, "2026-11-20", (ch) => addPersonnelAction(tx, ch, c.p1, { orgId: c.orgs.team2 })),
    );
    failPayrollFor.add(c.p1);
    const t0 = new Date("2026-10-30T10:00:00+09:00").getTime();
    const at = (minutes: number) => new Date(t0 + minutes * 60_000).toISOString();
    expect(await c.deliver(at(0))).toEqual({ delivered: 1, failed: 1 });
    expect(received.onboarding.map((e) => e.changeId)).toEqual([changeId]);
    // 1분이 지나기 전에는 다시 시도하지 않는다
    expect(await c.deliver(at(0.5))).toEqual({ delivered: 0, failed: 0 });
    let minute = 0;
    for (const wait of [1, 5, 30, 120, 720]) {
      minute += wait;
      expect((await c.deliver(at(minute))).failed).toBe(1);
    }
    const rows = await c.sys((tx) => listDeliveries(tx, { status: "failed" }));
    expect(rows).toEqual([
      expect.objectContaining({
        subscriber: "급여 시험",
        attempts: 6,
        lastError: "급여 시험 처리 실패",
      }),
    ]);
    expect(await c.deliver(at(minute + 720))).toEqual({ delivered: 0, failed: 0 });
  });

  it("한 모듈에서 실패한 사원의 다음 이벤트는 그 모듈에서 보류되고, 다시 보내기로 성공하면 순서대로 이어서 전달된다", async () => {
    const c = await setup();
    failPayrollFor.add(c.p1);
    await transfer(c, "2026-10-01", c.p1, c.orgs.team2);
    await c.sys((tx) =>
      approved(tx, "2026-10-15", (ch) =>
        addPersonnelAction(tx, ch, c.p1, { gradeId: c.codes.senior }),
      ),
    );
    await c.deliver();
    expect(received.onboarding).toHaveLength(4);
    expect(received.payroll).toHaveLength(0);

    failPayrollFor.clear();
    const failed = await c.sys((tx) => listDeliveries(tx));
    const first = failed.find(
      (d) => d.subscriber === "급여 시험" && d.status === "pending" && d.attempts === 1,
    );
    await c.sys((tx) => redeliver(tx, first?.deliveryId as string));
    await c.deliver();
    expect(received.payroll.map((e) => e.id)).toEqual(received.onboarding.map((e) => e.id));
  });

  it("같은 사원의 이벤트는 일어난 순서대로 전달된다", async () => {
    const c = await setup();
    await transfer(c, "2026-11-05", c.p1, c.orgs.team2);
    await transfer(c, "2026-10-01", c.p1, c.orgs.team2);
    await c.daily("2026-11-05T00:01:00+09:00");
    await c.deliver();
    const mine = received.onboarding.filter((e) => e.subjectId === c.p1);
    expect(mine.map((e) => [e.phase, e.effectiveDate])).toEqual([
      ["confirmed", "2026-11-05"],
      ["confirmed", "2026-10-01"],
      ["effective", "2026-10-01"],
      ["effective", "2026-11-05"],
    ]);
  });
});

describe("마. 권한·분리", () => {
  it("이벤트와 전달 기록은 고객사 간에 차단된다", async () => {
    const a = await setup();
    const b = await setup();
    const bDeliveries = await b.sys((tx) => listDeliveries(tx));
    const aBefore = await a.sys((tx) => listDeliveries(tx));
    await transfer(a, "2026-10-01", a.p1, a.orgs.team2);
    expect((await a.sys((tx) => listDeliveries(tx))).length).toBeGreaterThan(aBefore.length);
    expect((await a.events({ subjectId: a.p1 })).length).toBeGreaterThan(0);
    expect(await b.events({ subjectId: a.p1 })).toEqual([]);
    expect(await b.sys((tx) => listDeliveries(tx))).toEqual(bDeliveries);
  });

  it("시스템 관리자는 전달 상태와 실패 사유를 볼 수 있지만 이벤트 내용(사원 정보)은 볼 수 없다. 다시 보내기는 감사 로그에 남는다", async () => {
    const c = await setup();
    failPayrollFor.add(c.p1);
    await transfer(c, "2026-10-01", c.p1, c.orgs.team2);
    await c.deliver();
    const adminId = await c.sys(async (tx) => {
      const { userId } = await createUser(tx, { email: `admin@ev-${c.tenantId.slice(0, 8)}.test` });
      await assignRole(tx, userId, { role: "sysadmin" });
      return userId;
    });
    await withUser(testDb.db, { tenantId: c.tenantId, userId: adminId }, async (tx) => {
      const rows = await listDeliveries(tx);
      expect(rows.length).toBeGreaterThan(0);
      expect(Object.keys(rows[0]).sort()).toEqual([
        "attempts",
        "deliveryId",
        "effectiveDate",
        "emittedAt",
        "eventKind",
        "eventPhase",
        "lastError",
        "status",
        "subscriber",
      ]);
      expect(await tx.select().from(events)).toHaveLength(0);
      const failed = rows.find((r) => r.lastError);
      await redeliver(tx, failed?.deliveryId as string);
    });
    const logs = await c.sys((tx) => tx.select().from(auditLogs));
    expect(logs.find((l) => l.action === "event.redeliver")).toMatchObject({
      actorUserId: adminId,
    });
  });

  it("1,000명 회사의 조직개편 일괄 건(300명 전보)을 확정하고 효력일 처리를 하는 시간을 측정한다(참고 측정)", async () => {
    const company = await createSampleCompany(testDb.db, {
      employees: 1000,
      emailDomain: "ev-1000.test",
    });
    const sys = <T>(fn: (tx: Tx) => Promise<T>) =>
      withContext(testDb.db, company.tenantId, SYSTEM, fn, { today: TODAY });
    const movers = company.employeeIds.slice(10, 310);
    const changeId = await sys(async (tx) => {
      const ch = await createChange(tx, { kind: "batch", effectiveDate: "2026-11-02" });
      const team = await addOrgCreate(tx, ch, { name: "통합영업팀" });
      for (const id of movers) await addPersonnelAction(tx, ch, id, { orgId: team, dutyId: null });
      return ch;
    });
    let started = performance.now();
    await sys((tx) => confirmChange(tx, changeId));
    const confirmMs = Math.round(performance.now() - started);
    started = performance.now();
    const result = await runDailyEvents(testDb.db, {
      tenantId: company.tenantId,
      now: new Date("2026-11-02T00:01:00+09:00"),
    });
    const dailyMs = Math.round(performance.now() - started);
    console.log(`300명 일괄 건 확정(이벤트 기록 포함) ${confirmMs}ms, 효력일 처리 ${dailyMs}ms`);
    expect(result.emitted).toBe(301);
  });
});
