import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RecordKeys } from "@/config/env";
import * as schema from "@/db/schema";
import { assignRole, removeRole, withContext, withUser } from "@/modules/auth";
import { addPersonnelAction } from "@/modules/core-hr";
import { changeEndDate, listPeriods } from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { subscribeForTest } from "@/test/subscription-fixture";
import { FIELD_KEYS, RecordCards, seal, unseal } from ".";
import { cardRequests, cardVersions } from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.client.close());
async function fresh(enabled = true) {
  const c = await setupAuthCompany(t.db);
  await subscribeForTest(t.db, c.tenantId, ["hris"]);
  const keys: RecordKeys = { active: "sample_a", keys: new Map([["sample_a", randomBytes(32)]]) };
  const store = new RecordCards(() => keys);
  if (enabled)
    await c.as("admin", (tx) =>
      store.configure(tx, 0, Object.fromEntries(FIELD_KEYS.map((key) => [key, true]))),
    );
  return { ...c, store, keys };
}
const bank = (number = "000-0000-001") => [
  { bankName: "합성 은행", number, holder: "합성 예금주" },
];
const saveBank = async (c: Awaited<ReturnType<typeof fresh>>) =>
  c.as("hrAll", (tx) => c.store.save(tx, c.people.a1, "bank", 0, bank(), "비공개 시험 사유"));

