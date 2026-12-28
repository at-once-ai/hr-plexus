import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { listEvents } from "@/modules/events";
import { createTestDb } from "@/test/db";
import { setupSigning } from "@/test/signing-fixture";
import { BUILTIN, BUILTIN_REVISION } from "./builtin";
import { ContractConsents } from "./consents";
import { defaults } from "./content";
import { contractConsentWithdrawals } from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.client.close();
});

const DRAWN = { type: "drawn", strokes: [[10, 10, 60, 80, 120, 40, 200, 150, 320, 60]] };

const privacyContent = () => ({
  values: {
    ...defaults(BUILTIN["privacy-consent"], "privacy-consent").values,
    "수집·이용 목적": "사내 복지 안내 및 비상 연락망 운영",
    "수집·이용 항목": "성명, 개인 이메일, 비상연락처",
  },
  confirmed: true,
});

const perfDbContent = () => ({
  values: {
    ...defaults(BUILTIN["performance-db-consent"], "performance-db-consent").values,
  },
  confirmed: true,
});

const ndaContent = () => ({
  values: {
    ...defaults(BUILTIN["nda-pledge"], "nda-pledge").values,
  },
  confirmed: true,
});

describe("동의 현황표(C7), 동의 철회 요청(C8), HR 철회 처리와 타 모듈 이벤트(C9)", () => {
  it("C7·C8·C9: 동의 현황 집계·정렬·필터, 직원 철회 요청(무사유/선택 메모), HR 파기·법령 보관 처리와 consent_withdrawn 이벤트를 검증한다", async () => {
    const c = await setupSigning(t.db);
    const consents = new ContractConsents(() => c.contractKeys);
    const a1 = await c.open("a1");
    const m2 = await c.open("m2");

    // Helper: 동의서 생성 → 요청 → (선택) 직원 서명
    const makeConsent = async (
      who: "a1" | "m2",
      kind: "privacy-consent" | "performance-db-consent",
      choice?: "agreed" | "declined",
    ) => {
      const { id } = await c.as("hrAll", (tx) =>
        c.drafts.create(tx, {
          employeeId: c.people[who],
          employeeUserId: c.users[who],
          companySignerId: null,
          template: { id: null, kind, revision: BUILTIN_REVISION },
          content: kind === "privacy-consent" ? privacyContent() : perfDbContent(),
        }),
      );
      await c.as("hrAll", (tx) => c.drafts.request(tx, id, 1, 7));
      if (choice) {
        const sess = who === "a1" ? a1 : m2;
        await sess.run((tx, s) =>
          c.signing.sign(tx, s, c.input(id, { signature: DRAWN, consentChoice: choice }), c.client),
        );
      }
      return id;
    };

    // 1) 다양한 상태의 동의서 + 제외 대상(비밀유지서약서, 취소된 동의서) 준비
    const agreedA1 = await makeConsent("a1", "privacy-consent", "agreed");
    const perfAgreedA1 = await makeConsent("a1", "performance-db-consent", "agreed");
    const declinedA1 = await makeConsent("a1", "privacy-consent", "declined");
    const pendingA1 = await makeConsent("a1", "privacy-consent");
    const agreedM2 = await makeConsent("m2", "performance-db-consent", "agreed");

    // 비밀유지서약서는 동의 현황과 철회 요청 대상에서 제외된다.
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
    await a1.run((tx, s) => c.signing.sign(tx, s, c.input(ndaId, { signature: DRAWN }), c.client));

    // 취소된 동의서는 현황표에서 제외된다.
    const { id: cancelledId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: null,
        template: { id: null, kind: "privacy-consent", revision: BUILTIN_REVISION },
        content: privacyContent(),
      }),
    );
    await c.as("hrAll", (tx) => c.drafts.cancel(tx, cancelledId, 1));

    // 초기 C7 현황 요약 확인(전사 HR vs 지정 범위 HR vs 비HR)
    expect(await c.as("hrAll", (tx) => consents.counts(tx))).toEqual({
      total: 5,
      withdrawalRequested: 0,
      agreed: 3,
      declined: 1,
      pending: 1,
      withdrawn: 0,
    });
    // 지정 범위 HR(hrSales)는 영업팀(a1) 4건만 보고 마케팅(m2) 1건은 보지 못한다.
    expect(await c.as("hrSales", (tx) => consents.counts(tx))).toEqual({
      total: 4,
      withdrawalRequested: 0,
      agreed: 2,
      declined: 1,
      pending: 1,
      withdrawn: 0,
    });
    for (const actor of ["a1", "exec", "lead1", "admin"] as const) {
      expect(await c.as(actor, (tx) => consents.counts(tx))).toEqual({
        total: 0,
        withdrawalRequested: 0,
        agreed: 0,
        declined: 0,
        pending: 0,
        withdrawn: 0,
      });
      expect((await c.as(actor, (tx) => consents.list(tx))).rows).toEqual([]);
    }

    // 2) C8: 철회 요청 불가 대상은 모두 거부한다(비밀유지서약서·미동의·응답 전·타 직원 문서).
    await expect(c.as("a1", (tx) => consents.requestWithdrawal(tx, ndaId))).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      c.as("a1", (tx) => consents.requestWithdrawal(tx, declinedA1)),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      c.as("a1", (tx) => consents.requestWithdrawal(tx, pendingA1)),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      c.as("a1", (tx) => consents.requestWithdrawal(tx, agreedM2)),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // 직원이 사유 없이(note=null) 철회 요청(a1 개인정보 동의서) + 선택 메모로 철회 요청(a1 성과 DB 동의서)
    const req1 = await c.as("a1", (tx) => consents.requestWithdrawal(tx, agreedA1));
    expect(req1).toMatchObject({ id: agreedA1, status: "requested" });
    // 중복 철회 요청 거부
    await expect(
      c.as("a1", (tx) => consents.requestWithdrawal(tx, agreedA1)),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const req2 = await c.as("a1", (tx) =>
      consents.requestWithdrawal(tx, perfAgreedA1, "향후 성과 DB 수집에 참여하지 않겠습니다."),
    );
    expect(req2).toMatchObject({ id: perfAgreedA1, status: "requested" });

    // 요청 직후 현황표에서 '처리 필요(withdrawal_requested)'가 최상단에 정렬된다.
    const afterReqCounts = await c.as("hrAll", (tx) => consents.counts(tx));
    expect(afterReqCounts).toMatchObject({ total: 5, withdrawalRequested: 2, agreed: 1 });
    const allList = await c.as("hrAll", (tx) => consents.list(tx));
    expect(allList.rows.slice(0, 2).map((r) => r.state)).toEqual([
      "withdrawal_requested",
      "withdrawal_requested",
    ]);
    // 종류·상태·검색 필터 확인
    const perfOnly = await c.as("hrAll", (tx) =>
      consents.list(tx, { kind: "performance-db-consent", state: "withdrawal_requested" }),
    );
    expect(perfOnly.rows.map((r) => r.id)).toEqual([perfAgreedA1]);
    const byName = await c.as("hrAll", (tx) => consents.list(tx, { query: "바마케" }));
    expect(byName.rows.map((r) => r.id)).toEqual([agreedM2]);

    // 3) C9: HR 처리 1 — '수집 중지·파기'(stopped_deleted)
    // 파기 처리에 법령 보관 사유를 넣으면 거부
    await expect(
      c.as("hrAll", (tx) =>
        consents.resolveWithdrawal(tx, perfAgreedA1, "stopped_deleted", {
          legalReason: "파기에는 쓰지 않음",
        }),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });

    const res1 = await c.as("hrAll", (tx) =>
      consents.resolveWithdrawal(tx, perfAgreedA1, "stopped_deleted", {
        hrNote: "HR 내부 확인: 성과 DB 수집 대상에서 제외 기록",
      }),
    );
    expect(res1).toEqual({
      id: perfAgreedA1,
      withdrawalId: req2.withdrawalId,
      status: "stopped_deleted",
    });

    // 직원에게는 HR 내부 메모와 HR 이메일을 노출하지 않는다.
    const empView1 = await c.as("a1", (tx) => consents.withdrawal(tx, perfAgreedA1));
    expect(empView1).toMatchObject({
      status: "stopped_deleted",
      requestNote: "향후 성과 DB 수집에 참여하지 않겠습니다.",
      legalReason: null,
      hrNote: null,
      resolverEmail: null,
    });
    const hrView1 = await c.as("hrAll", (tx) => consents.withdrawal(tx, perfAgreedA1));
    expect(hrView1).toMatchObject({
      status: "stopped_deleted",
      hrNote: "HR 내부 확인: 성과 DB 수집 대상에서 제외 기록",
    });
    expect(hrView1?.resolverEmail).toBeTruthy();

    // 4) C9: HR 처리 2 — '법령상 이유로 계속 보관'(retained_legal)
    // 법령 보관 사유 누락 시 거부
    await expect(
      c.as("hrAll", (tx) => consents.resolveWithdrawal(tx, agreedA1, "retained_legal", {})),
    ).rejects.toMatchObject({ code: "INPUT" });

    const legalReason = "근로기준법 제42조에 따라 계약 관련 서류는 3년간 보관 의무가 있습니다.";
    const res2 = await c.as("hrAll", (tx) =>
      consents.resolveWithdrawal(tx, agreedA1, "retained_legal", {
        legalReason,
        hrNote: "법령 보관 기한 2029-10-30 확인",
      }),
    );
    expect(res2).toEqual({
      id: agreedA1,
      withdrawalId: req1.withdrawalId,
      status: "retained_legal",
    });

    // 직원 화면에 법령 보관 사유가 표시되고 HR 내부 메모는 숨겨진다(제37조 제4항).
    const empView2 = await c.as("a1", (tx) => consents.withdrawal(tx, agreedA1));
    expect(empView2).toMatchObject({
      status: "retained_legal",
      legalReason,
      hrNote: null,
      resolverEmail: null,
    });

    // 이미 처리된 요청은 다시 처리할 수 없다.
    await expect(
      c.as("hrAll", (tx) => consents.resolveWithdrawal(tx, agreedA1, "stopped_deleted")),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // 타 모듈 이벤트(consent_withdrawn) 2건 발행 확인 + 평문 메모/사유 비노출
    const emitted = await c.as("hrAll", (tx) =>
      asSystem(tx, () => listEvents(tx, { subjectId: c.people.a1 })),
    );
    const withdrawnEvents = emitted.filter((e) => e.kind === "consent_withdrawn");
    expect(withdrawnEvents).toHaveLength(2);
    expect(withdrawnEvents.map((e) => e.payload)).toEqual([
      {
        documentId: perfAgreedA1,
        template: "performance-db-consent-v2",
        resolution: "stopped_deleted",
        withdrawalId: req2.withdrawalId,
      },
      {
        documentId: agreedA1,
        template: "privacy-consent-v2",
        resolution: "retained_legal",
        withdrawalId: req1.withdrawalId,
      },
    ]);
    expect(JSON.stringify(withdrawnEvents)).not.toContain("근로기준법");
    expect(JSON.stringify(withdrawnEvents)).not.toContain("HR 내부");

    // DB 저장 데이터(암호화)와 audit_logs에 직원 메모·법령 사유·HR 메모 평문이 남지 않는다.
    const rawRows = await t.db.select().from(contractConsentWithdrawals);
    const logs = await t.db
      .select()
      .from(auditLogs)
      .where(sql`${auditLogs.action} like 'econtract.consent.%'`);
    expect(logs).toHaveLength(4);
    expect(JSON.stringify([rawRows, logs])).not.toMatch(/근로기준법|HR 내부|참여하지/);

    // 최종 현황 요약 확인
    expect(await c.as("hrAll", (tx) => consents.counts(tx))).toEqual({
      total: 5,
      withdrawalRequested: 0,
      agreed: 1,
      declined: 1,
      pending: 1,
      withdrawn: 2,
    });
  });

  it("권한 경계(범위 밖 HR·타 직원·경영진·리더·관리자·타 고객사)와 직접 SQL 우회·수정·삭제를 DB에서 차단한다", async () => {
    const c = await setupSigning(t.db);
    const other = await setupSigning(t.db);
    const consents = new ContractConsents(() => c.contractKeys);
    const m2 = await c.open("m2");

    const { id: m2Doc } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.m2,
        employeeUserId: c.users.m2,
        companySignerId: null,
        template: { id: null, kind: "privacy-consent", revision: BUILTIN_REVISION },
        content: privacyContent(),
      }),
    );
    await c.as("hrAll", (tx) => c.drafts.request(tx, m2Doc, 1, 7));
    await m2.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(m2Doc, { signature: DRAWN, consentChoice: "agreed" }),
        c.client,
      ),
    );
    await c.as("m2", (tx) => consents.requestWithdrawal(tx, m2Doc, "마케팅팀 철회 요청"));

    // 범위 밖 HR(hrSales), 타 직원(a1), exec, lead1, admin, 타 고객사 모두 열람·처리 불가
    for (const actor of ["hrSales", "a1", "exec", "lead1", "admin"] as const) {
      expect(await c.as(actor, (tx) => consents.withdrawal(tx, m2Doc))).toBeNull();
      await expect(
        c.as(actor, (tx) => consents.resolveWithdrawal(tx, m2Doc, "stopped_deleted")),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect(await other.as("hrAll", (tx) => consents.withdrawal(tx, m2Doc))).toBeNull();
    await expect(
      other.as("hrAll", (tx) => consents.resolveWithdrawal(tx, m2Doc, "stopped_deleted")),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // 직접 SQL 우회: 감사 로그·이벤트 없이 상태 변경 거부
    await expect(
      t.db.execute(
        sql`update econtract_consent_withdrawals
          set status = 'stopped_deleted', resolution_sealed = '{}'::jsonb,
            resolved_by = ${c.users.hrAll}, resolved_at = now(), resolve_tx_id = 'fake'
          where document_id = ${m2Doc}`,
      ),
    ).rejects.toThrow();

    // 삭제 불가 (guard 트리거)
    await expect(
      t.db.execute(sql`delete from econtract_consent_withdrawals where document_id = ${m2Doc}`),
    ).rejects.toThrow();

    // 정상 처리 뒤 재수정 불가 (guard 트리거)
    await c.as("hrAll", (tx) => consents.resolveWithdrawal(tx, m2Doc, "stopped_deleted"));
    await expect(
      t.db.execute(
        sql`update econtract_consent_withdrawals set status = 'retained_legal' where document_id = ${m2Doc}`,
      ),
    ).rejects.toThrow();

    // 정리 검사 전용 역할은 tenant_id만 읽을 수 있고 내용 열은 거부된다.
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_archive_check_owner`);
        await tx.execute(sql`select request_sealed from econtract_consent_withdrawals`);
      }),
    ).rejects.toThrow();
    const okTenant = await t.db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      return tx.execute(sql`select tenant_id from econtract_consent_withdrawals`);
    });
    expect(okTenant.rows.length).toBeGreaterThanOrEqual(1);

    // 입력 경계 검증: 길이 초과·제어문자·잘못된 JSONB 제약 거부, 대문자 UUID 정규화, 초안(응답 전 포함)·만료(제외) 경계
    const { id: edgeId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: null,
        template: { id: null, kind: "privacy-consent", revision: BUILTIN_REVISION },
        content: privacyContent(),
      }),
    );
    // 초안(draft) 상태의 동의서는 C7 현황표에 '응답 전(pending)'으로 포함된다.
    expect(
      (await c.as("hrAll", (tx) => consents.list(tx, { state: "pending" }))).rows.map((r) => r.id),
    ).toContain(edgeId);

    // 기한이 지난(expired) 동의서는 C7 현황표에서 제외된다.
    const { id: expiredConsentId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: null,
        template: { id: null, kind: "privacy-consent", revision: BUILTIN_REVISION },
        content: privacyContent(),
      }),
    );
    await c.as("hrAll", (tx) => c.drafts.request(tx, expiredConsentId, 1, 1));
    await c.as("hrAll", (tx) => c.drafts.request(tx, edgeId, 1, 14));
    const a1Open = await c.open("a1");
    await a1Open.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(edgeId, { signature: DRAWN, consentChoice: "agreed" }),
        c.client,
      ),
    );
    c.advance(3 * 86_400);
    const listAfterExpire = await c.as("hrAll", (tx) => consents.list(tx));
    expect(listAfterExpire.rows.find((r) => r.id === expiredConsentId)).toBeUndefined();

    // 길이 초과·제어문자 거부
    await expect(
      c.as("a1", (tx) => consents.requestWithdrawal(tx, edgeId, "가".repeat(301))),
    ).rejects.toMatchObject({ code: "INPUT" });
    await expect(
      c.as("a1", (tx) => consents.requestWithdrawal(tx, edgeId, "잘못된\u0007문자")),
    ).rejects.toMatchObject({ code: "INPUT" });

    // 대문자 UUID로 요청·처리해도 소문자로 정규화되어 이벤트·감사와 일치한다.
    const upperReq = await c.as("a1", (tx) => consents.requestWithdrawal(tx, edgeId.toUpperCase()));
    expect(upperReq.id).toBe(edgeId.toLowerCase());
    await expect(
      c.as("hrAll", (tx) =>
        consents.resolveWithdrawal(tx, edgeId, "retained_legal", { legalReason: "나".repeat(501) }),
      ),
    ).rejects.toMatchObject({ code: "INPUT" });
    const upperRes = await c.as("hrAll", (tx) =>
      consents.resolveWithdrawal(tx, edgeId.toUpperCase(), "stopped_deleted"),
    );
    expect(upperRes.id).toBe(edgeId.toLowerCase());

    // 비객체 JSONB는 DB CHECK 제약으로 거부된다.
    await expect(
      t.db.execute(
        sql`select app_econtract_request_withdrawal(${crypto.randomUUID()}::uuid, ${edgeId}::uuid, '[]'::jsonb)`,
      ),
    ).resolves.toBeDefined();
    // (이미 철회된 문서는 false 반환, 신규 문서에 비객체 JSONB를 직접 전달하면 CHECK 제약 예외)
    const { id: badJsonId } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: null,
        template: { id: null, kind: "privacy-consent", revision: BUILTIN_REVISION },
        content: privacyContent(),
      }),
    );
    await c.as("hrAll", (tx) => c.drafts.request(tx, badJsonId, 1, 7));
    const a1Fresh = await c.open("a1");
    await a1Fresh.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(badJsonId, { signature: DRAWN, consentChoice: "agreed" }),
        c.client,
      ),
    );
    await expect(
      c.as("a1", (tx) =>
        tx.execute(
          sql`select app_econtract_request_withdrawal(${crypto.randomUUID()}::uuid, ${badJsonId}::uuid, '[]'::jsonb)`,
        ),
      ),
    ).rejects.toThrow();
  });
});
