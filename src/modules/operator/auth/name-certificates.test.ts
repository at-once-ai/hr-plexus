import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { operatorKeys, operatorNetworkConfig, type RecordKeys } from "@/config/env";
import { tenants } from "@/db/tenants";
import { orgFacts } from "@/modules/core-hr/schema";
import { Certificates, certificateHash } from "@/modules/hris/certificates";
import {
  certificateIssuer,
  certificateIssuerVersions,
  certificates,
} from "@/modules/hris/certificates/schema";
import { setupAuthCompany } from "@/test/auth-fixture";
import { createTestDb } from "@/test/db";
import { subscribeForTest } from "@/test/subscription-fixture";
import { OperatorAuthentication, provisionOperator } from "./service";

let t: Awaited<ReturnType<typeof createTestDb>>;
let stamp: Buffer;
const initial = new Date("2026-12-12T00:00:00Z");
const password = "name-boundary-test-1234";
const input = {
  kind: "employment",
  fields: ["address"],
  purpose: "합성 시험",
  recipient: "합성 제출처",
};
const issuer = {
  name: "합성 독립 발급기관",
  representative: "시험 대표",
  address: "합성 발급기관 주소",
  enabled: true,
  reason: "P12 합성 시험 설정",
};
const keys = operatorKeys({
  OPERATOR_ACTIVE_KEY_VERSION: "test",
  OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ test: randomBytes(32).toString("base64") }),
});
const network = operatorNetworkConfig({
  OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
  OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
});

beforeAll(async () => {
  t = await createTestDb();
  stamp = await sharp({
    create: { width: 16, height: 16, channels: 4, background: { r: 170, g: 20, b: 20, alpha: 1 } },
  })
    .png()
    .toBuffer();
});
afterAll(async () => {
  await t?.client.close();
});

async function fixture() {
  const c = await setupAuthCompany(t.db);
  await subscribeForTest(t.db, c.tenantId, ["hris"]);
  const recordKeys: RecordKeys = {
    active: "synthetic",
    keys: new Map([["synthetic", randomBytes(32)]]),
  };
  // 실제 PDF 렌더러·암호화·고객사 권한 문맥을 사용한다.
  const store = new Certificates(() => recordKeys);
  await c.as("hrAll", (tx) => store.configure(tx, 0, issuer, stamp));
  let now = new Date(initial);
  const email = `${randomUUID()}@operator.test`;
  const created = await provisionOperator(t.db, email, now);
  const parts = randomBytes(8).toString("hex").match(/.{4}/g)?.join(":");
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": `2001:db8:${parts}::1`,
  });
  const auth = new OperatorAuthentication(t.db, { keys: () => keys, network, now: () => now });
  const code = (secret: string) =>
    new TOTP({ secret, digits: 6, period: 30 }).generate({ timestamp: now.getTime() });
  const first = await auth.login({ email, password: created.temporaryPassword }, headers);
  const setup = await auth.beginEnrollment(first.token, password, headers);
  const enrolled = await auth.finishEnrollment(setup.token, code(setup.secret), headers);
  now = new Date(now.getTime() + 30_000);
  const reauth = await auth.reauthenticate(enrolled.token, password, code(setup.secret), headers);
  const renameInput = {
    name: `합성 변경 고객사 ${randomUUID()}`,
    reason: "P12 표시 이름만 변경",
    expectedVersion: 1,
    confirmDuplicateName: false,
  };
  const rename = (requestKey: string) =>
    auth.renameTenant(reauth.token, c.tenantId, requestKey, renameInput);
  async function issue() {
    const preview = await c.as("hrAll", (tx) => store.preview(tx, c.people.a1, input));
    return c.as("hrAll", (tx) =>
      store.issue(tx, c.people.a1, input, preview.expected, randomUUID(), {
        confirmed: true,
        reason: "P12 합성 대행 발급",
      }),
    );
  }
  async function retained(id: string) {
    return {
      document: await t.db.select().from(certificates).where(eq(certificates.id, id)),
      pointer: await t.db
        .select()
        .from(certificateIssuer)
        .where(eq(certificateIssuer.tenantId, c.tenantId)),
      versions: await t.db
        .select()
        .from(certificateIssuerVersions)
        .where(eq(certificateIssuerVersions.tenantId, c.tenantId))
        .orderBy(certificateIssuerVersions.version),
      orgs: await t.db
        .select()
        .from(orgFacts)
        .where(eq(orgFacts.tenantId, c.tenantId))
        .orderBy(orgFacts.id),
    };
  }
  return { ...c, store, issue, rename, renameInput, retained };
}