describe("인사기록카드 권한·수집·정확성", () => {
  it("P4/P12: 초기 모두 꺼짐, 관리자만 설정하고 관리자는 카드 값을 볼 수 없다", async () => {
    const c = await fresh(false);
    expect(
      Object.values((await c.as("admin", (tx) => c.store.settings(tx))).enabled).every((v) => !v),
    ).toBe(true);
    await expect(saveBank(c)).rejects.toMatchObject({ code: "DISABLED" });
    await expect(
      c.as("hrAll", (tx) => c.store.configure(tx, 0, { "bank.number": true })),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(c.as("admin", (tx) => c.store.card(tx, c.people.a1))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
  it("P1: 타 고객사 조회·수정·직접 외래키 참조를 막는다", async () => {
    const c = await fresh();
    const other = await fresh();
    await expect(c.as("hrAll", (tx) => c.store.card(tx, other.people.a1))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      c.as("hrAll", (tx) => c.store.save(tx, other.people.a1, "bank", 0, bank(), "시험")),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      c.run((tx) =>
        tx.insert(cardVersions).values({
          employeeId: other.people.a1,
          section: "bank",
          version: 1,
          sealed: seal(
            {},
            {
              tenant: c.tenantId,
              employee: other.people.a1,
              section: "bank",
              version: "1",
              purpose: "version",
            },
            c.keys,
          ),
        }),
      ),
    ).rejects.toBeDefined();
  });
  it("P2/P3: 범위 HR의 리더·경영진 역할이 카드 범위를 넓히지 않는다", async () => {
    const c = await fresh();
    await c.as("lead2", (tx) => c.store.card(tx, c.people.m1));
    await expect(c.as("lead2", (tx) => c.store.card(tx, c.people.b1))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await c.run((tx) => assignRole(tx, c.users.hrSales, { role: "executive" }));
    await expect(c.as("hrSales", (tx) => c.store.card(tx, c.people.m1))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(c.as("lead1", (tx) => c.store.card(tx, c.people.a1))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
  it("P3/P5: 본인 조회는 마스킹, 명시적 전체 보기만 평문을 돌려준다", async () => {
    const c = await fresh();
    await saveBank(c);
    const hidden = await c.as("a1", (tx) => c.store.card(tx, c.people.a1));
    expect(JSON.stringify(hidden)).not.toContain("0000000001");
    const full = await c.as("a1", (tx) => c.store.card(tx, c.people.a1, "bank"));
    expect(full.sections.find((s) => s.section === "bank")?.rows[0].number).toBe("0000000001");
    await expect(
      c.as("a1", (tx) => c.store.save(tx, c.people.a1, "bank", 1, bank(), "시험")),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("P9: 달력 날짜·열거값·월·상한·알 수 없는 필드를 검증한다", async () => {
    const c = await fresh();
    for (const rows of [
      [{ birthDate: "2026-02-30" }],
      [{ birthDate: "0000-01-01" }],
      [{ birthDate: "2099-01-01" }],
      [{ sex: "constructor" }],
      [{ rrn: "수집 제외" }],
      [{ phone: "02-1234-5678" }],
      [{ personalEmail: "not-an-email" }],
      [{ address: "제어문자\u0007포함" }],
    ]) {
      await expect(
        c.as("hrAll", (tx) => c.store.save(tx, c.people.a1, "basic", 0, rows, "시험")),
      ).rejects.toMatchObject({ code: "INPUT" });
    }
    await expect(
      c.as("hrAll", (tx) =>
        c.store.save(
          tx,
          c.people.a1,
          "education",
          0,
          [{ name: "합성 학교", fromMonth: "2020-13" }],
          "시험",
        ),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });
    await expect(
      c.as("hrAll", (tx) =>
        c.store.save(
          tx,
          c.people.a1,
          "family",
          0,
          Array.from({ length: 51 }, () => ({ name: "합성" })),
          "시험",
        ),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });
  });
  it("P4/P16: 꺼진 필드는 응답에서 숨기고 부분 수정 시 기존 값은 유지한다", async () => {
    const c = await fresh();
    await saveBank(c);
    const full = await c.as("hrAll", (tx) => c.store.card(tx, c.people.a1, "bank"));
    const id = full.sections.find((s) => s.section === "bank")?.rows[0].id;
    await c.as("admin", (tx) => c.store.configure(tx, 1, { "bank.holder": false }));
    await c.as("hrAll", (tx) =>
      c.store.save(tx, c.people.a1, "bank", 1, [{ id, number: "0000000002" }], "부분 수정"),
    );
    expect(
      JSON.stringify(await c.as("a1", (tx) => c.store.card(tx, c.people.a1, "bank"))),
    ).not.toContain("합성 예금주");
    await c.as("admin", (tx) => c.store.configure(tx, 2, { "bank.holder": true }));
    expect(
      JSON.stringify(await c.as("a1", (tx) => c.store.card(tx, c.people.a1, "bank"))),
    ).toContain("합성 예금주");
  });
  it("P5/P18: DB·일반 감사에 평문 값과 사유를 중복 저장하지 않는다", async () => {
    const c = await fresh();
    await saveBank(c);
    const stored = await c.run((tx) =>
      tx.execute(sql`select row_to_json(v) as data from hr_card_versions v`),
    );
    const audit = await c.run((tx) =>
      tx.execute(sql`select detail from audit_logs where action like 'record.%'`),
    );
    for (const text of [JSON.stringify(stored.rows), JSON.stringify(audit.rows)]) {
      expect(text).not.toContain("합성 예금주");
      expect(text).not.toContain("비공개 시험 사유");
      expect(text).not.toContain("0000000001");
    }
  });
  it("P8: 버전 충돌과 외부 트랜잭션 실패는 덮어쓰기·부분 감사를 남기지 않는다", async () => {
    const c = await fresh();
    await saveBank(c);
    await expect(saveBank(c)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      c.as("hrAll", async (tx) => {
        await c.store.save(tx, c.people.a1, "bank", 1, bank("0000000002"), "실패 시험");
        throw new Error("의도한 되돌리기");
      }),
    ).rejects.toThrow("의도한");
    expect(
      (await c.as("hrAll", (tx) => c.store.history(tx, c.people.a1))).filter(
        (v) => v.section === "bank",
      ),
    ).toHaveLength(1);
  });
  it("P3/P16: 구성원 SQL은 현재 버전만 읽고 HR은 제거된 이전 행을 확인한다", async () => {
    const c = await fresh();
    await saveBank(c);
    await c.as("hrAll", (tx) => c.store.save(tx, c.people.a1, "bank", 1, [], "현재 카드에서 제거"));
    expect(await c.as("a1", (tx) => tx.select().from(cardVersions))).toHaveLength(1);
    expect(await c.as("admin", (tx) => tx.select().from(cardVersions))).toHaveLength(0);
    const history = await c.as("hrAll", (tx) => c.store.history(tx, c.people.a1, "bank"));
    expect(history[0].after).toEqual([]);
    expect(history[0].before).toHaveLength(1);
  });
  it("P10/P17: 퇴사자 HR 정정은 허용하되 퇴사자 본인 사용은 막는다", async () => {
    const c = await fresh();
    await saveBank(c);
    await c.as("hrAll", (tx) =>
      approved(tx, "2026-10-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, { status: "terminated" }),
      ),
    );
    await c.as("hrAll", (tx) =>
      c.store.save(tx, c.people.a1, "bank", 1, bank("0000000002"), "퇴사자 오류 정정"),
    );
    await expect(c.as("a1", (tx) => c.store.card(tx, c.people.a1))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(c.as("admin", (tx) => c.store.me(tx))).resolves.toBeNull();
  });
});

describe("변경 요청", () => {
  it("P10/P14: 요청 뒤 HR 역할 회수·구독 종료 시 승인과 조회를 재검사한다", async () => {
    const c = await fresh();
    const id = await c.as("a1", (tx) =>
      c.store.request(tx, c.people.a1, "bank", 0, bank(), "조건 변경 시험"),
    );
    await c.run((tx) => removeRole(tx, c.users.hrSales, "hr"));
    await expect(c.as("hrSales", (tx) => c.store.decide(tx, id, "approved"))).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
    await withContext(
      t.db,
      c.tenantId,
      { kind: "system" },
      async (tx) => {
        const [period] = await listPeriods(tx);
        await changeEndDate(tx, {
          subscriptionId: period.id,
          endDate: TODAY,
          reason: "시험 구독 종료",
        });
      },
      { today: TODAY },
    );
    const opts = { today: "2026-10-31" };
    await expect(c.as("hrAll", (tx) => c.store.decide(tx, id, "approved"), opts)).rejects.toThrow(
      "구독",
    );
    await expect(c.as("a1", (tx) => c.store.card(tx, c.people.a1), opts)).rejects.toThrow("구독");
  });
  it("독립 검토: 대문자 사원·요청 UUID도 같은 암호화 주소로 처리한다", async () => {
    const c = await fresh();
    await c.as("hrAll", (tx) =>
      c.store.save(tx, c.people.a1.toUpperCase(), "bank", 0, bank(), "정규화 시험"),
    );
    expect(
      (await c.as("a1", (tx) => c.store.card(tx, c.people.a1, "bank"))).sections.find(
        (s) => s.section === "bank",
      )?.rows,
    ).toHaveLength(1);
    const id = await c.as("a1", (tx) =>
      c.store.request(tx, c.people.a1.toUpperCase(), "bank", 1, bank("0000000002"), "정규화 요청"),
    );
    await c.as("hrAll", (tx) => c.store.requestDetail(tx, id.toUpperCase(), true));
    await c.as("hrAll", (tx) => c.store.decide(tx, id.toUpperCase(), "approved"));
    await c.run((tx) => c.store.rotate(tx));
  });
  it("독립 검토: 직접 SQL로 원본·이력·감사 없이 승인 상태만 바꿀 수 없다", async () => {
    const c = await fresh();
    const id = await c.as("a1", (tx) =>
      c.store.request(tx, c.people.a1, "bank", 0, bank(), "직접 SQL 시험"),
    );
    await c.as("admin", (tx) => c.store.configure(tx, 1, { "bank.number": false }));
    await expect(
      c.as("hrAll", (tx) =>
        tx
          .update(cardRequests)
          .set({ status: "approved", reviewedBy: c.users.hrAll, reviewedAt: new Date() })
          .where(eq(cardRequests.id, id)),
      ),
    ).rejects.toBeDefined();
    expect((await c.as("a1", (tx) => c.store.requestDetail(tx, id))).status).toBe("pending");
  });
  it("P7/P15: 승인 전 원본 불변, 중복 대기·중복 승인을 거부한다", async () => {
    const c = await fresh();
    const id = await c.as("a1", (tx) =>
      c.store.request(tx, c.people.a1, "bank", 0, bank(), "요청 사유"),
    );
    expect(
      (await c.as("a1", (tx) => c.store.card(tx, c.people.a1, "bank"))).sections.find(
        (s) => s.section === "bank",
      )?.rows,
    ).toEqual([]);
    await expect(
      c.as("a1", (tx) => c.store.request(tx, c.people.a1, "bank", 0, bank(), "중복")),
    ).rejects.toMatchObject({ code: "PENDING" });
    await c.as("hrSales", (tx) => c.store.decide(tx, id, "approved"));
    expect((await c.as("a1", (tx) => c.store.requestDetail(tx, id, true))).status).toBe("approved");
    await expect(c.as("hrAll", (tx) => c.store.decide(tx, id, "approved"))).rejects.toMatchObject({
      code: "FINAL",
    });
  });
  it("P7: 반려·취소·재요청을 처리하고 원본에 반려 내용을 반영하지 않는다", async () => {
    const c = await fresh();
    let id = await c.as("a1", (tx) => c.store.request(tx, c.people.a1, "bank", 0, bank(), "요청"));
    await c.as("hrAll", (tx) => c.store.decide(tx, id, "rejected", "비공개 반려 사유"));
    expect((await c.as("a1", (tx) => c.store.requestDetail(tx, id, true))).decision).toBe(
      "비공개 반려 사유",
    );
    id = await c.as("a1", (tx) => c.store.request(tx, c.people.a1, "bank", 0, bank(), "다시 요청"));
    await c.as("a1", (tx) => c.store.decide(tx, id, "cancelled"));
    await expect(c.as("a1", (tx) => c.store.decide(tx, id, "cancelled"))).rejects.toMatchObject({
      code: "FINAL",
    });
    expect(
      (await c.as("a1", (tx) => c.store.card(tx, c.people.a1, "bank"))).sections.find(
        (s) => s.section === "bank",
      )?.version,
    ).toBe(0);
  });
  it("P14: 설정 끄기·원본 변경 후 승인을 막고 요청 사유도 숨긴다", async () => {
    const c = await fresh();
    const id = await c.as("a1", (tx) =>
      c.store.request(tx, c.people.a1, "bank", 0, bank(), "요청 번호 0000000001"),
    );
    await c.as("admin", (tx) => c.store.configure(tx, 1, { "bank.number": false }));
    await expect(c.as("hrAll", (tx) => c.store.decide(tx, id, "approved"))).rejects.toMatchObject({
      code: "DISABLED",
    });
    expect(
      JSON.stringify(await c.as("a1", (tx) => c.store.requestDetail(tx, id, true))),
    ).not.toContain("0000000001");
    await c.as("admin", (tx) => c.store.configure(tx, 2, { "bank.number": true }));
    await saveBank(c);
    await expect(c.as("hrAll", (tx) => c.store.decide(tx, id, "approved"))).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
  it("P15: HR의 자기 요청 승인과 SQL 우회 승인을 막는다", async () => {
    const c = await fresh();
    const id = await c.as("hrAll", (tx) =>
      c.store.request(tx, c.people.hrAll, "bank", 0, bank(), "본인 요청"),
    );
    await expect(c.as("hrAll", (tx) => c.store.decide(tx, id, "approved"))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      c.as("hrAll", (tx) =>
        tx
          .update(cardRequests)
          .set({ status: "approved", reviewedBy: c.users.hrAll, reviewedAt: new Date() })
          .where(eq(cardRequests.id, id)),
      ),
    ).rejects.toBeDefined();
  });
  it("P3/P18: 관리자와 범위 밖 HR에게 요청 내용·대기 수를 공개하지 않는다", async () => {
    const c = await fresh();
    const id = await c.as("m2", (tx) =>
      c.store.request(
        tx,
        c.people.m2,
        "family",
        0,
        [{ relation: "기타", name: "합성 가족" }],
        "가족 요청",
      ),
    );
    expect((await c.as("hrSales", (tx) => c.store.requests(tx))).pending).toBe(0);
    for (const user of ["admin", "hrSales"] as const)
      await expect(c.as(user, (tx) => c.store.requestDetail(tx, id, true))).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    expect(JSON.stringify(await c.as("m2", (tx) => c.store.requestDetail(tx, id)))).not.toContain(
      "합성 가족",
    );
  });
});

describe("암호화·교체·복구", () => {
  it("P6/P13: nonce 재사용 없이 암호화하고 키·태그·고객사·사원·항목·버전 바꿔치기를 거부한다", () => {
    const keys = { active: "sample", keys: new Map([["sample", randomBytes(32)]]) };
    const a = {
      tenant: "합성 회사",
      employee: "합성 사원",
      section: "bank",
      version: "1",
      purpose: "version" as const,
    };
    const value = seal({ rows: bank() }, a, keys);
    expect(seal({ rows: bank() }, a, keys).nonce).not.toBe(value.nonce);
    for (const changed of [
      { tenant: "다른 회사" },
      { employee: "다른 사원" },
      { section: "family" },
      { version: "2" },
    ])
      expect(() => unseal(value, { ...a, ...changed }, keys)).toThrow("보호된 정보");
    expect(() => unseal({ ...value, tag: randomBytes(16).toString("base64") }, a, keys)).toThrow(
      "보호된 정보",
    );
    expect(() => unseal(value, a, { active: "sample", keys: new Map() })).toThrow("보호된 정보");
  });
  it("P6: 현재·이전·요청·반려 사유 교체와 백업 복구를 시험한다", async () => {
    const c = await fresh();
    await saveBank(c);
    const id = await c.as("a1", (tx) =>
      c.store.request(tx, c.people.a1, "bank", 1, bank("0000000002"), "교체 요청"),
    );
    await c.as("hrAll", (tx) => c.store.decide(tx, id, "rejected", "교체 반려"));
    c.keys.keys.set("sample_b", randomBytes(32));
    c.keys.active = "sample_b";
    for (let i = 0; i < 10; i++) {
      const result = await c.run((tx) => c.store.rotate(tx, 1));
      if (!result.versions && !result.requests) break;
    }
    c.keys.keys.delete("sample_a");
    expect((await c.as("a1", (tx) => c.store.requestDetail(tx, id, true))).decision).toBe(
      "교체 반려",
    );
    const backup = await t.client.dumpDataDir("none");
    const restored = new PGlite({ loadDataDir: backup });
    await restored.waitReady;
    try {
      const db = drizzle(restored, { schema });
      const card = await withUser(
        db,
        { tenantId: c.tenantId, userId: c.users.a1 },
        (tx) => c.store.card(tx, c.people.a1, "bank"),
        { today: TODAY },
      );
      expect(card.sections.find((s) => s.section === "bank")?.rows[0].number).toBe("0000000001");
    } finally {
      await restored.close();
    }
  });
  it("기본 인적사항 연락처 4항목은 정규화·암호화·마스킹되며 contactFor는 권한·구독·설정을 지킨다", async () => {
    const c = await fresh();
    await c.as("hrAll", (tx) =>
      c.store.save(
        tx,
        c.people.a1,
        "basic",
        0,
        [
          {
            birthDate: "1995-03-10",
            phone: "+82 10-5555-6666",
            address: "서울시 합성구 테스트로 12",
            personalEmail: "personal@synthetic.test",
            emergencyContact: "합성가족(배우자) 010-7777-8888",
          },
        ],
        "연락처 등록",
      ),
    );
    const masked = await c.as("a1", (tx) => c.store.card(tx, c.people.a1));
    const maskedRow = masked.sections.find((s) => s.section === "basic")?.rows[0];
    expect(maskedRow).toMatchObject({
      birthDate: "1995-03-10",
      phone: "••••",
      address: "••••",
      personalEmail: "••••",
      emergencyContact: "••••",
    });
    expect(JSON.stringify(masked)).not.toMatch(/5555|테스트로|personal@synthetic|7777/);
    const full = await c.as("a1", (tx) => c.store.card(tx, c.people.a1, "basic"));
    expect(full.sections.find((s) => s.section === "basic")?.rows[0]).toMatchObject({
      birthDate: "1995-03-10",
      phone: "010-5555-6666",
      address: "서울시 합성구 테스트로 12",
      personalEmail: "personal@synthetic.test",
      emergencyContact: "합성가족(배우자) 010-7777-8888",
    });
    const stored = await c.run((tx) =>
      tx.execute(sql`select row_to_json(v) as data from hr_card_versions v`),
    );
    expect(JSON.stringify(stored.rows)).not.toMatch(/5555|테스트로|personal@synthetic|7777/);
    // history도 기본 조회는 연락처 4항목을 마스킹하고 reveal: "basic"에서만 평문과 열람 감사를 남긴다.
    const histMasked = await c.as("hrAll", (tx) => c.store.history(tx, c.people.a1));
    expect(histMasked.find((h) => h.section === "basic")?.after[0]).toMatchObject({
      phone: "••••",
      address: "••••",
      personalEmail: "••••",
      emergencyContact: "••••",
    });
    const histFull = await c.as("hrAll", (tx) => c.store.history(tx, c.people.a1, "basic"));
    expect(histFull.find((h) => h.section === "basic")?.after[0]).toMatchObject({
      phone: "010-5555-6666",
      personalEmail: "personal@synthetic.test",
    });
    await expect(
      c.as("hrAll", (tx) => c.store.history(tx, c.people.a1, "invalid" as "basic")),
    ).rejects.toMatchObject({ code: "INPUT" });
    // contactFor: 본인·담당 HR만 읽고, HR 열람 시 감사를 남기며, 관리자·범위 밖 HR·미구독은 unavailable, 키 오류는 error(fail-closed).
    expect(
      await c.as("a1", (tx) => c.store.contactFor(tx, c.people.a1, ["phone", "personalEmail"])),
    ).toEqual({
      status: "ok",
      phone: "01055556666",
      personalEmail: "personal@synthetic.test",
    });
    expect(
      await c.as("hrAll", (tx) => c.store.contactFor(tx, c.people.a1, ["phone", "personalEmail"])),
    ).toEqual({
      status: "ok",
      phone: "01055556666",
      personalEmail: "personal@synthetic.test",
    });
    const contactViews = await c.run((tx) =>
      tx.execute(
        sql`select action, detail from audit_logs where tenant_id = ${c.tenantId} and action in ('record.view', 'record.history')`,
      ),
    );
    expect(JSON.stringify(contactViews.rows)).toContain('"source":"econtract"');
    expect(JSON.stringify(contactViews.rows)).toContain('"section":"basic"');
    expect(await c.as("admin", (tx) => c.store.contactFor(tx, c.people.a1))).toEqual({
      status: "unavailable",
    });
    expect(await c.as("lead1", (tx) => c.store.contactFor(tx, c.people.a1))).toEqual({
      status: "unavailable",
    });
    expect(await c.as("hrSales", (tx) => c.store.contactFor(tx, c.people.m1))).toEqual({
      status: "unavailable",
    });
    // 저장된 카드 복호화 키가 잘못되면 unavailable이 아니라 error(fail-closed)를 돌려준다.
    const wrongKeys = new RecordCards(() => ({
      active: "other",
      keys: new Map([["other", randomBytes(32)]]),
    }));
    expect(await c.as("a1", (tx) => wrongKeys.contactFor(tx, c.people.a1))).toEqual({
      status: "error",
    });
    // 미구독 회사는 unavailable을 돌려준다.
    const unsub = await setupAuthCompany(t.db);
    expect(await unsub.as("a1", (tx) => c.store.contactFor(tx, unsub.people.a1))).toEqual({
      status: "unavailable",
    });
    await c.as("admin", (tx) =>
      c.store.configure(tx, 1, {
        "basic.phone": false,
        "basic.address": false,
        "basic.personalEmail": false,
        "basic.emergencyContact": false,
      }),
    );
    expect(
      await c.as("a1", (tx) => c.store.contactFor(tx, c.people.a1, ["phone", "personalEmail"])),
    ).toEqual({
      status: "ok",
      phone: null,
      personalEmail: null,
    });
    const plainOnly = await c.as("hrAll", (tx) => c.store.card(tx, c.people.a1));
    expect(plainOnly.sections.find((s) => s.section === "basic")).toMatchObject({
      revealed: true,
      canEdit: true,
    });
  });
});
