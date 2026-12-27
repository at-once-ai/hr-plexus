import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { listAuditLogs, withContext } from "@/modules/auth";
import {
  correctEmpFact,
  employeeHistory,
  findEmployeeByEmpNo,
  historyInfo,
  listCodes,
} from "@/modules/core-hr";
import { changes } from "@/modules/core-hr/schema";
import {
  BASE_DATE,
  currentOrgNumbers,
  historyData,
  makeHistoryFile,
  sampleHistoryFile,
  setupMigratedCompany,
} from "@/test/history-fixture";
import { type Company, historySuite, ROOT } from "@/test/history-suite";
import {
  applyHistoryMigration,
  historyStatus,
  historyTemplate,
  revertHistoryMigration,
  validateHistoryMigration,
} from ".";

// 과거 이력 이관 시험 아~카. 되돌리기·권한·가이드·성능 (docs/phase0-5b-plan.md). 공통 준비는 src/test/history-suite.ts

const { db, setup, validate, apply, fileWith, chart, employee, expectNoHistory } = historySuite();

describe("아. 되돌리기", () => {
  async function correctOne(c: Company) {
    const fact = await c.asHr(async (tx) => {
      const r = await findEmployeeByEmpNo(tx, "R002");
      return (await employeeHistory(tx, r?.id as string)).find((f) => f.dimension === "grade");
    });
    const staff = await c.run(async (tx) => (await listCodes(tx)).find((x) => x.name === "사원"));
    await c.asHr((tx) =>
      correctEmpFact(tx, fact?.factId as string, { codeId: staff?.id }, { reason: "입력 실수" }),
    );
  }

  it("되돌리면 그 건의 조직 이력·사원 이력·퇴사자·과거 코드가 모두 없어지고 과거 날짜 조회가 반영 전과 같다", async () => {
    const c = await setup();
    const before = [await chart(c, "2017-06-01"), await chart(c, BASE_DATE)];
    const codes = await c.run((tx) => listCodes(tx));
    await apply(c, await sampleHistoryFile(c));
    await c.asHr((tx) => revertHistoryMigration(tx, { reason: "파일 전체 다시 작성" }));
    await expectNoHistory(c);
    expect([await chart(c, "2017-06-01"), await chart(c, BASE_DATE)]).toEqual(before);
    expect(await c.run((tx) => listCodes(tx))).toEqual(codes);
    expect(await employee(c, "E0001", "2018-06-01")).toBeNull();
    const [change] = await c
      .run((tx) => tx.select().from(changes))
      .then((all) => all.filter((x) => x.kind === "history"));
    expect(change.status).toBe("cancelled");
  });

  it("되돌리기 전에 그 데이터에 한 정정 건수가 표시되고, 사유가 없으면 되돌릴 수 없다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    await correctOne(c);
    const status = await c.asHr((tx) => historyStatus(tx));
    expect(status.history).toMatchObject({ from: "2010-01-01", corrections: 1 });
    await expect(c.asHr((tx) => revertHistoryMigration(tx, { reason: "  " }))).rejects.toThrow(
      "되돌리는 사유를 입력하세요.",
    );
    expect(await c.run((tx) => historyInfo(tx))).not.toBeNull();
  });

  it("되돌린 뒤 같은 퇴사자 사번이 든 고친 파일을 다시 올려 반영할 수 있다", async () => {
    const c = await setup();
    const file = await sampleHistoryFile(c);
    await apply(c, file);
    await c.asHr((tx) => revertHistoryMigration(tx, { reason: "다시 올림" }));
    const again = await apply(c, file);
    expect(again.errors).toEqual([]);
    expect((await employee(c, "R001", "2017-01-01"))?.org?.name).toBe("영업3팀");
  });

  it("되돌리기가 감사 로그에 남는다", async () => {
    const c = await setup();
    const result = await apply(c, await sampleHistoryFile(c));
    await correctOne(c);
    await c.asHr((tx) => revertHistoryMigration(tx, { reason: "파일 오류" }));
    const logs = await c.asAdmin((tx) => listAuditLogs(tx, { targetId: result.changeId }));
    const revert = logs.find((l) => l.action === "migration.history.revert");
    expect(revert).toMatchObject({
      actorUserId: c.users.hrAll,
      detail: { reason: "파일 오류", corrections: 1 },
    });
    expect(logs.some((l) => l.action === "change.cancel")).toBe(true);
  });
});

