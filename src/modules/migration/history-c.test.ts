import { describe, expect, it } from "vitest";
import { listAuditLogs } from "@/modules/auth";
import { users } from "@/modules/auth/schema";
import {
  addHire,
  confirmChange,
  correctEmpFact,
  createChange,
  dataStartDate,
  employeeHistory,
  employeesAsOf,
  findEmployeeByEmpNo,
  flattenOrgChart,
  listCodes,
  listCorrections,
  orgChartAsOf,
} from "@/modules/core-hr";
import { listEvents } from "@/modules/events";
import { setupAuthCompany } from "@/test/auth-fixture";
import {
  BASE_DATE,
  sampleHistoryFile,
  sampleHistoryWithExtraAppointment,
  TODAY,
} from "@/test/history-fixture";
import { at, historySuite, prefixes, ROOT, S } from "@/test/history-suite";
import { applyHistoryMigration, CONSENT_VERSION, validateHistoryMigration } from ".";
import { readHistoryFile } from "./workbook";

// 과거 이력 이관 시험 마~사. 퇴사자·반영·동의 (docs/phase0-5b-plan.md). 공통 준비는 src/test/history-suite.ts

const { db, setup, validate, apply, fileWith, chart, employee, expectNoHistory } = historySuite();

describe("마. 퇴사자·재입사·코드", () => {
  it("퇴사자는 오늘 기준 조직도·인원에 나오지 않고, 재직하던 과거 날짜의 조직도·인원에는 나온다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    const past = await chart(c, "2017-06-01");
    expect(past.영업3팀).toEqual([
      "영업본부",
      5,
      expect.arrayContaining(["한퇴사1", "오퇴사2", "서퇴사3", "신퇴사4", "권퇴사5"]),
    ]);
    expect(past["구 개발팀"][1]).toBe(5);
    const now = await chart(c, TODAY);
    expect(now.영업3팀).toBeUndefined();
    const names = JSON.stringify(now);
    expect(names).not.toContain("퇴사");
    const people = await c.run((tx) => employeesAsOf(tx, TODAY));
    expect(people.some((p) => p.empNo.startsWith("R"))).toBe(false);
    // 퇴사 전날까지는 재직, 퇴사일부터는 퇴사
    expect((await employee(c, "R001", "2019-12-30"))?.status).toBe("active");
    expect((await employee(c, "R001", "2019-12-31"))?.status).toBe("terminated");
  });

  it("퇴사자는 로그인 계정이 만들어지지 않는다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    const accounts = await c.run(async (tx) => {
      const r = await findEmployeeByEmpNo(tx, "R001");
      return (await tx.select().from(users)).filter((u) => u.employeeId === r?.id);
    });
    expect(accounts).toEqual([]);
  });

  it("퇴사자 사번이 재직자 사번과 겹치면 오류가 난다", async () => {
    const c = await setup();
    const file = await fileWith(c, (d) => {
      d.retirees[0][0] = "E0003";
    });
    const result = await validate(c, file);
    expect(at(result.errors, S.retirees, 2)[0].message).toMatch(
      /^사번 중복: "E0003"는 재직자 사번입니다/,
    );
  });

  it("과거 코드는 사용 종료일까지만 쓸 수 있고, 그 뒤 날짜 발령에 쓰면 오류가 난다", async () => {
    const c = await setup();
    const { good, bad, row } = await sampleHistoryWithExtraAppointment(c, [
      "E0004",
      "2020-01-01",
      "발령",
      null,
      "주임",
    ]);
    // 두 직렬화가 서로 오염되지 않고 오류 행1개 외 데이터/규모가 같은지 확인한다.
    const normal = await readHistoryFile(good);
    const invalid = await readHistoryFile(bad);
    expect(normal.errors).toEqual([]);
    expect(invalid.errors).toEqual([]);
    expect(normal.parsed).not.toBeNull();
    expect(invalid.parsed).not.toBeNull();
    if (!normal.parsed || !invalid.parsed) throw new Error("합성 이력 파일을 읽을 수 없습니다.");
    const { appointments: normalAppointments, ...normalRest } = normal.parsed;
    const { appointments: invalidAppointments, ...invalidRest } = invalid.parsed;
    expect(invalidRest).toEqual(normalRest);
    expect(normalRest.retirees).toHaveLength(10);
    expect(
      new Set(
        normalAppointments
          .map((entry) => String(entry.cells.사번))
          .filter((empNo) => empNo.startsWith("E")),
      ).size,
    ).toBe(50);
    expect(invalidAppointments.slice(0, -1)).toEqual(normalAppointments);
    expect(invalidAppointments.at(-1)).toMatchObject({
      row,
      cells: { 사번: "E0004", 효력일: "2020-01-01", 구분: "발령", 직급: "주임" },
    });
    expect(prefixes(at((await validate(c, bad)).errors, S.appointments, row))).toEqual(["날짜"]);
    await expectNoHistory(c);
    expect((await apply(c, good)).ok).toBe(true);
    expect((await employee(c, "R001", "2017-01-01"))?.grade?.name).toBe("주임");
    const code = await c.run(async (tx) => (await listCodes(tx)).find((x) => x.name === "주임"));
    expect(code).toMatchObject({ validFrom: "1900-01-01", validTo: "2019-12-31" });
  }, 120_000);

  it("과거 코드 이름이 현재 코드 이름과 겹치면 오류가 난다", async () => {
    const c = await setup();
    const file = await fileWith(c, (d) => {
      d.codes.push(["직급", "G9", "대리", null, null, "2015-12-31"]);
    });
    const result = await validate(c, file);
    // 템플릿에 채워진 지금 코드 "대리"와 파일 안에서도 겹치지만, 이미 등록된 코드와 겹친다는 사유가 있어야 한다
    const issue = result.errors.find((e) => e.sheet === S.codes && e.message.includes("이미 코드"));
    expect(issue?.message).toMatch(/^코드 이름 중복: "대리"은 이미 코드 "G2"로 등록돼 있습니다/);
  });
});

