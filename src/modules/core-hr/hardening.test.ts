import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasOption, isCalendarDate } from "@/lib/input";
import { searchAuditLogs } from "@/modules/auth";
import { emitDue, listEvents } from "@/modules/events";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import {
  addConcurrent,
  addOrgCreate,
  addPersonnelAction,
  cancelChange,
  changeDetail,
  confirmChange,
  correctEmpFact,
  correctEmployee,
  correctOrgFact,
  createChange,
  employeeAsOf,
  employeeHistory,
  listChanges,
  listCorrections,
  pendingChangeCount,
} from ".";
import { autoEventCheck } from "./change-events";
import { orgFacts } from "./schema";

// Astra 재현 시나리오 중 입력·감사·화면 권한 경계를 고정한다.
let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
});

describe("독립 검토 경계 사례 회귀", () => {
  it("구형 이벤트의 일부 항목만 발생했으면 분리된 미래 항목은 예정으로 유지한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { changeId } = await c.as("hrAll", (tx) =>
      approved(tx, "2027-01-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, {
          gradeId: c.codes.senior,
          dutyId: c.codes.teamLead,
        }),
      ),
    );
    const fact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a1))).find(
      (f) => f.changeId === changeId && f.dimension === "grade",
    );
    if (!fact) throw new Error("직급 이력이 필요합니다.");
    await c.as("hrAll", (tx) =>
      correctEmpFact(
        tx,
        fact.factId,
        { effectiveFrom: "2027-01-03" },
        { reason: "일부 항목 날짜 분리" },
      ),
    );
    await c.run((tx) =>
      tx.execute(
        sql`update events set payload = payload - 'factIds' where change_id = ${changeId} and phase = 'effective' and effective_date = '2027-01-01'`,
      ),
    );
    await c.run((tx) => emitDue(tx, { today: "2027-01-01", changeId, check: autoEventCheck }));
    await c.as("hrAll", (tx) =>
      correctEmpFact(
        tx,
        fact.factId,
        { effectiveFrom: "2027-01-04" },
        { reason: "미발생 항목 재정정" },
      ),
    );
    const pending = await c.run((tx) =>
      listEvents(tx, { changeId, phase: "effective", status: "scheduled" }),
    );
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      effectiveDate: "2027-01-04",
      payload: { items: [{ item: "grade" }] },
    });
  });
  it("퇴사 이력 종료일을 넣어 재직 상태를 되살리지 못한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { changeId } = await c.as("hrAll", (tx) =>
      approved(tx, "2027-01-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, { status: "terminated" }),
      ),
    );
    const fact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a1))).find(
      (f) => f.changeId === changeId,
    );
    if (!fact) throw new Error("퇴사 이력이 필요합니다.");
    await expect(
      c.as("hrAll", (tx) =>
        correctEmpFact(tx, fact.factId, { effectiveTo: "2027-01-31" }, { reason: "종료일 정정" }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_ACTION" });
    expect((await c.as("hrAll", (tx) => employeeAsOf(tx, c.people.a1, "2027-02-01")))?.status).toBe(
      "terminated",
    );
  });

  it("구형 payload의 발생 항목도 효력일을 반복 정정해 재발생시키지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { changeId } = await c.as("hrAll", (tx) =>
      approved(tx, "2026-10-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, { gradeId: c.codes.senior }),
      ),
    );
    await c.run((tx) =>
      tx.execute(
        sql`update events set payload = payload - 'factIds' where change_id = ${changeId} and phase = 'effective'`,
      ),
    );
    const fact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a1))).find(
      (f) => f.changeId === changeId,
    );
    if (!fact) throw new Error("직급 이력이 필요합니다.");
    const original = await c.run((tx) =>
      listEvents(tx, { changeId, phase: "effective", status: "emitted" }),
    );
    for (const effectiveFrom of ["2026-12-01", "2026-12-02"])
      await c.as("hrAll", (tx) =>
        correctEmpFact(tx, fact.factId, { effectiveFrom }, { reason: "날짜 재정정" }),
      );
    expect(
      await c.run((tx) => listEvents(tx, { changeId, phase: "effective", status: "emitted" })),
    ).toEqual(original);
    expect(
      await c.run((tx) => listEvents(tx, { changeId, phase: "effective", status: "scheduled" })),
    ).toHaveLength(0);
  });

  it("발생 완료된 자동 종료도 종료일 연장·제거·재추가 시 새 경계를 반영한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const leave = await c.as("hrAll", (tx) =>
      approved(tx, "2026-11-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, { status: "leave", leaveEndDate: "2026-11-10" }),
      ),
    );
    const concurrent = await c.as("hrAll", (tx) =>
      approved(tx, "2026-11-01", (id) =>
        addConcurrent(tx, id, c.people.a2, { orgId: c.orgs.marketing, endDate: "2026-11-10" }),
      ),
    );
    const org = await c.as("hrAll", (tx) =>
      approved(tx, "2026-11-01", (id) =>
        addOrgCreate(tx, id, { name: "한시 시험팀", endDate: "2026-11-10" }),
      ),
    );
    for (const item of [leave, concurrent, org])
      await c.run((tx) =>
        emitDue(tx, { today: "2026-11-11", changeId: item.changeId, check: autoEventCheck }),
      );
    const leaveFact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a1))).find(
      (f) => f.changeId === leave.changeId,
    );
    const concurrentFact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a2))).find(
      (f) => f.changeId === concurrent.changeId,
    );
    const orgFact = (
      await c.run((tx) => tx.select().from(orgFacts).where(eq(orgFacts.changeId, org.changeId)))
    ).find((f) => f.dimension === "existence");
    if (!leaveFact || !concurrentFact || !orgFact) throw new Error("자동 종료 이력이 필요합니다.");
    for (const effectiveTo of ["2026-11-20", null, "2026-11-20"]) {
      const options = { reason: "자동 종료 경계 재정정" };
      await c.as("hrAll", (tx) => correctEmpFact(tx, leaveFact.factId, { effectiveTo }, options), {
        today: "2026-11-12",
      });
      await c.as(
        "hrAll",
        (tx) => correctEmpFact(tx, concurrentFact.factId, { effectiveTo }, options),
        { today: "2026-11-12" },
      );
      await c.as("hrAll", (tx) => correctOrgFact(tx, orgFact.id, { effectiveTo }, options), {
        today: "2026-11-12",
      });
      for (const item of [leave, concurrent, org]) {
        const events = await c.run((tx) =>
          listEvents(tx, { changeId: item.changeId, phase: "effective" }),
        );
        expect(
          events.filter((e) => e.status === "emitted" && e.effectiveDate === "2026-11-11"),
        ).toHaveLength(1);
        expect(
          events.filter((e) => e.status === "scheduled" && e.effectiveDate === "2026-11-21"),
        ).toHaveLength(effectiveTo ? 1 : 0);
      }
    }
  });
  it("혼합 발령 제목을 사원 이력에서도 숨긴다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const id = await c.as("hrAll", async (tx) => {
      const id = await createChange(tx, {
        kind: "personnel",
        effectiveDate: "2027-01-01",
        title: "범위 밖 비공개 제목",
      });
      for (const person of [c.people.a1, c.people.m1])
        await addPersonnelAction(tx, id, person, { gradeId: c.codes.senior });
      await confirmChange(tx, id);
      return id;
    });
    const history = await c.as("hrSales", (tx) => employeeHistory(tx, c.people.a1));
    expect(history.find((f) => f.changeId === id)?.changeTitle).toBeNull();
  });

  it("퇴사 후 휴직 우회와 미래 복직을 무효화하는 소급 퇴사를 막는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("hrAll", (tx) =>
      approved(tx, "2027-01-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, { status: "terminated" }),
      ),
    );
    await expect(
      c.as("hrAll", (tx) =>
        approved(tx, "2027-02-01", (id) =>
          addPersonnelAction(tx, id, c.people.a1, { status: "leave" }),
        ),
      ),
    ).rejects.toMatchObject({ code: "INVALID_ACTION" });
    await c.as("hrAll", (tx) =>
      approved(tx, "2027-03-01", (id) =>
        addPersonnelAction(tx, id, c.people.a2, { status: "leave" }),
      ),
    );
    await c.as("hrAll", (tx) =>
      approved(tx, "2027-04-01", (id) =>
        addPersonnelAction(tx, id, c.people.a2, { status: "active" }),
      ),
    );
    await expect(
      c.as("hrAll", (tx) =>
        approved(tx, "2027-03-15", (id) =>
          addPersonnelAction(tx, id, c.people.a2, { status: "terminated" }),
        ),
      ),
    ).rejects.toMatchObject({ code: "INVALID_ACTION" });
  });

  it("실제 항목 효력일이 지난 정정 발령은 원래 발령일 전이어도 취소하지 못한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { changeId } = await c.as("hrAll", (tx) =>
      approved(tx, "2027-03-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, { orgId: c.orgs.team2 }),
      ),
    );
    const fact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a1))).find(
      (f) => f.changeId === changeId && f.dimension === "primary_org",
    );
    if (!fact) throw new Error("소속 이력이 필요합니다.");
    await c.as("hrAll", (tx) =>
      correctEmpFact(tx, fact.factId, { effectiveFrom: "2027-01-01" }, { reason: "효력일 정정" }),
    );
    await expect(
      c.as("hrAll", (tx) => cancelChange(tx, changeId, { today: "2027-02-10" })),
    ).rejects.toMatchObject({ code: "ALREADY_EFFECTIVE" });
  });

  it("예정 이벤트가 무효가 된 뒤 다시 정정해도 미래 이벤트를 복구한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { changeId } = await c.as("hrAll", (tx) =>
      approved(tx, "2027-01-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, { gradeId: c.codes.senior }),
      ),
    );
    const fact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a1))).find(
      (f) => f.changeId === changeId,
    );
    if (!fact) throw new Error("직급 이력이 필요합니다.");
    for (const codeId of [c.codes.staff, c.codes.senior])
      await c.as("hrAll", (tx) =>
        correctEmpFact(tx, fact.factId, { codeId }, { reason: "다시 정정" }),
      );
    const events = await c.run((tx) =>
      listEvents(tx, { changeId, phase: "effective", status: "scheduled" }),
    );
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ items: [{ after: { id: c.codes.senior } }] });
  });

  it("휴직 종료일을 추가하면 자동 복직을 만들고 겸직 정정은 자동 종료 내용도 갱신한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const leave = await c.as("hrAll", (tx) =>
      approved(tx, "2027-02-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, { status: "leave" }),
      ),
    );
    const leaveFact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a1))).find(
      (f) => f.changeId === leave.changeId,
    );
    if (!leaveFact) throw new Error("휴직 이력이 필요합니다.");
    await c.as("hrAll", (tx) =>
      correctEmpFact(
        tx,
        leaveFact.factId,
        { effectiveTo: "2027-02-28" },
        { reason: "종료일 추가" },
      ),
    );
    expect(
      await c.run((tx) => listEvents(tx, { changeId: leave.changeId, status: "scheduled" })),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "return", effectiveDate: "2027-03-01" }),
      ]),
    );
    const concurrent = await c.as("hrAll", (tx) =>
      approved(tx, "2027-04-01", (id) =>
        addConcurrent(tx, id, c.people.a2, { orgId: c.orgs.team2, endDate: "2027-04-30" }),
      ),
    );
    const fact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a2))).find(
      (f) => f.changeId === concurrent.changeId,
    );
    if (!fact) throw new Error("겸직 이력이 필요합니다.");
    await c.as("hrAll", (tx) =>
      correctEmpFact(tx, fact.factId, { orgId: c.orgs.marketing }, { reason: "겸직 조직 정정" }),
    );
    const events = await c.run((tx) =>
      listEvents(tx, { changeId: concurrent.changeId, status: "scheduled" }),
    );
    expect(events.find((e) => e.effectiveDate === "2027-05-01")?.payload).toMatchObject({
      items: [{ org: { id: c.orgs.marketing } }],
    });
  });

  it("겸직 조직 정정으로 같은 조직·날짜 겸직을 중복시키지 못한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { changeId } = await c.as("hrAll", (tx) =>
      approved(tx, "2027-01-01", async (id) => {
        for (const orgId of [c.orgs.team2, c.orgs.marketing])
          await addConcurrent(tx, id, c.people.a1, { orgId });
      }),
    );
    const fact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a1))).find(
      (f) => f.changeId === changeId && f.orgId === c.orgs.team2,
    );
    if (!fact) throw new Error("겸직 이력이 필요합니다.");
    await expect(
      c.as("hrAll", (tx) =>
        correctEmpFact(tx, fact.factId, { orgId: c.orgs.marketing }, { reason: "겸직 정정" }),
      ),
    ).rejects.toMatchObject({ code: "DUPLICATE_SAME_DAY" });
  });

  it("조직 이름 정정은 예정 이벤트를 갱신하고 이미 발생한 이벤트는 보존한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const { changeId } = await c.as("hrAll", (tx) =>
      approved(tx, "2027-03-01", (id) => addOrgCreate(tx, id, { name: "미래팀" })),
    );
    const facts = await c.run((tx) =>
      tx.select().from(orgFacts).where(eq(orgFacts.changeId, changeId)),
    );
    const fact = facts.find((f) => f.dimension === "name");
    if (!fact) throw new Error("이름 이력이 필요합니다.");
    const confirmed = await c.run((tx) => listEvents(tx, { changeId, phase: "confirmed" }));
    await c.as("hrAll", (tx) =>
      correctOrgFact(tx, fact.id, { textValue: "정정팀" }, { reason: "이름 수정" }),
    );
    const scheduled = await c.run((tx) => listEvents(tx, { changeId, status: "scheduled" }));
    expect(scheduled[0].payload).toMatchObject({
      name: "정정팀",
      items: expect.arrayContaining([{ item: "name", before: null, after: "정정팀" }]),
    });
    expect(await c.run((tx) => listEvents(tx, { changeId, phase: "confirmed" }))).toEqual(
      confirmed,
    );
  });
});
afterAll(() => testDb.client.close());