describe("자. 권한·보관·제한", () => {
  it("전사 범위 HR만 템플릿·검증·반영·되돌리기를 할 수 있다. 지정 범위 HR, 시스템 관리자, 경영진, 구성원은 거부되고 감사 로그에 남는다", async () => {
    const c = await setup();
    const file = await sampleHistoryFile(c);
    for (const user of ["hrSales", "admin", "exec", "member"] as const) {
      const denied = "전사 범위 HR 담당자만 할 수 있습니다.";
      await expect(
        c.as(user, (tx) => historyTemplate(tx)),
        user,
      ).rejects.toThrow(denied);
      await expect(c.as(user, (tx) => validateHistoryMigration(tx, { file }))).rejects.toThrow(
        denied,
      );
      await expect(
        c.as(user, (tx) => applyHistoryMigration(tx, { file, consent: true })),
      ).rejects.toThrow(denied);
      await expect(
        c.as(user, (tx) => revertHistoryMigration(tx, { reason: "시험" })),
      ).rejects.toThrow(denied);
    }
    const denied = await c.asAdmin((tx) => listAuditLogs(tx, { action: "access.denied" }));
    expect(
      denied.filter(
        (d) => (d.detail as { attempted: string }).attempted === "migration.history.apply",
      ),
    ).toHaveLength(4);
    await expectNoHistory(c);
  });

  it("원본 파일 내용은 DB에 남지 않는다", async () => {
    const c = await setup();
    await validate(
      c,
      await fileWith(c, (d) => {
        d.retirees[0][1] = null;
      }),
    );
    await apply(c, await sampleHistoryFile(c));
    const logs = await c.asAdmin((tx) => listAuditLogs(tx, {}));
    const history = logs.filter((l) => l.action.startsWith("migration.history."));
    expect(history.map((l) => [l.action, (l.detail as { errors: number }).errors])).toEqual([
      ["migration.history.apply", 0],
      ["migration.history.validate", 1],
    ]);
    const text = JSON.stringify(history);
    expect(text).not.toContain("퇴사1");
    expect(text).not.toContain("R001");
    // 사원·조직·코드 외에 파일 내용을 담는 곳이 없다(건 제목도 고정 문구)
    const titles = await c.run(async (tx) =>
      (await tx.select().from(changes)).filter((x) => x.kind === "history").map((x) => x.title),
    );
    expect(titles).toEqual(["과거 이력 이관"]);
  });

  it("과거 이력 데이터는 다른 고객사에서 보이지 않는다", async () => {
    const c = await setup();
    await apply(c, await sampleHistoryFile(c));
    const other = await setup();
    await other.run(async (tx) => {
      expect(await findEmployeeByEmpNo(tx, "R001")).toBeNull();
      expect((await listCodes(tx)).some((x) => x.name === "주임")).toBe(false);
      expect(await historyInfo(tx)).toBeNull();
    });
    expect(Object.keys(await chart(other, "2017-06-01"))).toEqual([ROOT]);
    const cross = await withContext(
      db(),
      other.tenantId,
      { kind: "user", userId: c.users.hrAll },
      (tx) => tx.select().from(changes),
    );
    expect(cross).toEqual([]);
  });

  it("10MB를 넘거나 퇴사자 5,000명·발령 이력 50,000행을 넘는 파일은 거부된다", async () => {
    const c = await setup();
    const huge = await validate(c, new Uint8Array(10 * 1024 * 1024 + 1));
    expect(huge.errors.map((e) => e.message)).toEqual([
      "크기 제한: 파일은 10MB까지 올릴 수 있습니다.",
    ]);
    const many = await fileWith(c, (d) => {
      for (let i = d.retirees.length; i <= 5000; i++)
        d.retirees.push([`X${i}`, "가상", "2015-01-01"]);
      for (let i = d.appointments.length; i <= 50000; i++) d.appointments.push(["E0001"]);
    });
    const result = await validate(c, many);
    expect(result.ok).toBe(false);
    const limits = result.errors.filter((e) => e.message.startsWith("크기 제한"));
    expect(limits.map((e) => e.message)).toEqual([
      "크기 제한: 퇴사자는 5,000명까지 올릴 수 있습니다.",
      "크기 제한: 발령 이력은 50,000행까지 올릴 수 있습니다.",
    ]);
  }, 300_000);
});

