import { eq, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Tx } from "@/db/client";
import { disableUser, recordAudit } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import type { TransactionalEmail } from "@/modules/email/sender";
import { fillSheet, line, setupBulk } from "@/test/bulk-fixture";
import { createTestDb } from "@/test/db";
import { contractBatchViews, contractViews, notifyBatchEmployees, notifyBatchSigner } from ".";
import { splitCommon } from "./batch-view";
import {
  contractBatchDeliveries,
  contractBatches,
  contractDeliveries,
  contractDrafts,
  contractRequests,
  contractSignatures,
} from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.client.close();
});
const DRAWN = { type: "drawn", strokes: [[10, 10, 60, 80, 120, 40, 200, 150, 320, 60]] };
type Ctx = Awaited<ReturnType<typeof setupBulk>>;
const documentsOf = (batch: string) =>
  t.db.select().from(contractDrafts).where(eq(contractDrafts.batchId, batch));
const messages = (result: Awaited<ReturnType<Ctx["check"]>>) => {
  if (result.ok) throw new Error("문제가 있어야 한다");
  return result.problems.map((p) => `${p.row}/${p.column}/${p.message}`).join("\n");
};
async function signer(c: Ctx) {
  const exec = await c.open("exec");
  const { code } = await c.enroll(exec);
  const sign = async (id: string, over: Record<string, unknown> = {}) => {
    const { digest } = await c.as("exec", (tx) => c.signing.batch(tx, id));
    const input = { ...c.input(id, { signature: DRAWN, code: code() }), digest, ...over };
    return exec.run((tx, s) => c.signing.signBatch(tx, s, input, c.client));
  };
  return { exec, code, sign };
}

it("양식을 채워 검사하면 저장하지 않고 사람별 내용을 돌려주고, 요청하면 전원이 요청된다", async () => {
  const c = await setupBulk(t.db);
  const file = await fillSheet(c.blank, c.lines);
  const checked = await c.check(file);
  if (!checked.ok) throw new Error(messages(checked));
  expect(checked.rows.map((r) => [r.row, r.system["직원 이름"], r.values["월 임금"]])).toEqual([
    [2, "나영업", "3000000"],
    [3, "바마케", "3100000"],
    [4, "김일팀", "3200000"],
  ]);
  // 비운 칸에는 모두 같은 내용이 들어간다.
  expect(checked.rows[1].values["근무 장소"]).toBe("합성 사업장");
  expect(checked.rows[0].system).toMatchObject({ 소속: "영업1팀", "회사 서명자": "차대표" });
  expect(await t.db.select().from(contractBatches)).toEqual([]);

  const confirm = { digest: checked.digest, amounts: true, duplicates: false };
  const request = (over: object = {}, options: object = {}) =>
    c.as("hrAll", (tx) =>
      c.bulk.request(tx, file, { ...c.options, ...options }, { ...confirm, ...over }),
    );
  await expect(request({ amounts: false })).rejects.toMatchObject({ code: "INPUT" });
  await expect(request({ digest: "0".repeat(64) })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(request({}, { days: 8 })).rejects.toMatchObject({ code: "CONFLICT" });
  const { id, count } = await request();
  expect(count).toBe(3);
  const documents = await documentsOf(id);
  expect(documents.map((d) => [d.status, d.revision, d.template])).toEqual(
    Array(3).fill(["requested", 1, "employment-v2"]),
  );
  const view = await c.as("hrAll", (tx) => contractBatchViews.get(tx, id));
  expect(view).toMatchObject({ size: 3, dueOn: "2026-11-06", companyMail: null });
  expect(view.rows).toHaveLength(3);
  const one = await c.as("hrAll", (tx) => c.drafts.get(tx, documents[0].id));
  expect(one).toMatchObject({ batchId: id, status: "requested", missing: [] });
  // 저장한 값은 암호화하고 감사에는 내용이 없다.
  const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, id));
  expect(logs.map((l) => l.action)).toContain("econtract.batch.create");
  expect(JSON.stringify([documents, logs])).not.toMatch(/3100000|합성 사업장|바마케/);
});