describe("기반 보완 입력·감사·권한 회귀", () => {
  it("실제 달력 날짜와 허용된 열거값만 받는다", () => {
    for (const date of ["0000-01-01", "2026-02-30", "2026-13-01", "2026-1-01", "x"])
      expect(isCalendarDate(date)).toBe(false);
    for (const date of ["0001-01-01", "2024-02-29", "2026-11-23"])
      expect(isCalendarDate(date)).toBe(true);
    expect(hasOption({ pending: "승인대기", confirmed: "확정" }, "constructor")).toBe(false);
    expect(hasOption({ pending: "승인대기", confirmed: "확정" }, "pending")).toBe(true);
  });

  it("미입력 undefined를 변경 감사에 기록하지 않고 실제 저장값을 유지한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const before = await c.as("hrAll", (tx) => employeeAsOf(tx, c.people.a1, TODAY));
    await c.as("hrAll", (tx) =>
      correctEmployee(tx, c.people.a1, { name: "수정 이름", empNo: undefined }, { reason: "오타" }),
    );
    const after = await c.as("hrAll", (tx) => employeeAsOf(tx, c.people.a1, TODAY));
    expect(after?.empNo).toBe(before?.empNo);
    const records = await c.as("hrAll", (tx) => listCorrections(tx, c.people.a1));
    expect(records).toEqual([
      expect.objectContaining({
        field: "name",
        beforeValue: before?.name,
        afterValue: "수정 이름",
      }),
    ]);
  });

  it("과거 소속을 열람할 수 있어도 현재 이력 권한을 확대하지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await c.as("hrAll", (tx) =>
      approved(tx, "2026-10-01", (id) =>
        addPersonnelAction(tx, id, c.people.a2, { orgId: c.orgs.marketing }),
      ),
    );
    const past = await c.as("lead1", (tx) => employeeAsOf(tx, c.people.a2, "2026-09-15"));
    expect(past?.org?.id).toBe(c.orgs.team1);
    await expect(c.as("lead1", (tx) => employeeHistory(tx, c.people.a2))).rejects.toBeDefined();
  });

  it("잘못된 검색 필터를 내부 SQL로 전달하지 않는다", async () => {
    const c = await setupAuthCompany(testDb.db);
    await expect(
      c.as("admin", (tx) => searchAuditLogs(tx, { from: "2026-02-30" })),
    ).resolves.toHaveProperty("rows");
    await expect(
      c.as("hrAll", (tx) => listChanges(tx, { status: "constructor" })),
    ).resolves.toHaveProperty("rows");
  });

  it("자신의 빈 승인대기는 표시하고 조직 전용 건은 범위 HR에게 숨긴다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const own = await c.as("hrSales", (tx) =>
      createChange(tx, { kind: "personnel", effectiveDate: "2026-12-01" }),
    );
    expect((await c.as("hrSales", (tx) => changeDetail(tx, own))).people).toEqual([]);
    const count = await c.as("hrSales", (tx) => pendingChangeCount(tx));
    const org = await c.as("hrAll", async (tx) => {
      const id = await createChange(tx, { kind: "org", effectiveDate: "2026-12-01" });
      await addOrgCreate(tx, id, { name: "비공개 신설팀" });
      return id;
    });
    expect(await c.as("hrSales", (tx) => pendingChangeCount(tx))).toBe(count);
    await expect(c.as("hrSales", (tx) => changeDetail(tx, org))).rejects.toMatchObject({
      code: "CHANGE_NOT_FOUND",
    });
  });

  it("앱 검사를 거치지 않는 타 고객사 코드 참조도 DB 외래키로 거부한다", async () => {
    const c = await setupAuthCompany(testDb.db);
    const other = await setupAuthCompany(testDb.db);
    const facts = await c.as("hrAll", (tx) => employeeHistory(tx, c.people.a1));
    const fact = facts.find((f) => f.dimension === "grade");
    expect(fact).toBeDefined();
    await expect(
      c.run((tx) =>
        tx.execute(
          sql`update emp_facts set code_id = ${other.codes.staff} where id = ${fact?.factId}`,
        ),
      ),
    ).rejects.toBeDefined();
  });
});
