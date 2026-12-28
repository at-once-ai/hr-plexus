import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { disableUser } from "@/modules/auth";
import { auditLogs } from "@/modules/auth/schema";
import { createTestDb } from "@/test/db";
import { COMPANY, PERSON } from "@/test/external-fixture";
import { MARKS, syntheticPdf } from "@/test/pdf-fixture";
import { setupSigning } from "@/test/signing-fixture";
import { contractAccess } from "./access";
import { BUILTIN, BUILTIN_REVISION } from "./builtin";
import { defaults } from "./content";
import { contractExpiry } from "./expiry";
import { expiryUrgency, FIXED_TERM_NOTICE, isFixedTermTemplate } from "./expiry-view";
import { ContractExternal } from "./external";
import { contractExpiryActions } from "./schema";
import { contractEndDate } from "./snapshot";
import { type Converted, convertPdf } from "./upload-pages";

let t: Awaited<ReturnType<typeof createTestDb>>;
let pdfFile: Converted;
beforeAll(async () => {
  t = await createTestDb();
  pdfFile = await convertPdf(await syntheticPdf(2), {
    tenant: crypto.randomUUID(),
    user: crypto.randomUUID(),
  });
}, 60_000);
afterAll(async () => {
  await t?.client.close();
});

const DRAWN = { type: "drawn", strokes: [[10, 10, 60, 80, 120, 40, 200, 150, 320, 60]] };
const fixedTermContent = (startDate: string, endDate: string) => ({
  values: {
    ...defaults(BUILTIN["fixed-term"]).values,
    "회사 서명자 직함": "대표이사",
    "계약 시작일": startDate,
    "계약 종료일": endDate,
    "근무 장소": "합성 사업장",
    "담당 업무": "합성 개발",
    "월 임금": "3500000",
    "임금 구성과 계산 방법": "기본급 3,500,000원",
    "회사 주소": "합성 회사 주소",
    "직원 주소": "합성 직원 주소",
    "회사 대표자": "합성 대표",
  },
  confirmed: true,
});
const businessNdaContent = (startDate: string, endDate: string) => ({
  values: {
    ...defaults(BUILTIN["business-nda"]).values,
    "회사 서명자 직함": "대표이사",
    "협의 목적": "합성 공동 사업 검토",
    "계약 시작일": startDate,
    "계약 종료일": endDate,
    "회사 주소": "합성 회사 주소",
    "회사 대표자": "합성 대표",
    "상대방 주소": "합성 상대방 주소",
  },
  confirmed: true,
});

async function setupEnv() {
  const c = await setupSigning(t.db);
  const exec = await c.open("exec");
  const member = await c.open("a1");
  const { code } = await c.enroll(exec);
  const external = new ContractExternal(t.db, () => c.contractKeys, c.now);
  // fixture의 기준 날짜는 2026-10-30이다.
  const completeFixedTerm = async (endDate: string, startDate = "2026-01-01") => {
    const { id } = await c.as("hrAll", (tx) =>
      c.drafts.create(tx, {
        employeeId: c.people.a1,
        employeeUserId: c.users.a1,
        companySignerId: c.users.exec,
        template: { id: null, kind: "fixed-term", revision: BUILTIN_REVISION },
        content: fixedTermContent(startDate, endDate),
      }),
    );
    await c.as("hrAll", (tx) => c.drafts.request(tx, id, 1, 7));
    c.advance(30);
    // 가상 시계가 며칠 앞당겨진 뒤에도 서명할 수 있게 세션을 새로 연다.
    const freshExec = await c.open("exec");
    const freshMember = await c.open("a1");
    await freshExec.run((tx, s) =>
      c.signing.sign(tx, s, c.input(id, { signature: DRAWN, code: code() }), c.client),
    );
    await freshMember.run((tx, s) => c.signing.sign(tx, s, c.input(id), c.client));
    return id;
  };
  const completeBusiness = async (
    actor: Parameters<typeof c.as>[0],
    endDate: string,
    upload = false,
  ) => {
    const { id } = await c.as(actor, (tx) =>
      upload
        ? c.drafts.createUpload(
            tx,
            {
              title: "합성 올린 계약",
              signerTitle: "대표이사",
              external: PERSON,
              companySignerId: c.users.exec,
              expiresOn: endDate || undefined,
            },
            pdfFile,
          )
        : c.drafts.create(tx, {
            external: COMPANY,
            companySignerId: c.users.exec,
            template: { id: null, kind: "business-nda", revision: BUILTIN_REVISION },
            content: businessNdaContent("2026-01-01", endDate),
          }),
    );
    if (upload) {
      await c.as(actor, (tx) =>
        c.drafts.reviseUpload(tx, id, 1, {
          title: "합성 올린 계약",
          signerTitle: "대표이사",
          external: PERSON,
          expiresOn: endDate || undefined,
          marks: MARKS,
          confirmed: true,
        }),
      );
    }
    const rev = upload ? 2 : 1;
    await c.as(actor, (tx) => c.drafts.request(tx, id, rev, 7));
    c.advance(30);
    const freshExec = await c.open("exec");
    await freshExec.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(id, { signature: DRAWN, code: code(), expectedRevision: rev }),
        c.client,
      ),
    );
    const link = await c.as(actor, async (tx) => {
      const { testLink } = await import("./mail");
      return (await testLink(tx, id)).path.replace("/sign#token=", "");
    });
    const who = upload ? PERSON : COMPANY;
    const session = await external.verify(link, {
      notice: true,
      name: who.name,
      phone: who.phone,
    });
    await external.sign(
      session,
      {
        id,
        expectedRevision: rev,
        consent: true,
        signature: { type: "typed", name: who.name },
        name: who.name,
        phone: who.phone,
      },
      c.client,
      async () => "mocked",
    );
    return id;
  };
  return { c, exec, member, code, completeFixedTerm, completeBusiness };
}

