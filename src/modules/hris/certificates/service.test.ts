import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RecordKeys } from "@/config/env";
import * as schema from "@/db/schema";
import { withUser } from "@/modules/auth";
import { addPersonnelAction, correctEmployee } from "@/modules/core-hr";
import { FIELD_KEYS, RecordCards } from "@/modules/hris";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved, hire } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { subscribeForTest } from "@/test/subscription-fixture";
import { decryptCertificate, encryptCertificate } from "./crypto";
import { certificates } from "./schema";
import { Certificates, certificateHash } from "./service";
import { normalizeStamp } from "./stamp";

let t: Awaited<ReturnType<typeof createTestDb>>;
let stamp: Buffer;
beforeAll(async () => {
  t = await createTestDb();
  stamp = await sharp({
    create: { width: 16, height: 16, channels: 4, background: { r: 170, g: 20, b: 20, alpha: 1 } },
  })
    .png()
    .toBuffer();
});
afterAll(() => t.client.close());
const input = { kind: "employment", fields: [], purpose: "", recipient: "" };
async function fresh(configured = true) {
  const c = await setupAuthCompany(t.db);
  await subscribeForTest(t.db, c.tenantId, ["hris"]);
  const keys: RecordKeys = {
    active: "synthetic_a",
    keys: new Map([["synthetic_a", randomBytes(32)]]),
  };
  const store = new Certificates(() => keys);
  if (configured)
    await c.as("hrAll", (tx) =>
      store.configure(
        tx,
        0,
        {
          name: "합성 발급기관",
          representative: "시험 대표",
          address: "시험 회사 주소",
          enabled: true,
          reason: "시험 설정",
        },
        stamp,
      ),
    );
  return { ...c, keys, store };
}
async function issue(
  c: Awaited<ReturnType<typeof fresh>>,
  employee = c.people.a1,
  data = input,
  key = crypto.randomUUID(),
) {
  const preview = await c.as("hrAll", (tx) => c.store.preview(tx, employee, data));
  const id = await c.as("hrAll", (tx) =>
    c.store.issue(tx, employee, data, preview.expected, key, {
      confirmed: true,
      reason: "합성 대행 사유",
    }),
  );
  return { id, preview, key };
}