it("줄마다 틀린 곳을 모두 모아 알려 주고 하나라도 틀리면 등록하지 않는다", async () => {
  const c = await setupBulk(t.db);
  const [[a1], [m2, m2Name], [lead1]] = c.people;
  const b1 = c.empNo(c.people2.b1);
  const file = await fillSheet(c.blank, [
    line(a1, "나영엽", 3_000_000),
    line(m2, m2Name, 3_000_000, { "월 임금": null }),
    line(m2, m2Name, 3_000_000),
    line("없는사번", "누구", 3_000_000),
    line(b1, "라영업", 3_000_000),
    line(lead1, "김일팀", 3_000_000, { "월 임금": 3000000.5, "계약 시작일": "2026-02-30" }),
    line(c.empNo(c.people2.exec), "차대표", 3_000_000),
    line("", "", 1, { "직원 이름": "이름만" }),
  ]);
  const text = messages(await c.check(file));
  for (const expected of [
    "2/직원 이름/이 사번의 이름과 다릅니다.",
    "3/월 임금/꼭 있어야 하는 내용입니다.",
    "4/사번/3행과 같은 사번입니다.",
    "5/사번/내 권한 범위의 재직·휴직자 중에 이 사번이 없습니다.",
    "6/사번/이 직원은 쓸 수 있는 계정이 없어 서명할 수 없습니다.",
    "7/월 임금/1원 이상",
    "7/계약 시작일/2027-01-04처럼 실제 날짜로",
    "8/사번/회사 서명자 본인의 계약은",
    "9/사번/사번을 적으세요.",
  ])
    expect(text).toContain(expected);
  await expect(
    c.as("hrAll", (tx) =>
      c.bulk.request(tx, file, c.options, { digest: "", amounts: true, duplicates: true }),
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(
    await t.db.select().from(contractBatches).where(eq(contractBatches.tenantId, c.tenantId)),
  ).toEqual([]);
});

it("셀 형식: 쉼표 금액·수식 결과·점 날짜는 읽고, 오류·합친 칸·글꼴에 없는 글자는 막는다", async () => {
  const c = await setupBulk(t.db);
  const [[a1, name]] = c.people;
  const good = await c.check(
    await fillSheet(c.blank, [
      line(a1, name, 0, {
        "월 임금": "3,000,000원",
        "계약 시작일": new Date("2027-01-04T00:00:00Z"),
        "직원 주소": { formula: 'A2&"번지"', result: "수식 번지" },
        "담당 업무": { richText: [{ text: "영업 " }, { text: "지원" }] },
      }),
    ]),
  );
  if (!good.ok) throw new Error(messages(good));
  expect(good.rows[0].values).toMatchObject({
    "월 임금": "3000000",
    "계약 시작일": "2027-01-04",
    "직원 주소": "수식 번지",
    "담당 업무": "영업 지원",
  });
  // 시각·비율·참거짓처럼 보이는 모양과 값이 다른 칸, 숨긴 행은 조용히 받지 않는다.
  const shapes = messages(
    await c.check(
      await fillSheet(
        c.blank,
        [
          line(a1, name, 3_000_000),
          line(...c.people[1], 3_000_000, { "담당 업무": true, "직원 주소": 0.1 }),
          line(...c.people[2], 3_000_000),
        ],
        (ws) => {
          const at = (label: string) => {
            let found = 0;
            ws.getRow(1).eachCell((cell, column) => {
              if (cell.value === label) found = column;
            });
            return found;
          };
          const time = ws.getCell(2, at("근무시간"));
          time.value = 0.375;
          time.numFmt = "h:mm";
          ws.getCell(3, at("직원 주소")).numFmt = "0%";
          ws.getCell(3, at("월 임금")).numFmt = "0%";
          ws.getRow(4).hidden = true;
        },
      ),
    ),
  );
  for (const expected of [
    "2/근무시간/엑셀에 보이는 모양",
    "3/담당 업무/엑셀에 보이는 모양",
    "3/직원 주소/엑셀에 보이는 모양",
    "3/월 임금/엑셀에 보이는 모양",
    "4/null/숨긴 행",
  ])
    expect(shapes).toContain(expected);
  expect(shapes.split("\n")).toHaveLength(5);
  const rest = messages(
    await c.check(
      await fillSheet(c.blank, [line(a1, name, 3_000_000)], (ws) => {
        for (let r = 3; r < 300; r++) ws.getCell(r, 2).value = { formula: 'IF(A3="","",A3)' };
        for (const [column, format, value] of [
          [9, "GENERAL", 25],
          [10, "0", 3.7],
        ] as const) {
          ws.getCell(2, column).value = value;
          ws.getCell(2, column).numFmt = format;
        }
      }),
    ),
  ).split("\n");
  // 수식만 끌어 둔 행은 인원으로 세지 않고 행마다 한 번만 알린다.
  expect(rest.filter((r) => r.includes("/null/수식만 있는 행"))).toHaveLength(50);
  expect(rest.filter((r) => r.startsWith("2/"))).toEqual([
    expect.stringContaining("엑셀에 보이는 모양"),
  ]);
  const bad = messages(
    await c.check(
      await fillSheet(
        c.blank,
        [
          line(a1, name, 1, {
            "월 임금": { error: "#N/A" } as unknown as ExcelJS.CellValue,
            "직원 주소": { formula: "Z9" } as ExcelJS.CellValue,
          }),
          line(...c.people[1], 3_000_000, { "담당 업무": "영업 🚀" }),
          line(...c.people[2], 3_000_000),
        ],
        (ws) => ws.mergeCells("A4:B4"),
      ),
    ),
  );
  for (const expected of [
    "2/월 임금/수식 오류",
    "2/직원 주소/수식의 결과",
    "U+1F680",
    "4/사번/합친 칸",
  ])
    expect(bad).toContain(expected);
});

it("양식이 다르거나 너무 많거나 엑셀이 아니면 받지 않는다", async () => {
  const c = await setupBulk(t.db);
  const [[a1, name]] = c.people;
  const one = [line(a1, name, 3_000_000)];
  const refused = async (file: Uint8Array, message: string, over: object = {}) =>
    expect(c.check(file, over)).rejects.toMatchObject({
      code: "INPUT",
      message: expect.stringContaining(message),
    });
  await refused(new Uint8Array([1, 2, 3, ...Array(40).fill(0)]), "엑셀(.xlsx) 파일을 읽을 수 없");
  await refused(await fillSheet(c.blank, []), "한 줄에 한 명씩");
  await refused(
    await fillSheet(c.blank, one, (ws) => {
      ws.getCell(1, 3).value = "비고";
    }),
    "서식에 없거나 겹친 열: 비고",
  );
  await refused(
    await fillSheet(c.blank, one, (ws) => {
      ws.getColumn(3).hidden = true;
    }),
    "숨긴 열을 펼친 뒤",
  );
  // 끝에 자료를 덧붙여 압축 크기 확인을 피하는 파일은 열지 않는다.
  const padded = new Uint8Array(c.blank.length + 70 * 1024);
  padded.set(c.blank);
  await refused(padded, "엑셀(.xlsx) 파일을 읽을 수 없");
  await refused(await fillSheet(c.blank, Array(201).fill(one[0])), "200명까지");
  const good = await fillSheet(c.blank, one);
  await refused(good, "금액은 엑셀에", { common: { "월 임금": "3000000" } });
  await refused(good, "요청하는 사람이 회사 서명자", { companySignerId: c.users.hrAll });
  await refused(good, "서명 기한은", { days: 31 });
  await refused(good, "이름을 80자", { companySignerId: c.users.admin });
  // HR이 아니면 양식도 받을 수 없다.
  for (const user of ["a1", "exec"] as const) {
    await expect(c.as(user, (tx) => c.bulk.sheet(tx, "employment"))).rejects.toThrow();
    await expect(c.as(user, (tx) => c.bulk.check(tx, good, c.options))).rejects.toThrow();
  }
  // 지정 범위 HR은 범위 안의 직원만 올릴 수 있다.
  const scoped = await c.as("hrSales", async (tx) =>
    c.bulk.check(tx, await fillSheet(c.blank, c.lines), c.options),
  );
  expect(messages(scoped)).toBe("3/사번/내 권한 범위의 재직·휴직자 중에 이 사번이 없습니다.");
  // 선택 항목이 있는 서식도 양식을 만들고 다시 읽을 수 있다.
  for (const kind of ["fixed-term", "salary", "executive"] as const) {
    const { file } = await c.as("hrAll", (tx) => c.bulk.sheet(tx, kind));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(file) as unknown as ArrayBuffer);
    expect(wb.getWorksheet("계약")?.getCell("A1").value).toBe("사번");
  }
});

it("진행 중인 같은 종류의 계약이 있으면 알리고 확인을 받아야 요청된다", async () => {
  const c = await setupBulk(t.db);
  await c.requested();
  const file = await fillSheet(c.blank, c.lines);
  const checked = await c.check(file);
  if (!checked.ok) throw new Error(messages(checked));
  expect(checked.rows.map((r) => r.open)).toEqual([true, false, false]);
  const request = (duplicates: boolean) =>
    c.as("hrAll", (tx) =>
      c.bulk.request(tx, file, c.options, { digest: checked.digest, amounts: true, duplicates }),
    );
  await expect(request(false)).rejects.toMatchObject({ code: "INPUT" });
  expect((await request(true)).count).toBe(3);
  // 단추를 두 번 누른 것처럼 같은 확인으로 다시 요청하면 거절한다.
  await expect(request(true)).rejects.toMatchObject({ code: "CONFLICT" });
});

it("회사 서명자는 공통 본문과 전원의 변동 내용을 보고 한 번에 서명한다", async () => {
  const c = await setupBulk(t.db);
  const id = await c.requestedBatch();
  const { exec, sign } = await signer(c);
  expect(await c.as("exec", (tx) => c.signing.batches(tx))).toEqual([
    {
      id,
      template: "employment-v2",
      requestedOn: expect.any(String),
      dueOn: "2026-11-06",
      waiting: 3,
    },
  ]);
  const view = await c.as("exec", (tx) => c.signing.batch(tx, id));
  expect(view).toMatchObject({ size: 3, waiting: 3, name: "차대표" });
  const { shared, varying } = splitCommon(view.content, view.rows);
  expect(varying.map((f) => f.name)).toEqual(["월 임금", "임금 구성과 계산 방법", "직원 주소"]);
  expect(shared["근무 장소"]).toBe("합성 사업장");
  expect(shared["월 임금"]).toContain("사람마다 다름");
  // 당사자가 아니면 볼 수 없다.
  for (const user of ["hrAll", "a1", "admin"] as const)
    await expect(c.as(user, (tx) => c.signing.batch(tx, id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  await expect(sign(id, { digest: "0".repeat(64) })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(sign(id, { consent: false })).rejects.toMatchObject({ code: "INPUT" });
  await expect(sign(id, { password: "wrong-pass-1" })).rejects.toMatchObject({
    code: "WRONG_PASSWORD",
  });
  c.advance(30);
  const documents = await documentsOf(id);
  expect(await sign(id)).toEqual({ id, signed: 3 });
  expect((await documentsOf(id)).map((d) => d.status)).toEqual(Array(3).fill("company_signed"));
  // 서명 기록은 계약마다 따로 있고 해시도 다르다.
  const rounds = await Promise.all(
    documents.map((d) => c.as("hrAll", (tx) => c.signing.rounds(tx, d.id))),
  );
  expect(new Set(rounds.map(([r]) => r.signatures[0].hash)).size).toBe(3);
  expect(rounds[0][0].signatures[0]).toMatchObject({ batch: id, name: "차대표" });
  expect(await c.as("exec", (tx) => c.signing.batches(tx))).toEqual([]);
  await expect(sign(id)).rejects.toMatchObject({ code: "CONFLICT" });
  // 직원은 자기 계약서를 하나씩 보고 서명한다.
  const mine = documents.find((d) => d.employeeId === c.people2.a1)?.id ?? "";
  const member = await c.open("a1");
  expect(await member.run((tx, s) => c.signing.sign(tx, s, c.input(mine), c.client))).toMatchObject(
    { completed: true },
  );
  expect(exec.session.userId).toBe(c.users.exec);
});

it("거절·취소·고친 계약과 서명할 수 없는 사람은 빠지고, 화면을 연 뒤 바뀌면 멈춘다", async () => {
  const c = await setupBulk(t.db);
  const id = await c.requestedBatch();
  const { sign, code, exec } = await signer(c);
  const documents = await documentsOf(id);
  const of = (employee: string) => documents.find((d) => d.employeeId === employee)?.id ?? "";
  const { digest } = await c.as("exec", (tx) => c.signing.batch(tx, id));
  await c.as("exec", (tx) => c.signing.decline(tx, of(c.people2.a1), 1, "금액 확인 필요"));
  await expect(
    exec.run((tx, s) =>
      c.signing.signBatch(
        tx,
        s,
        { ...c.input(id, { signature: DRAWN, code: code() }), digest },
        c.client,
      ),
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  // 고쳐서 다시 요청한 계약은 묶음에서 빠지고 따로 서명한다.
  const declined = await c.as("hrAll", (tx) => c.drafts.get(tx, of(c.people2.a1)));
  const { values, confirmed } = declined.snapshot;
  await c.as("hrAll", (tx) =>
    c.drafts.revise(tx, declined.id, 1, { values: { ...values, "월 임금": "9000000" }, confirmed }),
  );
  await c.as("hrAll", (tx) => c.drafts.request(tx, declined.id, 2, 7));
  await c.as("admin", (tx) => disableUser(tx, c.users.lead1));
  const view = await c.as("exec", (tx) => c.signing.batch(tx, id));
  expect([view.waiting, view.rows.length]).toEqual([1, 2]);
  expect(await sign(id)).toEqual({ id, signed: 1 });
  expect(Object.fromEntries((await documentsOf(id)).map((d) => [d.id, d.status]))).toEqual({
    [of(c.people2.a1)]: "requested",
    [of(c.people2.m2)]: "company_signed",
    [of(c.people2.lead1)]: "requested",
  });
});

it("HR은 끝나지 않은 요청을 사유 하나로 모두 취소하고, 범위 밖 계약은 건드리지 못한다", async () => {
  const c = await setupBulk(t.db);
  const id = await c.requestedBatch();
  for (const user of ["exec", "a1", "admin"] as const)
    await expect(c.as(user, (tx) => c.signing.recallBatch(tx, id, "합성"))).rejects.toThrow();
  await expect(c.as("hrAll", (tx) => c.signing.recallBatch(tx, id, " "))).rejects.toMatchObject({
    code: "INPUT",
  });
  // 영업 범위 HR에게는 두 명만 보인다.
  expect((await c.as("hrSales", (tx) => contractBatchViews.get(tx, id))).rows).toHaveLength(2);
  expect(await c.as("hrSales", (tx) => c.signing.recallBatch(tx, id, "잘못 올림"))).toMatchObject({
    recalled: 2,
  });
  expect(await c.as("hrAll", (tx) => c.signing.recallBatch(tx, id, "잘못 올림"))).toMatchObject({
    recalled: 1,
  });
  await expect(c.as("hrAll", (tx) => c.signing.recallBatch(tx, id, "또"))).rejects.toMatchObject({
    code: "CONFLICT",
  });
  const [first] = await documentsOf(id);
  expect((await c.as("hrAll", (tx) => contractViews.summary(tx, first.id)))?.status).toBe(
    "recalled",
  );
  await expect(c.as("lead2", (tx) => contractBatchViews.get(tx, id))).resolves.toMatchObject({
    rows: [expect.objectContaining({ employeeName: "바마케" })],
  });
  for (const user of ["exec", "a1", "admin"] as const) {
    await expect(c.as(user, (tx) => contractBatchViews.get(tx, id))).rejects.toThrow();
    expect(await c.as(user, (tx) => tx.select().from(contractBatches))).toEqual([]);
  }
});

it("회사 서명자에게는 한 통, 직원에게는 한 명씩 보내고 실패한 사람에게만 다시 보낸다", async () => {
  const c = await setupBulk(t.db);
  const id = await c.requestedBatch();
  const { sign } = await signer(c);
  const sent: TransactionalEmail[] = [];
  const sender = (fail: string[] = []) => ({
    sender: async (message: TransactionalEmail) => {
      if (fail.includes(message.to)) throw new Error("합성 전송 실패");
      sent.push(message);
      return "mocked" as const;
    },
  });
  type User = Parameters<typeof c.as>[0];
  const run =
    (user: User) =>
    <T>(fn: (tx: Tx) => Promise<T>) =>
      c.as(user, fn);
  expect(await notifyBatchSigner(run("a1"), id, sender())).toBeNull();
  expect(await notifyBatchSigner(run("hrAll"), id, sender([c.email("exec")]))).toBe("failed");
  await expect(notifyBatchSigner(run("hrAll"), id, { ...sender(), resend: true })).rejects.toThrow(
    "1분 뒤",
  );
  await t.db
    .update(contractBatchDeliveries)
    .set({ attemptedAt: sql`now() - interval '2 minutes'` });
  expect(await notifyBatchSigner(run("hrAll"), id, { ...sender(), resend: true })).toBe("mocked");
  expect(sent.map((m) => m.to)).toEqual([c.email("exec")]);
  expect(sent[0].text).toContain(`/econtract/received/batch/${id}`);
  // 회사가 서명하기 전에는 직원에게 보낼 것이 없다.
  expect(await notifyBatchEmployees(run("hrAll"), id, sender())).toEqual({ sent: 0, failed: 0 });
  await sign(id);
  sent.length = 0;
  expect(await notifyBatchEmployees(run("exec"), id, sender([c.email("m2")]))).toEqual({
    sent: 2,
    failed: 1,
  });
  // 방금 실패한 사람은 1분 뒤에만, 받은 사람은 다시 보내지 않는다.
  expect(await notifyBatchEmployees(run("hrAll"), id, sender())).toEqual({ sent: 0, failed: 0 });
  await t.db.update(contractDeliveries).set({ attemptedAt: sql`now() - interval '2 minutes'` });
  sent.length = 0;
  for (const user of ["a1", "admin"] as const)
    expect(await notifyBatchEmployees(run(user), id, sender())).toEqual({ sent: 0, failed: 0 });
  expect(await notifyBatchEmployees(run("hrAll"), id, sender())).toEqual({ sent: 1, failed: 0 });
  expect(sent.map((m) => m.to)).toEqual([c.email("m2")]);
  expect(JSON.stringify(sent)).not.toMatch(/바마케|3,?100,?000/);
  const { rows, companyMail } = await c.as("hrAll", (tx) => contractBatchViews.get(tx, id));
  expect([companyMail?.status, ...rows.map((r) => r.mail)]).toEqual(Array(4).fill("mocked"));
});

it("직접 SQL로도 일부만 등록하거나, 남의 묶음에 넣거나, 요청자가 서명자가 될 수 없다", async () => {
  const c = await setupBulk(t.db);
  const id = await c.requestedBatch();
  const batch = (over: object = {}) => ({
    id: crypto.randomUUID(),
    template: "employment-v2",
    companySignerId: c.users.exec,
    size: 1,
    dueOn: "2026-11-06",
    createdBy: c.users.hrAll,
    ...over,
  });
  const insert = (over: object = {}, audit = true) =>
    c.as("hrAll", async (tx) => {
      const values = batch(over);
      await tx.insert(contractBatches).values(values);
      if (audit)
        await recordAudit(tx, {
          action: "econtract.batch.create",
          targetType: "econtract_batch",
          targetId: values.id,
        });
    });
  // 빈 묶음은 커밋되지 않고, 요청자와 서명자가 같거나 201명이면 들어가지 않는다.
  for (const over of [
    {},
    { companySignerId: c.users.hrAll },
    { size: 201 },
    { createdBy: c.users.exec },
  ])
    await expect(insert(over), JSON.stringify(over)).rejects.toThrow();
  const [existing] = await documentsOf(id);
  // 커밋 전 검사를 앞당겨 끝내도 정한 인원보다 더 넣을 수 없다.
  const file = await fillSheet(c.blank, c.lines);
  const checked = await c.check(file);
  if (!checked.ok) throw new Error(messages(checked));
  const more = (extra: boolean) =>
    c.as("hrAll", async (tx) => {
      const made = await c.bulk.request(tx, file, c.options, {
        digest: checked.digest,
        amounts: true,
        duplicates: true,
      });
      await tx.execute(sql`set constraints all immediate`);
      if (!extra) throw new Error("여기까지는 정상");
      await tx.insert(contractDrafts).values({
        id: crypto.randomUUID(),
        batchId: made.id,
        employeeId: c.people2.divHead,
        employeeUserId: c.users.divHead,
        companySignerId: c.users.exec,
        template: "employment-v2",
        revision: 1,
        createdBy: c.users.hrAll,
      });
    });
  await expect(more(false)).rejects.toThrow("여기까지는 정상");
  await expect(more(true)).rejects.toMatchObject({
    cause: expect.objectContaining({ message: "Invalid contract batch member" }),
  });
  await expect(
    c.as("hrAll", (tx) =>
      tx.insert(contractDrafts).values({
        id: crypto.randomUUID(),
        batchId: id,
        employeeId: existing.employeeId,
        employeeUserId: existing.employeeUserId,
        companySignerId: existing.companySignerId,
        template: existing.template,
        revision: 1,
        createdBy: c.users.hrAll,
      }),
    ),
  ).rejects.toThrow();
  for (const act of [
    (tx: Tx) => tx.update(contractDrafts).set({ batchId: null }),
    (tx: Tx) => tx.update(contractBatches).set({ size: 1 }),
    (tx: Tx) => tx.delete(contractBatches),
    (tx: Tx) => tx.delete(contractBatchDeliveries),
  ])
    await expect(c.as("hrAll", act)).rejects.toThrow();
  // 다른 고객사에서는 보이지 않는다.
  const other = await setupBulk(t.db);
  await expect(other.as("hrAll", (tx) => contractBatchViews.get(tx, id))).rejects.toThrow();
  await expect(other.as("exec", (tx) => other.signing.batch(tx, id))).rejects.toThrow();
  expect(await t.db.select().from(contractSignatures)).toEqual(expect.any(Array));
  expect(
    (await t.db.select().from(contractRequests)).filter((r) => r.documentId === existing.id),
  ).toHaveLength(1);
});