describe("바. 반영과 조회", () => {
  it("반영하면 과거 날짜(예: 2017-06-01) 조직도의 상하 관계·조직 이름·인원이 파일과 같다", async () => {
    const c = await setup();
    const result = await apply(c, await sampleHistoryFile(c));
    expect(result.ok).toBe(true);
    const past = await chart(c, "2017-06-01");
    expect(Object.keys(past).sort()).toEqual(
      [
        ROOT,
        "경영지원본부",
        "인사팀",
        "재무팀",
        "영업본부",
        "국내영업팀",
        "영업2팀",
        "영업3팀",
        "개발실",
        "기획실",
        "구 개발팀",
      ].sort(),
    );
    expect(past.기획실[0]).toBe(ROOT);
    expect(past["구 개발팀"][0]).toBe("기획실");
    expect(past.국내영업팀[0]).toBe("영업본부");
    // 2017-06-01까지 입사한 재직자 수 + 퇴사자 10명
    const hired = (await c.run((tx) => employeesAsOf(tx, BASE_DATE))).filter(
      (p) => p.hireDate <= "2017-06-01",
    ).length;
    const total = Object.values(past).reduce((n, o) => n + (o[1] as number), 0);
    expect(total).toBe(hired + 10);
    // 끝난 겸직: 둘째 사원이 기획실 파트원으로 겸직하던 때
    const chartNode = await c.run(async (tx) =>
      flattenOrgChart(await orgChartAsOf(tx, "2017-06-01")).find((o) => o.name === "기획실"),
    );
    expect(chartNode?.concurrentMembers.map((m) => m.duty?.name)).toEqual(["파트원"]);
  });

  it("현재 조직의 과거 이름·상위 조직 변경이 그 날짜 조직도에 나온다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    expect((await chart(c, "2021-12-31")).국내영업팀).toBeDefined();
    expect((await chart(c, "2022-01-01")).영업1팀).toBeDefined();
    expect((await chart(c, "2022-01-01")).국내영업팀).toBeUndefined();
  });

  it('과거 이력의 가장 이른 날짜 이전 조회만 "이관 전 데이터 없음"이다', async () => {
    const c = await setup();
    expect(await c.run((tx) => dataStartDate(tx))).toBe(BASE_DATE);
    await apply(c, await sampleHistoryFile(c));
    expect(await c.run((tx) => dataStartDate(tx))).toBe("2010-01-01");
    expect(Object.keys(await chart(c, "2009-12-31"))).toEqual([ROOT]);
    expect(Object.keys(await chart(c, "2010-01-01")).length).toBeGreaterThan(1);
  });

  it("반영 중 규칙 위반이 생기면 전부 되돌려지고 아무것도 남지 않는다", async () => {
    const c = await setup();
    // 기준일 뒤 입사 예정자(R001)를 미리 등록: 파일 검사로는 모르고 DB 고유 규칙에서 걸린다
    await c.asHr(async (tx) => {
      const org = flattenOrgChart(await orgChartAsOf(tx, TODAY)).find((o) => o.name === "인사팀");
      const change = await createChange(tx, { kind: "hire", effectiveDate: "2026-12-01" });
      await addHire(tx, change, { empNo: "R001", name: "미래입사", orgId: org?.id as string });
      await confirmChange(tx, change);
    });
    const result = await apply(c, await sampleHistoryFile(c));
    expect(result.ok).toBe(false);
    expect(result.errors.map((e) => e.message)).toEqual(["반영 규칙: 이미 사용 중인 사번입니다."]);
    await expectNoHistory(c);
    expect(Object.keys(await chart(c, "2017-06-01"))).toEqual([ROOT]);
  });

  it("표준 이관을 하지 않은 고객사와 이미 과거 이력 건이 반영된 고객사는 올릴 수 없다", async () => {
    const plain = await setupAuthCompany(db());
    const c = await setup();
    const file = await sampleHistoryFile(c);
    const first = await plain.as("hrAll", (tx) => validateHistoryMigration(tx, { file }));
    expect(first.errors[0].message).toMatch(/^이관 불가: 표준 데이터 이관을 마친 고객사만/);
    await apply(c, file);
    const second = await apply(c, file);
    expect(second.errors[0].message).toBe(
      "이관 불가: 이미 반영된 과거 이력이 있습니다. 다시 올리려면 먼저 되돌리세요.",
    );
  });
});