describe("차. 가이드", () => {
  it('가이드의 "자주 나는 오류" 표에 있는 오류 문구가 실제 검증이 내는 문구와 같다', () => {
    // 오류 문구는 "분류: 설명" 형식이다. 가이드 표의 첫 열(분류)과 이관 코드가 쓰는 분류가 같아야 한다.
    const guide = readFileSync("docs/migration-guide.md", "utf8");
    const section = guide.slice(guide.indexOf("## 자주 나는 오류"));
    const documented = new Set([...section.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]));
    const dir = "src/modules/migration";
    const source = readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => readFileSync(`${dir}/${f}`, "utf8"))
      // 파일을 여는 단계의 문구는 다른 업무와 함께 쓰는 곳에 있다.
      .concat(readFileSync("src/lib/workbook.ts", "utf8"))
      .join("\n");
    // 프로그램 오류(사용자에게 보이지 않음)는 뺀다
    const internal = new Set(["알 수 없는 코드 종류"]);
    const used = new Set(
      [...source.matchAll(/["`]([가-힣][가-힣 ]{0,15}): /g)]
        .map((m) => m[1])
        .filter((m) => !internal.has(m)),
    );
    expect([...documented].sort()).toEqual([...used].sort());
  });
});

describe("카. 성능 (참고 측정)", () => {
  it("재직자 1,000명·퇴사자 1,000명·발령 이력 20,000행 파일의 검증 시간과 반영 시간을 측정한다", async () => {
    const c = await setupMigratedCompany(db(), 1000);
    const template = new Uint8Array(await c.asHr((tx) => historyTemplate(tx)));
    const data = historyData(await currentOrgNumbers(template), 1000, 1000);
    // 재직자마다 입사 다음 달부터 직무를 번갈아 바꾸고 마지막에 원래 직무로 돌린다
    const jobs = ["인사", "영업", "소프트웨어 개발"];
    const hires = data.appointments.filter((r) => String(r[0]).startsWith("E") && r[2] === "입사");
    for (const h of hires) {
      const start = new Date(`${h[1]}T00:00:00Z`);
      const extra: string[] = [];
      for (let m = 1; m <= 24; m++) {
        const d = new Date(start);
        d.setUTCMonth(d.getUTCMonth() + m, 15);
        const iso = d.toISOString().slice(0, 10);
        if (iso >= "2026-06-01") break;
        extra.push(iso);
      }
      extra.forEach((iso, i) => {
        const job = i === extra.length - 1 ? h[7] : jobs[i % 3];
        data.appointments.push([h[0], iso, "발령", null, null, null, null, job, null]);
      });
    }
    const file = await makeHistoryFile(template, data);
    let started = performance.now();
    const checked = await validate(c, file);
    const validateMs = performance.now() - started;
    expect(checked.errors).toEqual([]);
    started = performance.now();
    const applied = await apply(c, file);
    const applyMs = performance.now() - started;
    expect(applied.ok).toBe(true);
    console.log(
      `[성능] 과거 이력 발령 ${data.appointments.length.toLocaleString()}행·퇴사자 1,000명·재직자 1,000명: ` +
        `파일 ${(file.byteLength / 1024 / 1024).toFixed(1)}MB, 검증 ${(validateMs / 1000).toFixed(1)}초(반영 시험 포함), ` +
        `반영 ${(applyMs / 1000).toFixed(1)}초`,
    );
  }, 600_000);
});