describe("운영사 P12 표시 이름과 증명서 원본 경계", () => {
  test("운영사 표시 이름 변경 후에도 기존 PDF 바이트·해시·발급기관 원본과 조직 이력을 보존한다", async () => {
    const c = await fixture();
    const id = await c.issue();
    const before = await c.as("a1", (tx) => c.store.download(tx, id));
    const detail = await c.as("hrAll", (tx) => c.store.detail(tx, id));
    const settings = await c.as("hrAll", (tx) => c.store.settings(tx));
    const retained = await c.retained(id);
    expect((await PDFDocument.load(before.pdf)).getPageCount()).toBe(1);
    expect(detail.snapshot.issuer).toEqual({
      name: issuer.name,
      representative: issuer.representative,
      address: issuer.address,
    });
    const changed = await c.rename(randomUUID());
    expect(changed).toMatchObject({ name: c.renameInput.name, version: 2 });
    const [tenant] = await t.db.select().from(tenants).where(eq(tenants.id, c.tenantId));
    expect(tenant).toMatchObject({ name: c.renameInput.name, nameVersion: 2 });
    const after = await c.as("a1", (tx) => c.store.download(tx, id));
    expect(after.pdf.equals(before.pdf)).toBe(true);
    expect(certificateHash(after.pdf)).toBe(retained.document[0].pdfHash);
    expect(await c.as("hrAll", (tx) => c.store.detail(tx, id))).toEqual(detail);
    expect(await c.as("hrAll", (tx) => c.store.settings(tx))).toEqual(settings);
    expect(await c.retained(id)).toEqual(retained);
  });

  test("이름 변경 재전송과 오래된 버전 거부 후에도 기존 PDF를 보존하고 새 발급에 기존 발급기관 설정을 쓴다", async () => {
    const c = await fixture();
    const id = await c.issue();
    const original = await c.as("a1", (tx) => c.store.download(tx, id));
    const retained = await c.retained(id);
    const requestKey = randomUUID();
    const changed = await c.rename(requestKey);
    await expect(c.rename(requestKey)).resolves.toEqual(changed);
    await expect(c.rename(randomUUID())).rejects.toThrow("다른 요청에서 바뀌었습니다.");
    const [tenant] = await t.db.select().from(tenants).where(eq(tenants.id, c.tenantId));
    expect(tenant).toMatchObject({ name: c.renameInput.name, nameVersion: 2 });
    const nextId = await c.issue();
    expect(nextId).not.toBe(id);
    const nextDetail = await c.as("hrAll", (tx) => c.store.detail(tx, nextId));
    expect(nextDetail.snapshot.issuer).toEqual({
      name: issuer.name,
      representative: issuer.representative,
      address: issuer.address,
    });
    const nextPdf = await c.as("a1", (tx) => c.store.download(tx, nextId));
    expect((await PDFDocument.load(nextPdf.pdf)).getPageCount()).toBe(1);
    const [nextRow] = await t.db.select().from(certificates).where(eq(certificates.id, nextId));
    expect(nextRow).toMatchObject({
      publicIssuer: retained.document[0].publicIssuer,
      issuerVersion: retained.document[0].issuerVersion,
      pdfHash: certificateHash(nextPdf.pdf),
    });
    const after = await c.as("a1", (tx) => c.store.download(tx, id));
    expect(after.pdf.equals(original.pdf)).toBe(true);
    expect(await c.retained(id)).toEqual(retained);
  });
});