describe("사. 책임 동의·이벤트", () => {
  it("책임 동의 없이는 반영할 수 없고, 동의하면 사람·시각·문구 판이 감사 로그에 남는다", async () => {
    const c = await setup();
    const file = await sampleHistoryFile(c);
    const refused = await c.asHr((tx) => applyHistoryMigration(tx, { file }));
    expect(refused.errors.map((e) => e.message)).toEqual([
      "책임 동의: 안내에 동의해야 반영할 수 있습니다.",
    ]);
    await expectNoHistory(c);
    const result = await apply(c, file);
    const [log] = await c.asAdmin((tx) =>
      listAuditLogs(tx, { action: "migration.history.apply", targetId: result.changeId }),
    );
    expect(log.actorUserId).toBe(c.users.hrAll);
    expect((log.detail as { consent: { version: string; agreedAt: string } }).consent).toEqual({
      version: CONSENT_VERSION,
      agreedAt: expect.any(String),
    });
  });

  it("반영해도 이벤트가 하나도 나가지 않는다", async () => {
    const c = await setup();
    const before = await c.run((tx) => listEvents(tx));
    await apply(c, await sampleHistoryFile(c));
    expect(await c.run((tx) => listEvents(tx))).toEqual(before);
  });

  it("과거 이력 항목을 정정하면 정정 이력은 남고 정정 이벤트는 나가지 않는다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    const before = await c.run((tx) => listEvents(tx));
    const fact = await c.asHr(async (tx) => {
      const r = await findEmployeeByEmpNo(tx, "R001");
      return (await employeeHistory(tx, r?.id as string)).find((f) => f.dimension === "grade");
    });
    const staff = await c.run(async (tx) => (await listCodes(tx)).find((x) => x.name === "사원"));
    await c.asHr((tx) =>
      correctEmpFact(
        tx,
        fact?.factId as string,
        { codeId: staff?.id },
        { reason: "직급 입력 실수" },
      ),
    );
    expect((await employee(c, "R001", "2017-01-01"))?.grade?.name).toBe("사원");
    expect(await c.asHr((tx) => listCorrections(tx, fact?.factId as string))).toHaveLength(1);
    expect(await c.run((tx) => listEvents(tx))).toEqual(before);
    // 기준일 이후로 옮기는 정정은 안 된다
    await expect(
      c.asHr((tx) =>
        correctEmpFact(
          tx,
          fact?.factId as string,
          { effectiveFrom: BASE_DATE },
          { reason: "시험" },
        ),
      ),
    ).rejects.toThrow("과거 이력은 이관 기준일 전날까지만 고칠 수 있습니다.");
  });
});
