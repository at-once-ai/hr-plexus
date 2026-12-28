import { eq, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditLogs } from "@/modules/auth/schema";
import { fillSheet, setupBulk } from "@/test/bulk-fixture";
import { createTestDb } from "@/test/db";
import { PERSON } from "@/test/external-fixture";
import { setupSigning } from "@/test/signing-fixture";
import {
  ContractDocuments,
  contractBatchViews,
  contractViews,
  notifyBatchEmployees,
  notifyBatchSigner,
  notifyContract,
} from ".";
import { BUILTIN, BUILTIN_REVISION } from "./builtin";
import { isConsentTemplate, isSoloTemplate } from "./client";
import {
  areaOf,
  CONSENT_CHOICE_NAMES,
  defaults,
  fillable,
  isConsentKind,
  isExternalKind,
  isPerformanceDbKind,
  isSoloKind,
  PERFORMANCE_DB_NOTICE,
  parseContent,
} from "./content";
import { contractExpiry } from "./expiry";
import { contractBatches, contractDrafts } from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.client.close();
});

const DRAWN = { type: "drawn", strokes: [[10, 10, 60, 80, 120, 40, 200, 150, 320, 60]] };

const ndaContent = (over: Record<string, string> = {}) => ({
  values: {
    ...defaults(BUILTIN["nda-pledge"], "nda-pledge").values,
    ...over,
  },
  confirmed: true,
});

const privacyContent = (over: Record<string, string> = {}) => ({
  values: {
    ...defaults(BUILTIN["privacy-consent"], "privacy-consent").values,
    "수집·이용 목적": "사내 복지 안내 및 비상 연락망 운영",
    "수집·이용 항목": "성명, 개인 이메일, 비상연락처",
    ...over,
  },
  confirmed: true,
});

const perfDbContent = (over: Record<string, string> = {}) => ({
  values: {
    ...defaults(BUILTIN["performance-db-consent"], "performance-db-consent").values,
    ...over,
  },
  confirmed: true,
});