describe("전자계약 만료·갱신 알림 (E1~E8)", () => {
  it("긴급도 단계(60/30/7/만료 지남)와 기간제 안내 기준을 판정한다", () => {
    expect(expiryUrgency(-3)).toMatchObject({ level: "overdue", tone: "danger" });
    expect(expiryUrgency(0)).toMatchObject({ level: "urgent", tone: "danger" });
    expect(expiryUrgency(7)).toMatchObject({ level: "urgent", tone: "danger" });
    expect(expiryUrgency(8)).toMatchObject({ level: "warning", tone: "warning" });
    expect(expiryUrgency(30)).toMatchObject({ level: "warning", tone: "warning" });
    expect(expiryUrgency(31)).toMatchObject({ level: "upcoming", tone: "" });
    expect(isFixedTermTemplate("fixed-term-v2")).toBe(true);
    expect(isFixedTermTemplate("employment-v2")).toBe(false);
    expect(FIXED_TERM_NOTICE).toContain("2년을 넘겨");
  });

  it("정규직과 60일 밖·미완료 계약은 빼고, 60일 이내·지난 계약은 담당자에게만 구역별로 보인다", async () => {
    const { c, exec, member, code, completeFixedTerm, completeBusiness } = await setupEnv();
    // 정규직 완료 계약(E1 제외 대상)
    const empId = await c.requested();
    c.advance(30);
    await exec.run((tx, s) =>
      c.signing.sign(tx, s, c.input(empId, { signature: DRAWN, code: code() }), c.client),
    );
    await member.run((tx, s) => c.signing.sign(tx, s, c.input(empId), c.client));

    // 기준일 2026-10-30 기준: 지난 계약(-5일), 긴급(+5일), 60일 밖(+80일)
    const overdueId = await completeFixedTerm("2026-10-25");
    const urgentId = await completeFixedTerm("2026-11-04");
    const farId = await completeFixedTerm("2027-01-20");

    // 업무 계약 권한 부여: lead2(작성자), hrAll(관리자)
    await c.as("admin", (tx) => contractAccess.grant(tx, c.users.lead2, "author"));
    await c.as("admin", (tx) => contractAccess.grant(tx, c.users.hrAll, "manager"));
    const bizSoonId = await completeBusiness("lead2", "2026-11-05", false);
    const bizUploadSoonId = await completeBusiness("lead2", "2026-11-20", true);
    const bizUploadNoEndId = await completeBusiness("lead2", "", true);

    // HR 목록: 종료일이 지난 계약, 긴급 계약만 순서대로 보임(정규직·60일 밖·업무 계약 제외)
    const hrList = await c.as("hrAll", (tx) => contractExpiry.list(tx, "hr"));
    expect(hrList.rows.map((r) => r.id)).toEqual([overdueId, urgentId]);
    expect(hrList.rows.map((r) => r.daysLeft)).toEqual([-5, 5]);
    expect(hrList.rows.every((r) => r.id !== empId && r.id !== farId)).toBe(true);

    // 지정 범위 HR(hrSales): 영업부(a1) 계약은 보이지만 업무 계약은 0건
    expect(await c.as("hrSales", (tx) => contractExpiry.counts(tx))).toEqual({
      hrCount: 2,
      businessCount: 0,
      hrUrgent: 2,
      businessUrgent: 0,
    });
    expect((await c.as("hrSales", (tx) => contractExpiry.list(tx, "business"))).rows).toEqual([]);

    // 업무 계약 작성자(lead2): 본인 업무 계약 2건만 보이고 HR 계약은 0건
    const leadBiz = await c.as("lead2", (tx) => contractExpiry.list(tx, "business"));
    expect(leadBiz.rows.map((r) => r.id)).toEqual([bizSoonId, bizUploadSoonId]);
    expect(leadBiz.rows.every((r) => r.id !== bizUploadNoEndId)).toBe(true);
    expect(await c.as("lead2", (tx) => contractExpiry.counts(tx))).toEqual({
      hrCount: 0,
      businessCount: 2,
      hrUrgent: 0,
      businessUrgent: 1,
    });

    // HR 겸 업무 계약 관리자(hrAll): 양쪽 구역 건수 모두 합산 표시
    expect(await c.as("hrAll", (tx) => contractExpiry.counts(tx))).toEqual({
      hrCount: 2,
      businessCount: 2,
      hrUrgent: 2,
      businessUrgent: 1,
    });

    // 일반 직원·회사 서명자(E5): 알리지 않음(0건, 빈 목록)
    for (const user of ["a1", "exec"] as const) {
      expect(await c.as(user, (tx) => contractExpiry.counts(tx))).toEqual({
        hrCount: 0,
        businessCount: 0,
        hrUrgent: 0,
        businessUrgent: 0,
      });
      expect((await c.as(user, (tx) => contractExpiry.list(tx, "hr"))).rows).toEqual([]);
      await expect(
        c.as(user, (tx) => contractExpiry.end(tx, urgentId, "권한 없음")),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
  });

  it("갱신·종료·나중에를 처리하면 목록에서 사라지고 기록과 감사가 남으며, 이미 처리된 계약은 다시 처리할 수 없다", async () => {
    const { c, completeFixedTerm, completeBusiness } = await setupEnv();
    const renewTarget = await completeFixedTerm("2026-11-10");
    const endTarget = await completeFixedTerm("2026-11-12");
    const snoozeTarget = await completeFixedTerm("2026-11-15");

    // 1) 나중에(snooze): 잘못된 날짜 거부, 줄바꿈 메모 허용, 지정일 전 숨김 → 지정일에 재노출 → 종료 전환
    await expect(
      c.as("hrAll", (tx) => contractExpiry.snooze(tx, snoozeTarget, "2026-10-30")),
    ).rejects.toMatchObject({ code: "INPUT" });
    await expect(
      c.as("hrAll", (tx) => contractExpiry.snooze(tx, snoozeTarget, "2028-01-01")),
    ).rejects.toMatchObject({ code: "INPUT" });
    await c.as("hrAll", (tx) =>
      contractExpiry.snooze(tx, snoozeTarget, "2026-11-05", "1차 협의\n부서장 확인 대기"),
    );
    expect(
      (await c.as("hrAll", (tx) => contractExpiry.list(tx, "hr"))).rows.map((r) => r.id),
    ).not.toContain(snoozeTarget);

    // 2) 종료(end): 목록에서 영구 제거되고 다시 처리할 수 없음
    await c.as("hrAll", (tx) => contractExpiry.end(tx, endTarget, "계약 기간\n만료 종료"));
    expect(
      (await c.as("hrAll", (tx) => contractExpiry.list(tx, "hr"))).rows.map((r) => r.id),
    ).not.toContain(endTarget);
    await expect(c.as("hrAll", (tx) => contractExpiry.end(tx, endTarget))).rejects.toMatchObject({
      code: "CONFLICT",
    });

    // 3) 갱신(renew): 내용을 복사하고 기간 칸만 비운 새 초안을 만들며 원래 계약은 목록에서 제거
    const renewed = await c.as("hrAll", (tx) => c.drafts.renew(tx, renewTarget, "1년 연장"));
    const fresh = await c.as("hrAll", (tx) => c.drafts.get(tx, renewed.id));
    expect(fresh.status).toBe("draft");
    expect(fresh.snapshot.values["근무 장소"]).toBe("합성 사업장");
    expect(fresh.snapshot.values["월 임금"]).toBe("3500000");
    expect(fresh.snapshot.values["계약 시작일"]).toBe("");
    expect(fresh.snapshot.values["계약 종료일"]).toBe("");
    expect(fresh.snapshot.confirmed).toBe(false);
    expect(contractEndDate(fresh.snapshot)).toBeNull();
    // 이미 갱신된 계약은 다시 갱신·종료할 수 없다.
    await expect(c.as("hrAll", (tx) => c.drafts.renew(tx, renewTarget))).rejects.toMatchObject({
      code: "CONFLICT",
    });
    const hist = await c.as("hrAll", (tx) => contractExpiry.history(tx, renewTarget));
    expect(hist[0]).toMatchObject({
      action: "renewed",
      renewedDocumentId: renewed.id,
      note: "1년 연장",
    });
    // 감사 로그에 3종류가 모두 남는다.
    const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.tenantId, c.tenantId));
    expect(logs.map((l) => l.action)).toEqual(
      expect.arrayContaining([
        "econtract.expiry.snooze",
        "econtract.expiry.end",
        "econtract.expiry.renew",
      ]),
    );

    // 4) 다시 알림 날짜(2026-11-05)가 되면 snoozeTarget이 다시 목록에 나타나고, 종료하면 최종 사라진다.
    c.advance(7 * 86_400);
    const later = await c.as("hrAll", (tx) => contractExpiry.list(tx, "hr"));
    expect(later.rows.map((r) => r.id)).toEqual([snoozeTarget]);
    expect(later.rows[0].snoozedCount).toBe(1);
    await c.as("hrAll", (tx) => contractExpiry.end(tx, snoozeTarget, "협의 후 종료"));
    expect((await c.as("hrAll", (tx) => contractExpiry.list(tx, "hr"))).rows).toEqual([]);

    // 5) 올린 PDF는 drafts.renew를 거부하고 createUpload(renewalOf)로 갱신 연결하며, 교차 구역 renewalOf는 막는다.
    await c.as("admin", (tx) => contractAccess.grant(tx, c.users.hrAll, "manager"));
    const uploadId = await completeBusiness("hrAll", "2026-11-20", true);
    await expect(c.as("hrAll", (tx) => c.drafts.renew(tx, uploadId))).rejects.toMatchObject({
      code: "INPUT",
    });
    // HR 계약을 업무 계약 PDF의 renewalOf로 연결할 수 없다.
    const hrAnother = await completeFixedTerm("2026-11-25");
    await expect(
      c.as("hrAll", (tx) =>
        c.drafts.createUpload(
          tx,
          {
            title: "교차 구역 시도",
            signerTitle: "대표이사",
            external: PERSON,
            companySignerId: c.users.exec,
            expiresOn: "2027-11-25",
            renewalOf: hrAnother,
          },
          pdfFile,
        ),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const uploadRenewed = await c.as("hrAll", (tx) =>
      c.drafts.createUpload(
        tx,
        {
          title: "합성 올린 계약 2027",
          signerTitle: "대표이사",
          external: PERSON,
          companySignerId: c.users.exec,
          expiresOn: "2027-11-20",
          renewalOf: uploadId,
        },
        pdfFile,
      ),
    );
    const bizAfter = await c.as("hrAll", (tx) => contractExpiry.list(tx, "business"));
    expect(bizAfter.rows.map((r) => r.id)).not.toContain(uploadId);
    const uploadHist = await c.as("hrAll", (tx) => contractExpiry.history(tx, uploadId));
    expect(uploadHist[0]).toMatchObject({
      action: "renewed",
      renewedDocumentId: uploadRenewed.id,
    });
  });

  it("직원이 중지되면 갱신을 막고, 직접 SQL 쓰기와 감사 누락을 DB가 거부한다", async () => {
    const { c, completeFixedTerm } = await setupEnv();
    const id = await completeFixedTerm("2026-11-10");

    // 감사 로그 없이 직접 DB 함수만 호출하면 커밋 시 트리거가 거부한다.
    await expect(
      c.as("hrAll", (tx) =>
        tx.execute(
          sql`select app_econtract_record_expiry(${crypto.randomUUID()}::uuid, ${id}::uuid, 'ended', null::date, null::uuid, null)`,
        ),
      ),
    ).rejects.toThrow("Contract expiry audit required");

    // 표에 직접 INSERT할 수 없다.
    await expect(
      c.as("hrAll", (tx) =>
        tx.insert(contractExpiryActions).values({
          documentId: id,
          action: "ended",
          actedBy: c.users.hrAll,
        }),
      ),
    ).rejects.toThrow();

    // 직원이 중지되면 갱신 초안은 만들 수 없고, 종료 처리는 가능하다.
    await c.as("admin", (tx) => disableUser(tx, c.users.a1));
    await expect(c.as("hrAll", (tx) => c.drafts.renew(tx, id))).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await c.as("hrAll", (tx) => contractExpiry.end(tx, id, "퇴사"))).toEqual({
      id,
      action: "ended",
    });
  });
});