describe("증명서 발급·원본·권한", () => {
  it("검토 경계: 퇴사 효력일 소속이 바뀌어도 마지막 재직일 담당 HR이 검색·발급한다", async () => {
    const c = await fresh();
    await c.as("hrAll", (tx) =>
      approved(tx, "2026-10-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, { status: "terminated", orgId: c.orgs.marketing }),
      ),
    );
    const found = await c.as("hrSales", (tx) => c.store.targets(tx, "나영업"));
    expect(found.rows.map((p) => p.id)).toContain(c.people.a1);
    const career = { ...input, kind: "career" };
    const preview = await c.as("hrSales", (tx) => c.store.preview(tx, c.people.a1, career));
    expect(preview.snapshot.to).toBe("2026-09-30");
    const id = await c.as("hrSales", (tx) =>
      c.store.issue(tx, c.people.a1, career, preview.expected, crypto.randomUUID(), {
        confirmed: true,
        reason: "마지막 재직일 기준 대행",
      }),
    );
    expect(await c.as("hrSales", (tx) => c.store.detail(tx, id))).toMatchObject({
      employeeId: c.people.a1,
      kind: "career",
    });
    expect((await c.as("lead2", (tx) => c.store.targets(tx, "나영업"))).rows).toHaveLength(0);
    await expect(
      c.as("admin", (tx) => tx.execute(sql`select * from app_certificate_targets('',51,0)`)),
    ).resolves.toMatchObject({ rows: [] });
  });
  it("P17: 카드·직인·유효/취소 문서 교체 후 옛 키 제거·별도 DB 백업 복구", async () => {
    const c = await fresh();
    const records = new RecordCards(() => c.keys);
    await c.as("admin", (tx) =>
      records.configure(tx, 0, Object.fromEntries(FIELD_KEYS.map((k) => [k, true]))),
    );
    await c.as("hrAll", (tx) =>
      records.save(
        tx,
        c.people.a1,
        "bank",
        0,
        [{ bankName: "합성 은행", number: "000001234", holder: "시험 예금주" }],
        "시험",
      ),
    );
    const valid = await issue(c);
    const revoked = await issue(c);
    await c.as("hrAll", (tx) => c.store.revoke(tx, revoked.id, "복구 시험 취소"));
    const before = await c.as("a1", (tx) => c.store.download(tx, valid.id));
    c.keys.keys.set("synthetic_restore", randomBytes(32));
    c.keys.active = "synthetic_restore";
    for (let i = 0; i < 10; i++) {
      const cards = await c.run((tx) => records.rotate(tx, 1));
      const certs = await c.run((tx) => c.store.rotate(tx, 1));
      if (!cards.versions && !cards.requests && !certs.documents && !certs.issuers) break;
    }
    c.keys.keys.delete("synthetic_a");
    expect(await c.run((tx) => c.store.verifyKeys(tx))).toBe(4);
    const backup = await t.client.dumpDataDir("none");
    const restored = new PGlite({ loadDataDir: backup });
    await restored.waitReady;
    try {
      const db = drizzle(restored, { schema });
      const recovered = await withUser(
        db,
        { tenantId: c.tenantId, userId: c.users.a1 },
        (tx) => c.store.download(tx, valid.id),
        { today: TODAY },
      );
      expect(recovered.pdf.equals(before.pdf)).toBe(true);
      const card = await withUser(
        db,
        { tenantId: c.tenantId, userId: c.users.a1 },
        (tx) => records.card(tx, c.people.a1, "bank"),
        { today: TODAY },
      );
      expect(card.sections.find((s) => s.section === "bank")?.rows[0].number).toBe("000001234");
      const detail = await withUser(
        db,
        { tenantId: c.tenantId, userId: c.users.hrAll },
        (tx) => c.store.detail(tx, revoked.id),
        { today: TODAY },
      );
      expect(detail.revocationReason).toBe("복구 시험 취소");
    } finally {
      await restored.close();
    }
  });
  it("검토 보완: 대상 검색/다음 페이지·대장 대상/발급자·본인 상세 최소 응답", async () => {
    const c = await fresh();
    await c.run(async (tx) => {
      for (let i = 0; i < 51; i++)
        await hire(tx, "2024-01-01", { name: `합성대상${i}`, orgId: c.orgs.team1 });
    });
    const first = await c.as("hrSales", (tx) => c.store.targets(tx));
    const next = await c.as("hrSales", (tx) => c.store.targets(tx, "", 2));
    expect(first.more).toBe(true);
    expect(next.rows.length).toBeGreaterThan(0);
    const filtered = await c.as("hrSales", (tx) => c.store.targets(tx, "합성대상50"));
    expect(filtered.rows).toHaveLength(1);
    const custom = { ...input, purpose: "상세 비공개 용도", recipient: "상세 비공개 제출처" };
    const { id } = await issue(c, c.people.a1, custom);
    const own = await c.as("a1", (tx) => c.store.detail(tx, id));
    expect(own.snapshot).not.toHaveProperty("purpose");
    expect(own.snapshot).not.toHaveProperty("recipient");
    const hr = await c.as("hrAll", (tx) => c.store.detail(tx, id));
    expect(hr.snapshot.purpose).toBe(custom.purpose);
    const list = await c.as("hrSales", (tx) => c.store.list(tx, { employee: c.people.a1 }));
    expect(list.rows[0].employeeName).toBe("나영업");
    expect(list.rows[0].issuerName).toBe("아인사");
  });
  it("P1/P2/P11: 전사HR만 설정, 관리자/범위밖/다른고객사 발급 차단", async () => {
    const c = await fresh();
    const other = await fresh();
    await expect(c.as("admin", (tx) => c.store.settings(tx))).rejects.toBeDefined();
    await expect(c.as("hrSales", (tx) => c.store.settings(tx))).rejects.toBeDefined();
    for (const employee of [c.people.m1, other.people.a1])
      await expect(
        c.as("hrSales", (tx) => c.store.preview(tx, employee, input)),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      c.as("exec", (tx) => c.store.preview(tx, c.people.a1, input)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const unconfigured = await fresh(false);
    await expect(
      unconfigured.as("a1", (tx) => unconfigured.store.preview(tx, unconfigured.people.a1, input)),
    ).rejects.toMatchObject({ code: "ISSUER" });
  });
  it("P5/P6/P19: 한글 A4 PDF·제외 항목·마지막 발급본 바이트 유지", async () => {
    const c = await fresh();
    const { id, preview } = await issue(c);
    expect(preview.snapshot).not.toHaveProperty("org");
    expect(preview.snapshot).not.toHaveProperty("empNo");
    expect(preview.snapshot.issuer).not.toHaveProperty("address");
    const first = await c.as("a1", (tx) => c.store.download(tx, id));
    const pdf = await PDFDocument.load(first.pdf);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getSize().width).toBeCloseTo(595.28);
    await c.as("hrAll", (tx) =>
      correctEmployee(tx, c.people.a1, { name: "합성 변경 이름" }, { reason: "시험 정정" }),
    );
    await c.as("hrAll", (tx) =>
      c.store.configure(tx, 1, {
        name: "변경 발급기관",
        representative: "변경 대표",
        address: "",
        enabled: true,
        reason: "교체 시험",
      }),
    );
    const second = await c.as("a1", (tx) => c.store.download(tx, id));
    expect(second.pdf.equals(first.pdf)).toBe(true);
    await expect(c.as("admin", (tx) => c.store.download(tx, id))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
  it("P3/P4: 퇴사 효력일 전날 종료·경력 대행만 허용하고 본인 로그인 차단 유지", async () => {
    const c = await fresh();
    await c.as("hrAll", (tx) =>
      approved(tx, "2026-10-01", (id) =>
        addPersonnelAction(tx, id, c.people.a1, { status: "terminated" }),
      ),
    );
    await expect(
      c.as("hrAll", (tx) => c.store.preview(tx, c.people.a1, input)),
    ).rejects.toMatchObject({ code: "RETIRED" });
    const career = { ...input, kind: "career" };
    const result = await c.as("hrSales", (tx) => c.store.preview(tx, c.people.a1, career));
    expect(result.snapshot.to).toBe("2026-09-30");
    expect(result.snapshot.employed).toBe(false);
    await expect(
      c.as("a1", (tx) => c.store.preview(tx, c.people.a1, career)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      c.as("hrSales", (tx) =>
        c.store.issue(tx, c.people.a1, career, result.expected, crypto.randomUUID(), {
          confirmed: false,
          reason: "시험",
        }),
      ),
    ).rejects.toMatchObject({ code: "DELEGATION" });
  });
  it("P8/P9: 대문자UUID·중복 재시도 한 건·미리보기 뒤 원본 변경 충돌", async () => {
    const c = await fresh();
    const { id, preview, key } = await issue(c, c.people.a1.toUpperCase());
    const duplicate = await c.as("hrAll", (tx) =>
      c.store.issue(tx, c.people.a1, input, preview.expected, key, {
        confirmed: true,
        reason: "합성 대행 사유",
      }),
    );
    expect(duplicate).toBe(id);
    expect((await c.as("hrAll", (tx) => c.store.list(tx))).rows).toHaveLength(1);
    await c.as("hrAll", (tx) =>
      correctEmployee(tx, c.people.a1, { name: "변경 합성 이름" }, { reason: "시험" }),
    );
    await expect(
      c.as("hrAll", (tx) =>
        c.store.issue(tx, c.people.a1, input, preview.expected, crypto.randomUUID(), {
          confirmed: true,
          reason: "시험",
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("P7/P18: 바깥 트랜잭션 실패 시 발급과 감사 롤백·DB 평문 미보관", async () => {
    const c = await fresh();
    const preview = await c.as("hrAll", (tx) => c.store.preview(tx, c.people.a1, input));
    await expect(
      c.as("hrAll", async (tx) => {
        await c.store.issue(tx, c.people.a1, input, preview.expected, crypto.randomUUID(), {
          confirmed: true,
          reason: "시험 비공개 사유",
        });
        throw new Error("의도한 되돌리기");
      }),
    ).rejects.toThrow("의도한");
    expect((await c.as("hrAll", (tx) => c.store.list(tx))).rows).toHaveLength(0);
    const { id } = await issue(c);
    const raw = await c.run((tx) => tx.select().from(certificates).where(eq(certificates.id, id)));
    const audit = await c.run((tx) =>
      tx.execute(sql`select detail from audit_logs where action like 'certificate.%'`),
    );
    for (const value of [JSON.stringify(raw), JSON.stringify(audit.rows)]) {
      expect(value).not.toContain("합성 대행 사유");
      expect(value).not.toContain("시험 대표");
    }
  });
  it("P15: 취소 후 다운로드 금지·취소사유 비공개·직접SQL 상태 변경 거부", async () => {
    const c = await fresh();
    const { id } = await issue(c);
    await expect(
      c.as("hrAll", (tx) =>
        tx
          .update(certificates)
          .set({ status: "revoked", revokedBy: c.users.hrAll, revokedAt: new Date() })
          .where(eq(certificates.id, id)),
      ),
    ).rejects.toBeDefined();
    await c.as("hrSales", (tx) => c.store.revoke(tx, id, "시험 취소 사유"));
    await expect(c.as("a1", (tx) => c.store.download(tx, id))).rejects.toMatchObject({
      code: "REVOKED",
    });
    expect((await c.as("a1", (tx) => c.store.detail(tx, id))).revocationReason).toBeNull();
    await expect(c.as("hrAll", (tx) => c.store.revoke(tx, id, "중복"))).rejects.toMatchObject({
      code: "FINAL",
    });
  });
  it("P13/P14: 공개 확인은 최소 메타데이터/원본해시 일치만, 번호별 제한 공유", async () => {
    const c = await fresh();
    const { id } = await issue(c);
    const [row] = await c.run((tx) =>
      tx.select().from(certificates).where(eq(certificates.id, id)),
    );
    const ip = certificateHash("합성 IP 제한 키");
    for (let i = 0; i < 6; i++) {
      const r = await t.db.execute(
        sql`select app_verify_certificate(${row.verificationHash},${ip},${row.pdfHash}) as result`,
      );
      const result = r.rows[0].result as Record<string, unknown>;
      if (i === 5) expect(result).toEqual({ limited: true });
      else {
        expect(result.matches).toBe(true);
        expect(Object.keys(result).sort()).toEqual(
          ["issuer", "issuedOn", "kind", "matches", "status"].sort(),
        );
      }
    }
  });
  it("P16/P17: 인증값 변조 거부·키 교체 후 이전 키 없이 동일 원본 조회", async () => {
    const c = await fresh();
    const { id } = await issue(c);
    const before = await c.as("a1", (tx) => c.store.download(tx, id));
    c.keys.keys.set("synthetic_b", randomBytes(32));
    c.keys.active = "synthetic_b";
    await c.run((tx) => c.store.rotate(tx));
    c.keys.keys.delete("synthetic_a");
    expect((await c.as("a1", (tx) => c.store.download(tx, id))).pdf.equals(before.pdf)).toBe(true);
    const address = { tenant: c.tenantId, subject: c.people.a1, id, purpose: "document" as const };
    const encrypted = encryptCertificate({ value: "합성" }, address, c.keys);
    expect(() =>
      decryptCertificate(encrypted, { ...address, purpose: "revocation" }, c.keys),
    ).toThrow("보호된");
  });
  it("P12: 위장PNG·과대 치수·손상 이미지 거부", async () => {
    await expect(normalizeStamp(Buffer.from("<svg/>"))).rejects.toMatchObject({ code: "STAMP" });
    await expect(normalizeStamp(stamp.subarray(0, 20))).rejects.toMatchObject({ code: "STAMP" });
    const big = await sharp({ create: { width: 513, height: 1, channels: 4, background: "red" } })
      .png()
      .toBuffer();
    await expect(normalizeStamp(big)).rejects.toMatchObject({ code: "STAMP" });
  });
});
