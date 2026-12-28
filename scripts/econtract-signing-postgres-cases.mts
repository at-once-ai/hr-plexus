import assert from "node:assert/strict";
import { eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { AuthError, asSystem, resetSecondFactor, type Session } from "@/modules/auth";
import { auditLogs, secondFactors, users } from "@/modules/auth/schema";
import {
  ContractConsents,
  ContractDocuments,
  contractExpiry,
  notifyContract,
} from "@/modules/econtract";
import { BUILTIN, BUILTIN_REVISION } from "@/modules/econtract/builtin";
import { defaults } from "@/modules/econtract/content";
import {
  contractClosures,
  contractDrafts,
  contractRevisions,
  contractSignatures,
} from "@/modules/econtract/schema";
import { listEvents } from "@/modules/events";
import { afterAuditWrite } from "@/test/audit-interleave";
import { PASSWORD } from "@/test/auth-fixture";
import { syntheticContent } from "@/test/econtract-fixture";
import { setupSigning } from "@/test/signing-fixture";

type Race = (
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (mark: (tx: Tx) => Promise<void>) => Promise<unknown>,
) => Promise<PromiseSettledResult<unknown>[]>;
type Act = (tx: Tx) => Promise<unknown>;

export async function econtractSigningPostgresCases(db: Db, race: Race) {
  const c = await setupSigning(db);
  const other = await setupSigning(db);
  const exec = await c.open("exec");
  const member = await c.open("a1");
  const { code } = await c.enroll(exec);
  const drawn = { type: "drawn", strokes: [[10, 10, 60, 80, 120, 40, 200, 150, 320, 60]] };
  // 인증 실패를 돌려받으면 라우트처럼 던져 결과를 구분한다.
  const sign = async (tx: Tx, session: Session, over: Record<string, unknown>) => {
    const result = await c.signing.sign(tx, session, c.input("", over), c.client);
    if (result instanceof AuthError) throw result;
    return result;
  };
  const asCompany =
    (id: string, value = code()): Act =>
    (tx) =>
      sign(tx, exec.session, { id, signature: drawn, code: value });
  const asEmployee =
    (id: string): Act =>
    (tx) =>
      sign(tx, member.session, { id });
  const pair = (
    first: [Parameters<typeof c.as>[0], Act],
    second: [Parameters<typeof c.as>[0], Act],
  ) =>
    race(
      (ready, gate) =>
        c.as(first[0], async (tx) => {
          await first[1](tx);
          ready();
          await gate;
        }),
      (mark) =>
        c.as(second[0], async (tx) => {
          await mark(tx);
          return second[1](tx);
        }),
    );
  const refused = (raced: PromiseSettledResult<unknown>[], expected: string) => {
    assert.equal(raced[0].status, "fulfilled");
    assert.equal(raced[1].status, "rejected");
    if (raced[1].status === "rejected") assert.equal(raced[1].reason.code, expected);
  };
  const statusOf = async (id: string) =>
    (await db.select().from(contractDrafts).where(eq(contractDrafts.id, id)))[0].status;
  const signaturesOf = (id: string) =>
    db.select().from(contractSignatures).where(eq(contractSignatures.documentId, id));

  // 같은 차례의 서명 두 번, 서명과 취소·거절이 겹치면 먼저 끝난 하나만 남는다.
  const twice = await c.requested();
  refused(await pair(["exec", asCompany(twice)], ["exec", asCompany(twice)]), "CONFLICT");
  assert.equal((await signaturesOf(twice)).length, 1);
  refused(
    await pair(
      ["a1", asEmployee(twice)],
      ["hrAll", (tx) => c.signing.recall(tx, twice, 1, "늦은 취소")],
    ),
    "CONFLICT",
  );
  assert.equal(await statusOf(twice), "completed");
  c.advance(30);
  const recalled = await c.requested();
  refused(
    await pair(
      ["hrAll", (tx) => c.signing.recall(tx, recalled, 1, "먼저 취소")],
      ["exec", asCompany(recalled)],
    ),
    "NOT_FOUND",
  );
  assert.deepEqual([await statusOf(recalled), await signaturesOf(recalled)], ["recalled", []]);
  const declined = await c.requested();
  await c.as("exec", asCompany(declined));
  refused(
    await pair(
      ["a1", (tx) => c.signing.decline(tx, declined, 1, "먼저 거절")],
      ["a1", asEmployee(declined)],
    ),
    "NOT_FOUND",
  );
  assert.equal(await statusOf(declined), "declined");
  console.log("전자계약 PG12 실제잠금대기 이중서명·서명/취소/거절 경합은 먼저 끝난 하나만 통과");

  // 같은 인증 번호를 두 로그인이 동시에 쓰면 하나만 받아들인다.
  c.advance(30);
  const again = await c.open("exec");
  const value = code();
  const codes = await pair(
    ["exec", (tx) => c.factor.verify(tx, exec.session, value)],
    ["exec", (tx) => c.factor.verify(tx, again.session, value)],
  );
  assert.deepEqual(
    codes.map((r) => r.status === "fulfilled" && r.value instanceof AuthError),
    [false, true],
  );
  c.advance(30);
  const next = await c.requested();
  refused(
    await pair(
      ["admin", (tx) => resetSecondFactor(tx, c.users.exec)],
      ["exec", asCompany(next, code())],
    ),
    "SECOND_FACTOR_SETUP",
  );
  assert.deepEqual(await signaturesOf(next), []);
  await assert.rejects(exec.run(async () => 1));
  console.log("전자계약 PG13 실제잠금대기 같은 인증번호 동시사용·초기화 선행 서명 거부 통과");

  const fresh = await c.open("exec");
  const renewed = await c.enroll(fresh);
  await assert.rejects(
    fresh.run((tx, s) =>
      c.signing.sign(
        tx,
        s,
        c.input(next, { signature: drawn, code: renewed.code(), password: "wrong-pass-1" }),
        c.client,
      ),
    ),
    (error: AuthError) => error.code === "WRONG_PASSWORD",
  );
  const [account] = await db.select().from(users).where(eq(users.id, c.users.exec));
  assert.equal(account.failedAttempts, 1);
  let crossings = 0;
  const cross = async () => {
    await other.run((tx) => tx.execute(sql`select 1`));
    crossings++;
  };
  await fresh.run((tx, s) =>
    c.signing.sign(
      afterAuditWrite(tx, cross),
      s,
      c.input(next, { signature: drawn, code: renewed.code() }),
      c.client,
    ),
  );
  assert.ok(crossings > 0);
  const [signature] = await signaturesOf(next);
  const logs = await db.select().from(auditLogs).where(eq(auditLogs.targetId, next));
  assert.ok(
    logs.some(
      (l) => l.action === "econtract.sign" && l.writeTransactionId === signature.writeTransactionId,
    ),
  );
  assert.ok(!JSON.stringify([signature, logs]).includes("차대표"));
  console.log("전자계약 PG14 틀린 비밀번호 횟수 커밋·서명과 감사의 같은 트랜잭션·암호화 통과");

  // 직접 SQL
  const sealed = { keyVersion: "x", nonce: "", tag: "", ciphertext: "" };
  const forged = {
    documentId: next,
    revision: 1,
    party: "employee" as const,
    signerId: c.users.a1,
    sealed,
  };
  for (const user of ["hrAll", "a1"] as const)
    await assert.rejects(c.as(user, (tx) => tx.insert(contractSignatures).values(forged)));
  await assert.rejects(
    c.as("hrAll", (tx) =>
      tx.update(contractDrafts).set({ status: "completed" }).where(eq(contractDrafts.id, next)),
    ),
  );
  const call = (tx: Tx) =>
    tx.execute(
      sql`select app_econtract_sign(${next}::uuid, 1, 'employee', ${JSON.stringify(sealed)}::jsonb) as ok`,
    );
  assert.equal((await c.as("hrAll", call)).rows[0].ok, false);
  await assert.rejects(c.as("a1", call));
  await assert.rejects(
    c.as("a1", (tx) => tx.execute(sql`select app_econtract_turn(${next}::uuid, 1)`)),
  );
  await assert.rejects(c.as("hrAll", (tx) => tx.delete(contractSignatures)));
  for (const table of [contractRevisions, contractSignatures, contractClosures])
    for (const user of ["a1", "exec", "admin"] as const)
      assert.deepEqual(await c.as(user, (tx) => tx.select().from(table)), []);
  for (const user of ["hrAll", "admin", "exec"] as const)
    assert.deepEqual(await c.as(user, (tx) => tx.select().from(secondFactors)), []);
  await assert.rejects(other.as("exec", (tx) => c.signing.get(tx, next)));
  for (const query of [
    sql`select sealed from econtract_signatures`,
    sql`select sealed from econtract_closures`,
    sql`select secret from auth_second_factors`,
  ])
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_archive_check_owner`);
        await tx.execute(query);
      }),
    );
  assert.equal(await statusOf(next), "company_signed");
  await member.run((tx, s) => c.signing.sign(tx, s, c.input(next), c.client));
  assert.equal(await statusOf(next), "completed");
  console.log("전자계약 PG15 직접SQL 서명위조/상태우회/삭제·타역할/타고객사 열람 거부 통과");

  // 완료 PDF: 두 사람이 동시에 처음 열어도 문서는 하나다. 권한 밖과 직접 SQL은 거부한다.
  const documents = new ContractDocuments(() => c.contractKeys);
  const files = async () =>
    (await db.execute(sql`select number from econtract_documents where document_id=${next}`)).rows;
  assert.equal((await files()).length, 1);
  await db.execute(sql`delete from econtract_documents where document_id=${next}`);
  const opened = await pair(
    ["hrAll", (tx) => documents.original(tx, next)],
    ["a1", (tx) => documents.original(tx, next)],
  );
  const numbers = opened.map((r) => {
    if (r.status === "rejected") throw r.reason;
    return (r.value as { number: string } | undefined)?.number;
  });
  assert.equal((await files()).length, 1);
  assert.equal(numbers[1], (await files())[0].number);
  const { pdf } = await c.as("a1", (tx) => documents.original(tx, next));
  const copy = await documents.copy(pdf, { email: "a@synthetic.test", at: "2026-10-30 12:00:00" });
  await c.as("a1", (tx) => documents.record(tx, next, copy, null));
  assert.equal((await c.as("hrSales", (tx) => documents.history(tx, next))).downloads.length, 1);
  for (const user of ["admin", "lead2", "m2"] as const) {
    await assert.rejects(c.as(user, (tx) => documents.original(tx, next)));
    await assert.rejects(c.as(user, (tx) => documents.record(tx, next, copy, null)));
    assert.deepEqual((await c.as(user, (tx) => documents.history(tx, next))).downloads, []);
  }
  await assert.rejects(other.as("hrAll", (tx) => documents.original(tx, next)));
  for (const query of [
    sql`select sealed from econtract_documents`,
    sql`select copy_hash from econtract_downloads`,
    sql`select app_econtract_log_download(${next}::uuid, ${next}::uuid, ${"0".repeat(64)}, null)`,
  ])
    await assert.rejects(c.as("hrAll", (tx) => tx.execute(query)));
  for (const query of [
    sql`select sealed from econtract_documents`,
    sql`select user_id from econtract_downloads`,
    sql`select status from econtract_deliveries`,
  ])
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role operator_archive_check_owner`);
        await tx.execute(query);
      }),
    );
  const sent: string[] = [];
  const keys = () => c.contractKeys;
  const sender = async (message: { to: string }) => {
    sent.push(message.to);
    return "mocked" as const;
  };
  assert.equal(await notifyContract((fn) => c.as("a1", fn), next, { sender, keys }), "mocked");
  assert.deepEqual(sent, [c.email("exec"), c.email("a1")]);
  assert.equal(await notifyContract((fn) => c.as("m2", fn), next, { sender, keys }), null);
  // 두 HR이 함께 다시 보내도 한 번만 나간다.
  await db.execute(
    sql`update econtract_deliveries set attempted_at = attempted_at - interval '2 minutes'`,
  );
  sent.length = 0;
  const again2 = await Promise.allSettled(
    (["hrAll", "hrSales"] as const).map((user) =>
      notifyContract((fn) => c.as(user, fn), next, { resend: true, sender, keys }),
    ),
  );
  assert.deepEqual(again2.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(sent.length, 2);
  console.log(
    "전자계약 PG17 완료PDF 동시생성은 하나만·내려받기/메일 기록·타역할/타고객사/직접SQL 거부 통과",
  );

  // 기한이 지난 요청은 새 판으로만 이어지고 옛 서명은 옛 판에 남는다.
  c.advance(30);
  const late = await c.requested();
  await fresh.run((tx, s) =>
    c.signing.sign(
      tx,
      s,
      c.input(late, { signature: drawn, code: renewed.code(), password: PASSWORD }),
      c.client,
    ),
  );
  c.advance(8 * 86400);
  const lateMember = await c.open("a1");
  await assert.rejects(
    lateMember.run((tx, s) => c.signing.sign(tx, s, c.input(late), c.client)),
    (error: { code?: string }) => error.code === "CONFLICT",
  );
  await c.as("hrAll", (tx) => c.drafts.revise(tx, late, 1, syntheticContent()));
  await c.as("hrAll", (tx) => c.drafts.request(tx, late, 2, 7));
  const rounds = await c.as("hrSales", (tx) => c.signing.rounds(tx, late));
  assert.deepEqual(
    rounds.map((r) => [r.revision, r.signatures.length]),
    [
      [2, 0],
      [1, 1],
    ],
  );
  console.log(
    "전자계약 PG16 만료 뒤 서명 거부·새 판 재요청·옛 서명 분리 통과(신규6종/실제잠금경합7건)",
  );

  // PG23: 만료 계약에 갱신과 종료가 동시에 도착하면 먼저 끝난 하나만 남고 두 번째는 거부된다(E6).
  c.advance(30);
  const { id: expId } = await c.as("hrAll", (tx) =>
    c.drafts.create(tx, {
      employeeId: c.people.a1,
      employeeUserId: c.users.a1,
      companySignerId: c.users.exec,
      template: { id: null, kind: "fixed-term", revision: BUILTIN_REVISION },
      content: {
        values: {
          ...defaults(BUILTIN["fixed-term"]).values,
          "회사 서명자 직함": "대표이사",
          "계약 시작일": "2026-01-01",
          "계약 종료일": "2026-11-20",
          "근무 장소": "합성 사업장",
          "담당 업무": "합성 개발",
          "월 임금": "3500000",
          "임금 구성과 계산 방법": "기본급 3,500,000원",
          "회사 주소": "합성 회사 주소",
          "직원 주소": "합성 직원 주소",
          "회사 대표자": "합성 대표",
        },
        confirmed: true,
      },
    }),
  );
  await c.as("hrAll", (tx) => c.drafts.request(tx, expId, 1, 7));
  c.advance(30);
  const lateExec = await c.open("exec");
  await lateExec.run((tx, s) =>
    c.signing.sign(
      tx,
      s,
      c.input(expId, { signature: drawn, code: renewed.code(), password: PASSWORD }),
      c.client,
    ),
  );
  await lateMember.run((tx, s) => c.signing.sign(tx, s, c.input(expId), c.client));
  const racedExpiry = await pair(
    ["hrAll", (tx) => c.drafts.renew(tx, expId, "동시 갱신")],
    ["hrSales", (tx) => contractExpiry.end(tx, expId, "동시 종료")],
  );
  refused(racedExpiry, "CONFLICT");
  assert.equal((await c.as("hrAll", (tx) => contractExpiry.history(tx, expId))).length, 1);
  console.log("전자계약 PG23 만료 계약 동시 갱신·종료 실제 잠금 경합은 먼저 끝난 하나만 통과");

  // PG24: 동의서 직원 단독 서명('동의하지 않음' 완료·PDF·직접 SQL 제약 거부·단독 서명/요청 취소 동시 경합, C2·C4).
  c.advance(30);
  const { id: consentId } = await c.as("hrAll", (tx) =>
    c.drafts.create(tx, {
      employeeId: c.people.a1,
      employeeUserId: c.users.a1,
      companySignerId: null,
      template: { id: null, kind: "privacy-consent", revision: BUILTIN_REVISION },
      content: {
        values: {
          ...defaults(BUILTIN["privacy-consent"], "privacy-consent").values,
          "수집·이용 목적": "사내 복지 안내 및 비상 연락망 운영",
          "수집·이용 항목": "성명, 개인 이메일, 비상연락처",
        },
        confirmed: true,
      },
    }),
  );
  // 직접 SQL로 단독 서식에 company_signer_id 지정·미완료 consent_choice 기록 거부
  await assert.rejects(
    db.execute(
      sql`update econtract_drafts set company_signer_id = ${c.users.exec} where id = ${consentId}`,
    ),
  );
  await assert.rejects(
    db.execute(sql`update econtract_drafts set consent_choice = 'agreed' where id = ${consentId}`),
  );
  await c.as("hrAll", (tx) => c.drafts.request(tx, consentId, 1, 7));
  const consentMember = await c.open("a1");
  // 동의 선택 없이 서명 거부
  await assert.rejects(
    consentMember.run((tx, s) =>
      c.signing.sign(tx, s, c.input(consentId, { signature: drawn }), c.client),
    ),
    (error: { code?: string }) => error.code === "INPUT",
  );
  // '동의하지 않음'으로 정상 완료 + 1인 PDF 생성
  const consentDone = await consentMember.run((tx, s) =>
    c.signing.sign(
      tx,
      s,
      c.input(consentId, { signature: drawn, consentChoice: "declined" }),
      c.client,
    ),
  );
  assert.equal(consentDone.completed, true);
  const { pdf: consentPdf } = await c.as("a1", (tx) => documents.original(tx, consentId));
  assert.equal(consentPdf.subarray(0, 5).toString(), "%PDF-");
  const consentRead = await c.as("hrAll", (tx) => c.drafts.get(tx, consentId));
  assert.equal(consentRead.consentChoice, "declined");
  // 단독 서명 동시 경합: 직원 서명과 HR 요청 취소가 동시에 도착하면 하나만 성공한다.
  const { id: raceSoloId } = await c.as("hrAll", (tx) =>
    c.drafts.create(tx, {
      employeeId: c.people.a1,
      employeeUserId: c.users.a1,
      companySignerId: null,
      template: { id: null, kind: "nda-pledge", revision: BUILTIN_REVISION },
      content: {
        values: { ...defaults(BUILTIN["nda-pledge"], "nda-pledge").values },
        confirmed: true,
      },
    }),
  );
  await c.as("hrAll", (tx) => c.drafts.request(tx, raceSoloId, 1, 7));
  const racedSolo = await pair(
    ["a1", (tx) => sign(tx, consentMember.session, { id: raceSoloId, signature: drawn })],
    ["hrAll", (tx) => c.signing.recall(tx, raceSoloId, 1, "동시 취소")],
  );
  refused(racedSolo, "CONFLICT");
  assert.equal(await statusOf(raceSoloId), "completed");
  console.log(
    "전자계약 PG24 동의서 단독 서명('동의하지 않음' 완료·PDF·DB제약·서명/취소 실제 잠금 경합) 통과",
  );

  // PG25: 동의 철회 요청·HR 동시 처리 실제 잠금 경합(먼저 끝난 하나만 처리·consent_withdrawn 이벤트 1건) 및 권한 격리(C7~C9).
  c.advance(30);
  const consents = new ContractConsents(() => c.contractKeys);
  const { id: withdrawDocId } = await c.as("hrAll", (tx) =>
    c.drafts.create(tx, {
      employeeId: c.people.a1,
      employeeUserId: c.users.a1,
      companySignerId: null,
      template: { id: null, kind: "performance-db-consent", revision: BUILTIN_REVISION },
      content: {
        values: {
          ...defaults(BUILTIN["performance-db-consent"], "performance-db-consent").values,
        },
        confirmed: true,
      },
    }),
  );
  await c.as("hrAll", (tx) => c.drafts.request(tx, withdrawDocId, 1, 7));
  const withdrawMember = await c.open("a1");
  await withdrawMember.run((tx, s) =>
    c.signing.sign(
      tx,
      s,
      c.input(withdrawDocId, { signature: drawn, consentChoice: "agreed" }),
      c.client,
    ),
  );
  // 직원이 동시에 같은 동의서에 중복 철회 요청을 보내면 먼저 끝난 1건만 접수되고 두 번째는 CONFLICT로 거부된다.
  const racedRequest = await pair(
    ["a1", (tx) => consents.requestWithdrawal(tx, withdrawDocId)],
    ["a1", (tx) => consents.requestWithdrawal(tx, withdrawDocId)],
  );
  refused(racedRequest, "CONFLICT");
  const reqW = await c.as("a1", (tx) => consents.withdrawal(tx, withdrawDocId));
  assert.ok(reqW);
  assert.equal(reqW.status, "requested");
  // 두 HR이 동시에 철회 처리를 시도하면 먼저 끝난 하나만 성공하고 두 번째는 CONFLICT로 거부된다.
  const racedResolve = await pair(
    ["hrAll", (tx) => consents.resolveWithdrawal(tx, withdrawDocId, "stopped_deleted")],
    [
      "hrSales",
      (tx) =>
        consents.resolveWithdrawal(tx, withdrawDocId, "retained_legal", {
          legalReason: "동시 법령 보관",
        }),
    ],
  );
  refused(racedResolve, "CONFLICT");
  const wInfo = await c.as("a1", (tx) => consents.withdrawal(tx, withdrawDocId));
  assert.equal(wInfo?.status, "stopped_deleted");
  const wEvents = await c.as("hrAll", (tx) =>
    asSystem(tx, () => listEvents(tx, { changeId: reqW.id })),
  );
  assert.equal(wEvents.length, 1);
  assert.equal(wEvents[0].kind, "consent_withdrawn");
  // 정리 검사 전용 역할은 econtract_consent_withdrawals의 내용 열을 읽을 수 없다.
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role operator_archive_check_owner`);
      await tx.execute(sql`select resolution_sealed from econtract_consent_withdrawals`);
    }),
  );
  console.log(
    "전자계약 PG25 동의 철회 요청·HR 동시 처리 실제 잠금 경합·consent_withdrawn 이벤트 1건·권한 격리 통과",
  );
}