describe("비밀유지서약서·동의서 서식과 직원 단독 서명 (C1~C6, C10)", () => {
  it("C1·C3·C5·C10: 기본 서식 분류, 회사 서명자 직함 제외, 4대 법정 요소 필수, 민감정보 배제, 성과 DB 안내를 강제한다", () => {
    for (const kind of ["nda-pledge", "privacy-consent", "performance-db-consent"] as const) {
      expect(areaOf(kind)).toBe("hr");
      expect(isExternalKind(kind)).toBe(false);
      expect(isSoloKind(kind)).toBe(true);
      expect(isSoloTemplate(`${kind}-v2`)).toBe(true);
      expect(fillable(BUILTIN[kind], kind).map((f) => f.name)).not.toContain("회사 서명자 직함");
      // 기본 서식 자체가 parseContent를 통과한다.
      expect(() => parseContent(kind, BUILTIN[kind])).not.toThrow();
    }
    expect(isConsentKind("nda-pledge")).toBe(false);
    expect(isConsentKind("privacy-consent")).toBe(true);
    expect(isConsentKind("performance-db-consent")).toBe(true);
    expect(isConsentTemplate("nda-pledge-v2")).toBe(false);
    expect(isConsentTemplate("privacy-consent-v2")).toBe(true);
    expect(isConsentTemplate("performance-db-consent-v2")).toBe(true);
    expect(isPerformanceDbKind("performance-db-consent")).toBe(true);
    expect(isPerformanceDbKind("privacy-consent")).toBe(false);
    expect(fillable(BUILTIN.employment, "employment").map((f) => f.name)).toContain(
      "회사 서명자 직함",
    );

    // C3: 개인정보·성과 DB 동의서는 4대 법정 요소 조항마다 필수 입력 칸이 있어야 한다.
    for (const kind of ["privacy-consent", "performance-db-consent"] as const) {
      const base = BUILTIN[kind];
      // 4개 조항 중 하나를 선택 칸으로 바꾸면 parseContent 거부
      const optionalField = {
        ...base,
        fields: base.fields.map((f) =>
          f.name === "수집·이용 목적" ? { ...f, required: false } : f,
        ),
      };
      expect(() => parseContent(kind, optionalField)).toThrow();
      // 필수 조항에서 칸을 빼고 고정 글자로만 남기면 parseContent 거부
      const noToken = {
        ...base,
        clauses: base.clauses.map((c) =>
          c.topic === "consent_retention" ? { ...c, text: "보유 기간은 회사 기준을 따릅니다." } : c,
        ),
        fields: base.fields.filter((f) => f.name !== "보유·이용 기간"),
      };
      expect(() => parseContent(kind, noToken)).toThrow();
      // C3 우회 차단: 4개 법정 조항에 동일한 필수 칸 1개만 반복 배치해도 parseContent 거부
      const duplicateToken = {
        ...base,
        clauses: base.clauses.map((c) =>
          c.topic &&
          ["consent_purpose", "consent_items", "consent_retention", "consent_refusal"].includes(
            c.topic,
          )
            ? { ...c, text: "{보유·이용 기간}" }
            : c,
        ),
        fields: base.fields.filter((f) => f.name === "보유·이용 기간"),
      };
      expect(() => parseContent(kind, duplicateToken)).toThrow();
    }

    // C5: 주민등록번호나 민감정보(건강·노조·지문)를 수집 항목으로 요구하지 않으며, 안내 문구에서 배제한다.
    for (const kind of ["privacy-consent", "performance-db-consent"] as const) {
      const names = BUILTIN[kind].fields.map((f) => f.name).join(" ");
      expect(names).not.toMatch(/주민등록번호|건강|노조|지문/);
      expect(BUILTIN[kind].clauses[0].text).toContain("수집하지 않습니다");
    }

    // C10: 성과 DB 수집 동의서에는 개발 중·실제 수집 미시작 안내가 포함된다.
    expect(JSON.stringify(BUILTIN["performance-db-consent"])).toContain("아직 개발 중");
    expect(PERFORMANCE_DB_NOTICE).toContain("실제 수집을 시작하지 않습니다");
  });

  it("C1·C2·C4(비동의서): 비밀유지서약서는 회사 서명자 없이 직원이 단독 서명해 1인 PDF를 만들고, 동의 선택을 받지 않는다", async () => {
    const c = await setupSigning(t.db);
    const member = await c.open("a1");

    // 회사 서명자를 넣거나 외부인으로 만들려 하면 거부한다.
    await expect(
      c.as("hrAll", (tx) =>
        c.drafts.create(tx, {
          employeeId: c.people.a1,
          employeeUserId: c.users.a1,
          companySignerId: c.users.exec,
          template: { id: null, kind: "nda-pledge", revision: BUILTIN_REVISION },
          content: ndaContent(),
        }),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });
    await expect(
      c.as("hrAll", (tx) =>
        c.drafts.create(tx, {
          external: PERSON,
          companySignerId: null,
          template: { id: null, kind: "nda-pledge", revision: BUILTIN_REVISION },
          content: ndaContent(),
        }),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });

    // 필수 칸이 비어 있으면 요청 거부
    const { id } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: null,
        template: { id: null, kind: "nda-pledge", revision: BUILTIN_REVISION },
        content: ndaContent({ "퇴사 후 유지 기간": "" }),
      }),
    );
    await expect(c.as("hrAll", (tx) => c.drafts.request(tx, id, 1, 7))).rejects.toMatchObject({
      code: "INPUT",
    });

    // 빈 칸 채우고 요청 → 즉시 company_signed(직원 서명 대기)
    await c.as("hrAll", (tx) => c.drafts.revise(tx, id, 1, ndaContent()));
    await c.as("hrAll", (tx) => c.drafts.request(tx, id, 2, 7));

    const afterReq = await c.as("hrAll", (tx) => c.drafts.get(tx, id));
    expect(afterReq.status).toBe("company_signed");
    expect(afterReq.summary.signerName).toBeNull();
    expect(afterReq.summary.partiesOk).toBe(true);

    // 회사 서명자(exec) 받은 함에는 보이지 않고, 직원(a1) 받은 함에 내 서명 차례로 보인다.
    const execReceived = await c.as("exec", (tx) => c.signing.list(tx));
    expect(execReceived.rows.find((r) => r.id === id)).toBeUndefined();
    const empReceived = await c.as("a1", (tx) => c.signing.list(tx));
    expect(empReceived.rows.find((r) => r.id === id)).toMatchObject({
      status: "company_signed",
      party: "employee",
      turn: true,
    });

    // 비밀유지서약서는 동의서 선택(consentChoice)을 넘기면 거부한다.
    await expect(
      member.run((tx, s) =>
        c.signing.sign(
          tx,
          s,
          c.input(id, { signature: DRAWN, expectedRevision: 2, consentChoice: "agreed" }),
          c.client,
        ),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });

    // 직원이 단독 서명 → 즉시 completed
    const signed = await member.run((tx, s) =>
      c.signing.sign(tx, s, c.input(id, { signature: DRAWN, expectedRevision: 2 }), c.client),
    );
    expect(signed).toEqual({ id, completed: true });

    // 1인 서명 PDF 생성 + 직원에게만 완료 메일 발송(단독 서명 문구)
    const sent: { to: string; text: string }[] = [];
    const sender = async (message: { to: string; text: string }) => {
      sent.push({ to: message.to, text: message.text });
      return "mocked" as const;
    };
    const mail = await notifyContract((fn) => c.as("a1", fn), id, {
      sender,
      keys: () => c.contractKeys,
    });
    expect(mail).toBe("mocked");
    expect(sent.map((m) => m.to)).toEqual([c.email("a1")]);
    expect(sent[0].text).toContain("서명이 완료됐습니다");
    expect(sent[0].text).not.toContain("두 사람이 모두");

    const documents = new ContractDocuments(() => c.contractKeys);
    const { pdf } = await c.as("a1", (tx) => documents.original(tx, id));
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const doc = await c.as("hrAll", (tx) => c.drafts.get(tx, id));
    expect(doc.consentChoice).toBeNull();

    // 만료 대상·갱신 대상에서 제외된다.
    const expiring = await c.as("hrAll", (tx) => contractExpiry.list(tx, "hr"));
    expect(expiring.rows.find((r) => r.id === id)).toBeUndefined();
    await expect(c.as("hrAll", (tx) => c.drafts.renew(tx, id))).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("C3·C4·C10: 동의서는 4대 요소 필수·미선택 불가·'동의하지 않음'도 정상 완료·audit_logs 비노출을 지킨다", async () => {
    const c = await setupSigning(t.db);
    const member = await c.open("a1");

    // 1) 개인정보 수집·이용 동의서: 4대 요소 중 하나가 비어 있으면 요청 거부
    const { id: privId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: null,
        template: { id: null, kind: "privacy-consent", revision: BUILTIN_REVISION },
        content: privacyContent({ "거부 시 불이익": "" }),
      }),
    );
    await expect(c.as("hrAll", (tx) => c.drafts.request(tx, privId, 1, 7))).rejects.toMatchObject({
      code: "INPUT",
    });
    await c.as("hrAll", (tx) => c.drafts.revise(tx, privId, 1, privacyContent()));
    await c.as("hrAll", (tx) => c.drafts.request(tx, privId, 2, 7));

    // consentChoice 누락·오타는 거부
    await expect(
      member.run((tx, s) =>
        c.signing.sign(tx, s, c.input(privId, { signature: DRAWN, expectedRevision: 2 }), c.client),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });
    await expect(
      member.run((tx, s) =>
        c.signing.sign(
          tx,
          s,
          c.input(privId, { signature: DRAWN, expectedRevision: 2, consentChoice: "unknown" }),
          c.client,
        ),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });

    // C4: '동의하지 않음'(declined)도 정상 완료되며 상태는 completed
    const declinedRes = await member.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(privId, { signature: DRAWN, expectedRevision: 2, consentChoice: "declined" }),
        c.client,
      ),
    );
    expect(declinedRes).toEqual({ id: privId, completed: true });

    const privDraft = await c.as("hrAll", (tx) => c.drafts.get(tx, privId));
    expect(privDraft.status).toBe("completed");
    expect(privDraft.consentChoice).toBe("declined");
    expect(CONSENT_CHOICE_NAMES.declined).toBe("동의하지 않음");

    const list = await c.as("hrAll", (tx) => contractViews.list(tx, { area: "hr" }));
    expect(list.rows.find((r) => r.id === privId)).toMatchObject({
      status: "completed",
      consentChoice: "declined",
    });
    const empView = await c.as("a1", (tx) => c.signing.get(tx, privId));
    expect(empView.consentChoice).toBe("declined");
    const rounds = await c.as("hrAll", (tx) => c.signing.rounds(tx, privId));
    expect(rounds[0].signatures[0].consentChoice).toBe("declined");

    // PDF 생성 정상 동작
    const documents = new ContractDocuments(() => c.contractKeys);
    const { pdf: privPdf } = await c.as("a1", (tx) => documents.original(tx, privId));
    expect(privPdf.subarray(0, 5).toString()).toBe("%PDF-");

    // 보안 기준: audit_logs에는 직원의 동의 선택('agreed'/'declined')을 남기지 않는다.
    const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, privId));
    expect(logs.some((l) => l.action === "econtract.sign")).toBe(true);
    expect(JSON.stringify(logs)).not.toMatch(/consentChoice|"declined"|"agreed"/);

    // 2) 성과 DB 수집 동의서: '동의함'(agreed) 정상 완료
    const { id: perfId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: null,
        template: { id: null, kind: "performance-db-consent", revision: BUILTIN_REVISION },
        content: perfDbContent(),
      }),
    );
    await c.as("hrAll", (tx) => c.drafts.request(tx, perfId, 1, 7));
    await member.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(perfId, { signature: DRAWN, consentChoice: "agreed" }),
        c.client,
      ),
    );
    const perfDraft = await c.as("hrAll", (tx) => c.drafts.get(tx, perfId));
    expect(perfDraft.consentChoice).toBe("agreed");
    const { pdf: perfPdf } = await c.as("a1", (tx) => documents.original(tx, perfId));
    expect(perfPdf.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("C6: 직원 단독 서명 서식을 일괄 등록하면 회사 서명자 없이 바로 직원 서명 대기로 시작한다", async () => {
    const c = await setupBulk(t.db);
    // 엑셀 양식에 '회사 서명자 직함' 열이 없다.
    const { file: blank } = await c.as("hrAll", (tx) => c.bulk.sheet(tx, "privacy-consent"));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(blank) as never);
    const headers = (wb.worksheets[0].getRow(1).values as unknown[]).slice(1);
    expect(headers).toContain("사번");
    expect(headers).toContain("직원 이름");
    expect(headers).not.toContain("회사 서명자 직함");

    const [[a1, a1Name], [m2, m2Name]] = c.people;
    const sheet = await fillSheet(blank, [
      { 사번: a1, "직원 이름": a1Name },
      { 사번: m2, "직원 이름": m2Name },
    ]);
    const soloOptions = {
      template: { id: null, kind: "privacy-consent" as const, revision: BUILTIN_REVISION },
      companySignerId: null,
      companySignerName: null,
      common: privacyContent().values,
      days: 7,
    };

    // 단독 서명 서식 일괄 등록에 회사 서명자를 넣으면 거부
    await expect(
      c.as("hrAll", (tx) =>
        c.bulk.check(tx, sheet, { ...soloOptions, companySignerId: c.users.exec }),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });

    const checked = await c.as("hrAll", (tx) => c.bulk.check(tx, sheet, soloOptions));
    expect(checked.ok).toBe(true);
    if (!checked.ok) throw new Error("검사 통과해야 한다");
    expect(checked.rows).toHaveLength(2);

    const created = await c.as("hrAll", (tx) =>
      c.bulk.request(tx, sheet, soloOptions, {
        digest: checked.digest,
        amounts: true,
        duplicates: false,
      }),
    );
    expect(created).toMatchObject({ count: 2, solo: true });

    const [batch] = await t.db
      .select()
      .from(contractBatches)
      .where(eq(contractBatches.id, created.id));
    expect(batch.companySignerId).toBeNull();

    const docs = await t.db
      .select()
      .from(contractDrafts)
      .where(eq(contractDrafts.batchId, created.id));
    expect(docs).toHaveLength(2);
    expect(docs.every((d) => d.status === "company_signed" && d.companySignerId === null)).toBe(
      true,
    );

    // 회사 서명자 일괄 서명 목록에는 나오지 않고, 직원 안내 메일만 발송된다.
    expect(await c.as("exec", (tx) => c.signing.batches(tx))).toEqual([]);
    const sent: string[] = [];
    const sender = async (message: { to: string }) => {
      sent.push(message.to);
      return "mocked" as const;
    };
    expect(await notifyBatchSigner((fn) => c.as("hrAll", fn), created.id, { sender })).toBeNull();
    const empMail = await notifyBatchEmployees((fn) => c.as("hrAll", fn), created.id, { sender });
    expect(empMail).toEqual({ sent: 2, failed: 0 });
    expect(sent.sort()).toEqual([c.email("a1"), c.email("m2")].sort());

    // 직원 두 명이 각자 다른 선택(동의함 / 동의하지 않음)으로 서명 완료
    const a1Session = await c.open("a1");
    const m2Session = await c.open("m2");
    const a1Doc = docs.find((d) => d.employeeUserId === c.users.a1);
    const m2Doc = docs.find((d) => d.employeeUserId === c.users.m2);
    if (!a1Doc || !m2Doc) throw new Error("일괄 등록 문서를 찾지 못했습니다");
    await a1Session.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(a1Doc.id, { signature: DRAWN, consentChoice: "agreed" }),
        c.client,
      ),
    );
    await m2Session.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(m2Doc.id, { signature: DRAWN, consentChoice: "declined" }),
        c.client,
      ),
    );
    const view = await c.as("hrAll", (tx) => contractBatchViews.get(tx, created.id));
    expect(view.rows.every((r) => r.status === "completed")).toBe(true);
  });

  it("DB 제약과 트리거는 직접 SQL 우회(단독 서식에 회사 서명자 지정, 동의서 선택 누락, 비동의서 선택 저장)를 거부한다", async () => {
    const c = await setupSigning(t.db);
    const { id: privId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: null,
        template: { id: null, kind: "privacy-consent", revision: BUILTIN_REVISION },
        content: privacyContent(),
      }),
    );

    // 1) 단독 서명 서식에 company_signer_id 지정 불가 (CHECK 제약)
    await expect(
      t.db.execute(
        sql`update econtract_drafts set company_signer_id = ${c.users.exec} where id = ${privId}`,
      ),
    ).rejects.toThrow();

    // 2) 미완료 동의서에 consent_choice 미리 기록 불가 (CHECK 제약)
    await expect(
      t.db.execute(sql`update econtract_drafts set consent_choice = 'agreed' where id = ${privId}`),
    ).rejects.toThrow();

    // 3) 단독 서명 서식을 draft -> requested로 전이 불가 (트리거)
    await expect(
      c.as("hrAll", (tx) =>
        tx.execute(sql`update econtract_drafts set status = 'requested' where id = ${privId}`),
      ),
    ).rejects.toThrow();

    // 4) 일반 계약서(employment)에서 company_signer_id를 NULL로 지울 수 없다 (CHECK 제약)
    const { id: empId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: c.users.exec,
        template: { id: null, kind: "employment", revision: BUILTIN_REVISION },
        content: defaults(BUILTIN.employment, "employment"),
      }),
    );
    await expect(
      t.db.execute(sql`update econtract_drafts set company_signer_id = null where id = ${empId}`),
    ).rejects.toThrow();

    // 5) 직접 SQL app_econtract_sign() 호출 시 동의서 NULL·비동의서 'agreed' 전달을 거부한다.
    await c.as("hrAll", (tx) => c.drafts.request(tx, privId, 1, 7));
    const nullConsent = await c.as("a1", (tx) =>
      tx.execute(
        sql`select app_econtract_sign(${privId}::uuid, 1, 'employee', '{}'::jsonb, null) as ok`,
      ),
    );
    expect((nullConsent.rows[0] as { ok: boolean }).ok).toBe(false);

    const { id: ndaId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: null,
        template: { id: null, kind: "nda-pledge", revision: BUILTIN_REVISION },
        content: ndaContent(),
      }),
    );
    await c.as("hrAll", (tx) => c.drafts.request(tx, ndaId, 1, 7));
    const extraConsent = await c.as("a1", (tx) =>
      tx.execute(
        sql`select app_econtract_sign(${ndaId}::uuid, 1, 'employee', '{}'::jsonb, 'agreed') as ok`,
      ),
    );
    expect((extraConsent.rows[0] as { ok: boolean }).ok).toBe(false);
  });

  it("권한 경계(범위 밖 HR·타 직원·경영진·리더·관리자·타 고객사)와 단독 문서 취소·거절·재요청·일괄 취소를 검증한다", async () => {
    const c = await setupSigning(t.db);
    const other = await setupSigning(t.db);
    const member = await c.open("a1");
    const documents = new ContractDocuments(() => c.contractKeys);

    // 1) 지정 범위 HR(hrSales)는 범위 밖 직원(m2)의 단독 문서를 만들 수 없다.
    await expect(
      c.as("hrSales", (tx) =>
        c.drafts.create(tx, {
          employeeId: c.people.m2,
          employeeUserId: c.users.m2,
          companySignerId: null,
          template: { id: null, kind: "privacy-consent", revision: BUILTIN_REVISION },
          content: privacyContent(),
        }),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // 2) 전사 HR이 m2(마케팅) 동의서를 만들어 완료하면, hrSales·타 직원(a1)·exec·lead1·admin·타 고객사 모두 접근 불가
    const { id: m2DocId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.m2,
        employeeUserId: c.users.m2,
        companySignerId: null,
        template: { id: null, kind: "privacy-consent", revision: BUILTIN_REVISION },
        content: privacyContent(),
      }),
    );
    await c.as("hrAll", (tx) => c.drafts.request(tx, m2DocId, 1, 7));
    const m2Session = await c.open("m2");
    await m2Session.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(m2DocId, { signature: DRAWN, consentChoice: "declined" }),
        c.client,
      ),
    );
    for (const actor of ["hrSales", "a1", "exec", "lead1", "admin"] as const) {
      await expect(c.as(actor, (tx) => c.drafts.get(tx, m2DocId))).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(c.as(actor, (tx) => c.signing.get(tx, m2DocId))).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(c.as(actor, (tx) => documents.original(tx, m2DocId))).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    }
    await expect(other.as("hrAll", (tx) => other.drafts.get(tx, m2DocId))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const hrSalesList = await c.as("hrSales", (tx) => contractViews.list(tx, { area: "hr" }));
    expect(hrSalesList.rows.find((r) => r.id === m2DocId)).toBeUndefined();

    // 3) 단독 문서 recall → revise → 재요청 → decline → revise → 재요청 → 완료
    const { id: flowId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: null,
        template: { id: null, kind: "nda-pledge", revision: BUILTIN_REVISION },
        content: ndaContent(),
      }),
    );
    await c.as("hrAll", (tx) => c.drafts.request(tx, flowId, 1, 7));
    await c.as("hrAll", (tx) => c.signing.recall(tx, flowId, 1, "내용 보완"));
    expect((await c.as("hrAll", (tx) => c.drafts.get(tx, flowId))).status).toBe("recalled");

    await c.as("hrAll", (tx) =>
      c.drafts.revise(tx, flowId, 1, ndaContent({ "퇴사 후 유지 기간": "3년" })),
    );
    await c.as("hrAll", (tx) => c.drafts.request(tx, flowId, 2, 7));
    await c.as("a1", (tx) => c.signing.decline(tx, flowId, 2, "문구 확인 요청"));
    expect((await c.as("hrAll", (tx) => c.drafts.get(tx, flowId))).status).toBe("declined");

    await c.as("hrAll", (tx) =>
      c.drafts.revise(tx, flowId, 2, ndaContent({ "퇴사 후 유지 기간": "2년" })),
    );
    await c.as("hrAll", (tx) => c.drafts.request(tx, flowId, 3, 7));
    await member.run((tx, s) =>
      c.signing.sign(tx, s, c.input(flowId, { signature: DRAWN, expectedRevision: 3 }), c.client),
    );
    expect((await c.as("hrAll", (tx) => c.drafts.get(tx, flowId))).status).toBe("completed");

    // 4) 단독 묶음 일괄 취소(recallBatch)
    const b = await setupBulk(t.db);
    const { file: blank } = await b.as("hrAll", (tx) => b.bulk.sheet(tx, "nda-pledge"));
    const [[a1No, a1Name], [m2No, m2Name]] = b.people;
    const sheet = await fillSheet(blank, [
      { 사번: a1No, "직원 이름": a1Name },
      { 사번: m2No, "직원 이름": m2Name },
    ]);
    const opts = {
      template: { id: null, kind: "nda-pledge" as const, revision: BUILTIN_REVISION },
      companySignerId: null,
      companySignerName: null,
      common: ndaContent().values,
      days: 7,
    };
    const checked = await b.as("hrAll", (tx) => b.bulk.check(tx, sheet, opts));
    if (!checked.ok) throw new Error("검사 통과해야 한다");
    const created = await b.as("hrAll", (tx) =>
      b.bulk.request(tx, sheet, opts, {
        digest: checked.digest,
        amounts: true,
        duplicates: false,
      }),
    );
    const recalled = await b.as("hrAll", (tx) =>
      b.signing.recallBatch(tx, created.id, "서식 변경으로 일괄 취소"),
    );
    expect(recalled.recalled).toBe(2);
    const batchView = await b.as("hrAll", (tx) => contractBatchViews.get(tx, created.id));
    expect(batchView.rows.every((r) => r.status === "recalled")).toBe(true);
  });
});
