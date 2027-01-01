import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import sharp from "sharp";
import { postgresTestUrl } from "@/config/env";
import type { AppDbHandle, Db, Tx } from "@/db/client";
import { MIGRATIONS_FOLDER } from "@/db/migrate";
import { checkProdDb } from "@/lib/prod-preflight";
import { assignRole, disableUser, login, removeRole, withContext } from "@/modules/auth";
import { users } from "@/modules/auth/schema";
import {
  addOrgUpdate,
  addPersonnelAction,
  cancelChange,
  confirmChange,
  correctEmpFact,
  correctEmployee,
  createChange,
  employeeHistory,
  removeChangeEmployee,
} from "@/modules/core-hr";
import { employees } from "@/modules/core-hr/schema";
import { emitDue, listEvents } from "@/modules/events";
import { FIELD_KEYS, RecordCards } from "@/modules/hris";
import { Certificates, certificateHash } from "@/modules/hris/certificates";
import {
  changeEndDate,
  correctCreditUsage,
  listPeriods,
  recordCreditUsage,
  startSubscription,
} from "@/modules/subscription";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { atsPostgresCases } from "./ats-postgres-cases.mjs";
import { attendancePostgresCases } from "./attendance-postgres-cases.mjs";
import { auditTransactionPostgresCases } from "./audit-transaction-postgres-cases.mjs";
import { econtractBulkPostgresCases } from "./econtract-bulk-postgres-cases.mjs";
import { econtractExternalPostgresCases } from "./econtract-external-postgres-cases.mjs";
import { econtractPostgresCases } from "./econtract-postgres-cases.mjs";
import { econtractSigningPostgresCases } from "./econtract-signing-postgres-cases.mjs";
import { functionSearchPathPostgresCases } from "./function-search-path-postgres-cases.mjs";
import { headcountPostgresCases } from "./headcount-postgres-cases.mjs";
import { helpdeskAnswerPostgresCases } from "./helpdesk-answer-postgres-cases.mjs";
import { helpdeskConversationPostgresCases } from "./helpdesk-conversation-postgres-cases.mjs";
import { helpdeskCreditPostgresCases } from "./helpdesk-credit-postgres-cases.mjs";
import { helpdeskEvidencePostgresCases } from "./helpdesk-evidence-postgres-cases.mjs";
import { helpdeskInquiryPostgresCases } from "./helpdesk-inquiry-postgres-cases.mjs";
import { helpdeskLinkPostgresCases } from "./helpdesk-link-postgres-cases.mjs";
import { helpdeskPackagePostgresCases } from "./helpdesk-package-postgres-cases.mjs";
import { helpdeskPostgresCases } from "./helpdesk-postgres-cases.mjs";
import { helpdeskPublishPostgresCases } from "./helpdesk-publish-postgres-cases.mjs";
import { helpdeskRaceBoundaryPostgresCases } from "./helpdesk-race-boundaries-postgres-cases.mjs";
import { operatorAnnouncementPostgresCases } from "./operator-announcement-postgres-cases.mjs";
import { operatorArchiveLoginRacePostgresCases } from "./operator-archive-login-races-postgres-cases.mjs";
import { operatorArchiveRenameRacePostgresCases } from "./operator-archive-rename-races-postgres-cases.mjs";
import { operatorArchiveSubscriptionRacePostgresCases } from "./operator-archive-subscription-races-postgres-cases.mjs";
import { operatorFirstAdminRacePostgresCases } from "./operator-first-admin-races-postgres-cases.mjs";
import { operatorPostgresCases } from "./operator-postgres-cases.mjs";
import { operatorSubscriptionBoundaryPostgresCases } from "./operator-subscription-boundaries-postgres-cases.mjs";
import { orgDiagramPostgresCases } from "./org-diagram-postgres-cases.mjs";
import { rdsCompatPostgresCases } from "./rds-compat-postgres-cases.mjs";
import { supportAnnouncementPostgresCases } from "./support-announcements-postgres-cases.mjs";

async function oneSucceeds(jobs: Promise<unknown>[], reason: RegExp) {
  const results = await Promise.allSettled(jobs);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const failure = results.find((r) => r.status === "rejected");
  assert.match(String(failure?.reason), reason);
}

const pool = new pg.Pool({ connectionString: postgresTestUrl(), max: 5, statement_timeout: 20000 });

// 상대 트랜잭션이 실제 DB 잠금에서 기다리는 것을 확인해야 경합 시험으로 인정한다.
async function blockedRace(
  holder: (ready: () => void, gate: Promise<void>) => Promise<unknown>,
  contender: (markPid: (tx: Tx) => Promise<void>) => Promise<unknown>,
) {
  let signal!: () => void;
  let release!: () => void;
  let gotPid!: (pid: number) => void;
  const held = new Promise<void>((resolve) => {
    signal = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pidReady = new Promise<number>((resolve) => {
    gotPid = resolve;
  });
  const first = holder(signal, gate);
  let second: Promise<unknown> | undefined;
  let results: PromiseSettledResult<unknown>[] = [];
  try {
    await Promise.race([held, first]);
    second = contender(async (tx) => {
      const result = await tx.execute(sql`select pg_backend_pid() as pid`);
      gotPid(Number(result.rows[0].pid));
    });
    const pid = await Promise.race([
      pidReady,
      second.then(() => {
        throw new Error("경합 준비 전에 작업이 끝났습니다.");
      }),
    ]);
    const deadline = Date.now() + 10000;
    let blocked = false;
    while (Date.now() < deadline) {
      const state = await pool.query("select cardinality(pg_blocking_pids($1)) > 0 as blocked", [
        pid,
      ]);
      if (state.rows[0].blocked) {
        blocked = true;
        break;
      }
      await pool.query("select pg_sleep(0.01)");
    }
    assert.ok(blocked, "상대 트랜잭션의 실제 잠금 대기를 확인해야 합니다.");
  } finally {
    release();
    results = await Promise.allSettled(second ? [first, second] : [first]);
  }
  return results;
}
try {
  await rdsCompatPostgresCases(pool);
  const postgres = drizzle(pool);
  await migrate(postgres, { migrationsFolder: MIGRATIONS_FOLDER });
  // 두 드라이버의 쿼리·트랜잭션 공통 경로를 실행한다. 앱 기본 연결은 PGlite다.
  const db = postgres as unknown as Db;
  await functionSearchPathPostgresCases(db);
  await helpdeskPostgresCases(db, blockedRace);
  await helpdeskCreditPostgresCases(db, blockedRace);
  await helpdeskAnswerPostgresCases(db);
  await helpdeskEvidencePostgresCases(db);
  await orgDiagramPostgresCases(db);
  await econtractPostgresCases(db, blockedRace);
  await econtractSigningPostgresCases(db, blockedRace);
  await econtractBulkPostgresCases(db, blockedRace);
  await econtractExternalPostgresCases(db);
  await helpdeskPackagePostgresCases(db, blockedRace);
  await helpdeskLinkPostgresCases(db, blockedRace);
  await helpdeskPublishPostgresCases(db, blockedRace);
  await helpdeskConversationPostgresCases(db);
  await helpdeskInquiryPostgresCases(db, blockedRace);
  await auditTransactionPostgresCases(db);
  await attendancePostgresCases(db, blockedRace);
  await headcountPostgresCases(db, blockedRace);
  await atsPostgresCases(db, blockedRace);
  await helpdeskRaceBoundaryPostgresCases(db);
  const c = await setupAuthCompany(db);
  const other = await setupAuthCompany(db);
  const result = await c.run((tx) =>
    tx.select().from(employees).where(eq(employees.id, other.people.a1)),
  );
  assert.equal(result.length, 0);
  await c.run((tx) => assignRole(tx, c.users.a1, { role: "sysadmin" }));
  await oneSucceeds(
    [c.users.a1, c.users.admin].map((id) => c.run((tx) => removeRole(tx, id, "sysadmin"))),
    /마지막 시스템 관리자/,
  );

  const attempts = await Promise.allSettled(
    Array.from({ length: 3 }, () => login(db, { email: c.email("a1"), password: "시험 오류" })),
  );
  assert.ok(attempts.every((r) => r.status === "rejected" && r.reason.code === "LOGIN_FAILED"));
  const [account] = await c.run((tx) => tx.select().from(users).where(eq(users.id, c.users.a1)));
  assert.equal(account.failedAttempts, 3);

  const start = () =>
    withContext(
      db,
      c.tenantId,
      { kind: "system" },
      (tx) => startSubscription(tx, { module: "hr_ops", startDate: TODAY, basis: "병렬 시험" }),
      { today: TODAY },
    );
  await oneSucceeds([start(), start()], /겹칩니다/);
  const usage = await c.as("a1", (tx) =>
    recordCreditUsage(tx, { module: "hr_ops", feature: "시험", credits: 10 }),
  );
  const correct = () =>
    c.run((tx) =>
      correctCreditUsage(tx, { usageId: usage.id, credits: 10, reason: "중복 정정 시험" }),
    );
  await oneSucceeds([correct(), correct()], /남은 크레딧/);
  const sum = await c.run((tx) =>
    tx.execute(sql`select sum(credits)::int as total from credit_usages`),
  );
  assert.equal(sum.rows[0].total, 0);

  // 동시 기간 변경도 등록과 같은 고객사 잠금을 사용해야 한다.
  const period = (startDate: string, endDate: string) =>
    withContext(
      db,
      c.tenantId,
      { kind: "system" },
      (tx) =>
        startSubscription(tx, { module: "hris", startDate, endDate, basis: "기간 변경 경쟁 시험" }),
      { today: TODAY },
    );
  const p1 = await period("2027-01-01", "2027-01-31");
  const periods = await blockedRace(
    (ready, gate) =>
      c.run(async (tx) => {
        await changeEndDate(tx, {
          subscriptionId: p1.id,
          endDate: "2027-03-15",
          reason: "동시 연장",
        });
        ready();
        await gate;
      }),
    (mark) =>
      c.run(async (tx) => {
        await mark(tx);
        return startSubscription(tx, {
          module: "hris",
          startDate: "2027-02-01",
          endDate: "2027-02-28",
          basis: "빈 구간 동시 등록",
        });
      }),
  );
  assert.equal(periods[0].status, "fulfilled");
  assert.equal(periods[1].status, "rejected");
  if (periods[1].status === "rejected") assert.match(String(periods[1].reason), /겹칩니다/);

  // 서로 다른 조직 행의 동시 확정도 시점 검증 전에 직렬화한다(write skew 방지).
  const pendingOrg = async (org: string, parent: string) =>
    c.as("hrAll", async (tx) => {
      const id = await createChange(tx, { kind: "org", effectiveDate: "2027-01-01" });
      await addOrgUpdate(tx, id, org, { parentId: parent });
      return id;
    });
  const orgA = await pendingOrg(c.orgs.team1, c.orgs.team2);
  const orgB = await pendingOrg(c.orgs.team2, c.orgs.team1);
  const trees = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await confirmChange(tx, orgA);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        return confirmChange(tx, orgB);
      }),
  );
  assert.equal(trees[0].status, "fulfilled");
  assert.equal(trees[1].status, "rejected");
  if (trees[1].status === "rejected") assert.match(String(trees[1].reason), /순환/);

  const original = await c.run((tx) =>
    tx.select().from(employees).where(eq(employees.id, c.people.a2)),
  );
  const names = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await correctEmployee(tx, c.people.a2, { name: "동시 이름 A" }, { reason: "동시 정정" });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        return correctEmployee(tx, c.people.a2, { name: "동시 이름 B" }, { reason: "동시 정정" });
      }),
  );
  assert.ok(names.every((r) => r.status === "fulfilled"));
  const corrections = await c.run((tx) =>
    tx.execute(
      sql`select before_value, after_value from corrections where target_id = ${c.people.a2} and field = 'name'`,
    ),
  );
  const edits = corrections.rows as { before_value: string; after_value: string }[];
  const first = edits.find((r) => r.before_value === original[0].name);
  assert.ok(first);
  assert.equal(edits.filter((r) => r.before_value === first.after_value).length, 1);

  // 정정이 고객사 잠금을 보유한 상태에서 발생 처리를 시작한다.
  const eventChange = await c.as("hrAll", async (tx) => {
    const id = await createChange(tx, { kind: "personnel", effectiveDate: "2027-02-01" });
    await addPersonnelAction(tx, id, c.people.b1, { gradeId: c.codes.senior });
    await confirmChange(tx, id);
    return id;
  });
  const fact = (await c.as("hrAll", (tx) => employeeHistory(tx, c.people.b1))).find(
    (f) => f.changeId === eventChange,
  );
  assert.ok(fact);
  const correctionFirst = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await correctEmpFact(
          tx,
          fact.factId,
          { effectiveFrom: "2027-03-01" },
          { reason: "발생 경합" },
        );
        ready();
        await gate;
      }),
    (mark) =>
      c.run(async (tx) => {
        await mark(tx);
        return emitDue(tx, { today: "2027-02-01", changeId: eventChange });
      }),
  );
  assert.ok(correctionFirst.every((r) => r.status === "fulfilled"));
  const future = await c.run((tx) => listEvents(tx, { changeId: eventChange, phase: "effective" }));
  assert.equal(future.filter((e) => e.status === "emitted").length, 0);
  assert.ok(future.some((e) => e.status === "scheduled" && e.effectiveDate === "2027-03-01"));
  // 반대 순서에서도 이미 발생한 이벤트는 보존하고 정정 이벤트만 추가한다.
  const emissionFirst = await blockedRace(
    (ready, gate) =>
      c.run(async (tx) => {
        await emitDue(tx, { today: "2027-03-01", changeId: eventChange });
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        return correctEmpFact(
          tx,
          fact.factId,
          { effectiveFrom: "2027-04-01" },
          { reason: "발생 후 정정 경합" },
        );
      }),
  );
  assert.ok(emissionFirst.every((r) => r.status === "fulfilled"));
  const emitted = await c.run((tx) =>
    listEvents(tx, { changeId: eventChange, phase: "effective" }),
  );
  assert.equal(emitted.filter((e) => e.status === "emitted").length, 1);
  assert.equal(emitted.filter((e) => e.status === "scheduled").length, 0);

  const editable = await c.as("hrAll", async (tx) => {
    const id = await createChange(tx, { kind: "personnel", effectiveDate: "2027-05-01" });
    await addPersonnelAction(tx, id, c.people.a1, { gradeId: c.codes.senior });
    return id;
  });
  const editing = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        await confirmChange(tx, editable);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrAll", async (tx) => {
        await mark(tx);
        return removeChangeEmployee(tx, editable, c.people.a1);
      }),
  );
  assert.equal(editing[0].status, "fulfilled");
  assert.equal(editing[1].status, "rejected");
  if (editing[1].status === "rejected") assert.equal(editing[1].reason.code, "CHANGE_NOT_PENDING");

  const cancelling = await blockedRace(
    (ready, gate) =>
      c.as("hrAll", async (tx) => {
        const move = await createChange(tx, { kind: "personnel", effectiveDate: "2026-10-15" });
        await addPersonnelAction(tx, move, c.people.a1, { orgId: c.orgs.marketing });
        await confirmChange(tx, move);
        ready();
        await gate;
      }),
    (mark) =>
      c.as("hrSales", async (tx) => {
        await mark(tx);
        return cancelChange(tx, editable);
      }),
  );
  assert.equal(cancelling[0].status, "fulfilled");
  assert.equal(cancelling[1].status, "rejected");
  if (cancelling[1].status === "rejected") assert.equal(cancelling[1].reason.code, "FORBIDDEN");
  const cards = await setupAuthCompany(db);
  await withContext(
    db,
    cards.tenantId,
    { kind: "system" },
    (tx) =>
      startSubscription(tx, {
        module: "hris",
        startDate: TODAY,
        basis: "합성 카드 경쟁 시험",
      }),
    { today: TODAY },
  );
  const store = new RecordCards(() => ({
    active: "synthetic",
    keys: new Map([["synthetic", cardKey]]),
  }));
  const cardKey = randomBytes(32);
  await cards.as("admin", (tx) =>
    store.configure(tx, 0, Object.fromEntries(FIELD_KEYS.map((k) => [k, true]))),
  );
  const bankRows = (number: string) => [{ bankName: "합성 은행", number, holder: "합성 예금주" }];
  const assertRace = (results: PromiseSettledResult<unknown>[], code: string) => {
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].status, "rejected");
    if (results[1].status === "rejected") assert.equal(results[1].reason.code, code);
  };
  const cardEdit = await blockedRace(
    (ready, gate) =>
      cards.as("hrAll", async (tx) => {
        await store.save(
          tx,
          cards.people.a1.toUpperCase(),
          "bank",
          0,
          bankRows("000000001"),
          "첫 수정",
        );
        ready();
        await gate;
      }),
    (mark) =>
      cards.as("hrSales", async (tx) => {
        await mark(tx);
        return store.save(tx, cards.people.a1, "bank", 0, bankRows("000000002"), "경쟁 수정");
      }),
  );
  assertRace(cardEdit, "CONFLICT");
  let requestId = await cards.as("a1", (tx) =>
    store.request(tx, cards.people.a1, "bank", 1, bankRows("000000003"), "승인 경쟁"),
  );
  const approvals = await blockedRace(
    (ready, gate) =>
      cards.as("hrAll", async (tx) => {
        await store.decide(tx, requestId, "approved");
        ready();
        await gate;
      }),
    (mark) =>
      cards.as("hrSales", async (tx) => {
        await mark(tx);
        return store.decide(tx, requestId, "approved");
      }),
  );
  assertRace(approvals, "FINAL");
  assert.equal((await cards.as("hrAll", (tx) => store.history(tx, cards.people.a1))).length, 2);
  requestId = await cards.as("a1", (tx) =>
    store.request(tx, cards.people.a1, "bank", 2, bankRows("000000004"), "설정 경쟁"),
  );
  const settingApproval = await blockedRace(
    (ready, gate) =>
      cards.as("admin", async (tx) => {
        await store.configure(tx, 1, { "bank.number": false });
        ready();
        await gate;
      }),
    (mark) =>
      cards.as("hrAll", async (tx) => {
        await mark(tx);
        return store.decide(tx, requestId, "approved");
      }),
  );
  assertRace(settingApproval, "DISABLED");
  await assert.rejects(
    cards.as("hrAll", (tx) =>
      tx.execute(
        sql`update hr_card_requests set status = 'approved', reviewed_by = app_user_id(), reviewed_at = now() where id = ${requestId}`,
      ),
    ),
    /Failed query/,
  );
  await cards.as("admin", (tx) => store.configure(tx, 2, { "bank.number": true }));
  const editingApproval = await blockedRace(
    (ready, gate) =>
      cards.as("hrAll", async (tx) => {
        await store.save(tx, cards.people.a1, "bank", 2, bankRows("000000005"), "원본 변경");
        ready();
        await gate;
      }),
    (mark) =>
      cards.as("hrSales", async (tx) => {
        await mark(tx);
        return store.decide(tx, requestId, "approved");
      }),
  );
  assertRace(editingApproval, "CONFLICT");
  const scopeEdit = await blockedRace(
    (ready, gate) =>
      cards.as("hrAll", async (tx) => {
        const move = await createChange(tx, { kind: "personnel", effectiveDate: "2026-10-15" });
        await addPersonnelAction(tx, move, cards.people.a1, { orgId: cards.orgs.marketing });
        await confirmChange(tx, move);
        ready();
        await gate;
      }),
    (mark) =>
      cards.as("hrSales", async (tx) => {
        await mark(tx);
        return store.save(tx, cards.people.a1, "bank", 3, bankRows("000000006"), "범위 변경 경쟁");
      }),
  );
  assertRace(scopeEdit, "NOT_FOUND");
  const cc = await setupAuthCompany(db);
  await withContext(
    db,
    cc.tenantId,
    { kind: "system" },
    (tx) =>
      startSubscription(tx, { module: "hris", startDate: TODAY, basis: "증명서 합성 경쟁 시험" }),
    { today: TODAY },
  );
  const certs = new Certificates(() => ({
    active: "synthetic",
    keys: new Map([["synthetic", cardKey]]),
  }));
  const stamp = await sharp({ create: { width: 16, height: 16, channels: 4, background: "red" } })
    .png()
    .toBuffer();
  const issuer = {
    name: "합성 발급기관",
    representative: "합성 대표",
    address: "",
    enabled: true,
    reason: "시험",
  };
  await cc.as("hrAll", (tx) => certs.configure(tx, 0, issuer, stamp));
  const ci = { kind: "employment", fields: [], purpose: "", recipient: "" };
  let cp = await cc.as("hrAll", (tx) => certs.preview(tx, cc.people.a1, ci));
  const requestKey = crypto.randomUUID();
  const delegation = { confirmed: true, reason: "합성 대행" };
  const doubleIssue = await blockedRace(
    (ready, gate) =>
      cc.as("hrAll", async (tx) => {
        const id = await certs.issue(tx, cc.people.a1, ci, cp.expected, requestKey, delegation);
        ready();
        await gate;
        return id;
      }),
    (mark) =>
      cc.as("hrAll", async (tx) => {
        await mark(tx);
        return certs.issue(tx, cc.people.a1, ci, cp.expected, requestKey, delegation);
      }),
  );
  assert.equal(doubleIssue[0].status, "fulfilled");
  assert.equal(doubleIssue[1].status, "fulfilled");
  const certId = doubleIssue[0].status === "fulfilled" ? String(doubleIssue[0].value) : "";
  if (doubleIssue[1].status === "fulfilled") assert.equal(doubleIssue[1].value, certId);
  assert.equal((await cc.as("hrAll", (tx) => certs.list(tx))).rows.length, 1);
  cp = await cc.as("hrAll", (tx) => certs.preview(tx, cc.people.a1, ci));
  const correctingCertificate = await blockedRace(
    (ready, gate) =>
      cc.as("hrAll", async (tx) => {
        await correctEmployee(tx, cc.people.a1, { name: "합성 이름 정정" }, { reason: "시험" });
        ready();
        await gate;
      }),
    (mark) =>
      cc.as("hrAll", async (tx) => {
        await mark(tx);
        return certs.issue(tx, cc.people.a1, ci, cp.expected, crypto.randomUUID(), delegation);
      }),
  );
  assertRace(correctingCertificate, "CONFLICT");
  cp = await cc.as("hrAll", (tx) => certs.preview(tx, cc.people.a1, ci));
  const changingIssuer = await blockedRace(
    (ready, gate) =>
      cc.as("hrAll", async (tx) => {
        await certs.configure(tx, 1, { ...issuer, representative: "변경 합성 대표" });
        ready();
        await gate;
      }),
    (mark) =>
      cc.as("hrSales", async (tx) => {
        await mark(tx);
        return certs.issue(tx, cc.people.a1, ci, cp.expected, crypto.randomUUID(), delegation);
      }),
  );
  assertRace(changingIssuer, "CONFLICT");
  const revokeDownload = await blockedRace(
    (ready, gate) =>
      cc.as("hrAll", async (tx) => {
        await certs.revoke(tx, certId, "합성 취소");
        ready();
        await gate;
      }),
    (mark) =>
      cc.as("a1", async (tx) => {
        await mark(tx);
        return certs.download(tx, certId);
      }),
  );
  assertRace(revokeDownload, "REVOKED");
  cp = await cc.as("hrSales", (tx) => certs.preview(tx, cc.people.a1, ci));
  const scopeCertificate = await blockedRace(
    (ready, gate) =>
      cc.as("hrAll", async (tx) => {
        const id = await createChange(tx, { kind: "personnel", effectiveDate: "2026-10-15" });
        await addPersonnelAction(tx, id, cc.people.a1, { orgId: cc.orgs.marketing });
        await confirmChange(tx, id);
        ready();
        await gate;
      }),
    (mark) =>
      cc.as("hrSales", async (tx) => {
        await mark(tx);
        return certs.issue(tx, cc.people.a1, ci, cp.expected, crypto.randomUUID(), delegation);
      }),
  );
  assertRace(scopeCertificate, "NOT_FOUND");
  const hash = await cc.run((tx) =>
    tx.execute(sql`select verification_hash from hr_certificates where id=${certId}`),
  );
  // 횟수는 시계의 분마다 새로 센다. 여섯 번이 두 분에 걸치지 않게 분이 끝나 가면 다음 분까지 기다린다.
  await db.execute(
    sql`select pg_sleep(case when s > 50 then 60.5 - s else 0 end) from (select extract(second from clock_timestamp())::float8 as s) t`,
  );
  const limitResults = await Promise.all(
    Array.from({ length: 6 }, () =>
      db.execute(
        sql`select app_verify_certificate(${String(hash.rows[0].verification_hash)},${certificateHash("합성 경쟁IP")},null) as result`,
      ),
    ),
  );
  assert.equal(
    limitResults.filter((r) => (r.rows[0].result as { limited?: boolean })?.limited).length,
    1,
  );
  assert.equal(
    limitResults.filter((r) => (r.rows[0].result as { status?: string })?.status === "revoked")
      .length,
    5,
  );
  cp = await cc.as("hrAll", (tx) => certs.preview(tx, cc.people.a1, ci));
  const protectedId = await cc.as("hrAll", (tx) =>
    certs.issue(tx, cc.people.a1, ci, cp.expected, crypto.randomUUID(), delegation),
  );
  const revokeRoleDownload = await blockedRace(
    (ready, gate) =>
      cc.as("admin", async (tx) => {
        await removeRole(tx, cc.users.hrAll, "hr");
        ready();
        await gate;
      }),
    (mark) =>
      cc.as("hrAll", async (tx) => {
        await mark(tx);
        return certs.download(tx, protectedId);
      }),
  );
  assertRace(revokeRoleDownload, "NOT_FOUND");
  await cc.run((tx) => assignRole(tx, cc.users.hrAll, { role: "hr", scope: "all" }));
  const disableDownload = await blockedRace(
    (ready, gate) =>
      cc.as("admin", async (tx) => {
        await disableUser(tx, cc.users.a1);
        ready();
        await gate;
      }),
    (mark) =>
      cc.as("a1", async (tx) => {
        await mark(tx);
        return certs.download(tx, protectedId);
      }),
  );
  assertRace(disableDownload, "NOT_FOUND");
  await cc.as("hrAll", async (tx) => {
    const movedRetirement = await createChange(tx, {
      kind: "personnel",
      effectiveDate: "2026-10-01",
    });
    await addPersonnelAction(tx, movedRetirement, cc.people.b1, {
      status: "terminated",
      orgId: cc.orgs.marketing,
    });
    await confirmChange(tx, movedRetirement);
  });
  const retiredTarget = await cc.as("hrSales", (tx) => certs.targets(tx, "라영업"));
  assert.ok(retiredTarget.rows.some((p) => p.id === cc.people.b1));
  const [certificatePeriod] = await cc.run((tx) => listPeriods(tx));
  const expiryDownload = await blockedRace(
    (ready, gate) =>
      withContext(
        db,
        cc.tenantId,
        { kind: "system" },
        async (tx) => {
          await changeEndDate(tx, {
            subscriptionId: certificatePeriod.id,
            endDate: TODAY,
            reason: "증명서 구독 종료 경쟁",
          });
          ready();
          await gate;
        },
        { today: TODAY },
      ),
    (mark) =>
      cc.as(
        "hrAll",
        async (tx) => {
          await mark(tx);
          return certs.download(tx, protectedId);
        },
        { today: "2026-10-31" },
      ),
  );
  assert.equal(expiryDownload[0].status, "fulfilled");
  assert.equal(expiryDownload[1].status, "rejected");
  if (expiryDownload[1].status === "rejected")
    assert.match(String(expiryDownload[1].reason), /구독/);
  console.log(
    "실제 PostgreSQL 격리·동시성25종 통과(기반11+카드5+증명서9, 퇴사/소속변경 경계 조회 및 구독종료 경쟁 추가 확인)",
  );
  await c.run(async (tx) => {
    await approved(
      tx,
      TODAY,
      (changeId) =>
        addPersonnelAction(tx, changeId, c.people.a1, {
          status: "leave",
          leaveEndDate: "2027-01-31",
        }),
      "personnel",
    );
    await approved(
      tx,
      TODAY,
      (changeId) => addPersonnelAction(tx, changeId, c.people.a2, { status: "terminated" }),
      "personnel",
    );
  });
  await operatorPostgresCases(db, blockedRace, c.tenantId);
  await operatorAnnouncementPostgresCases(db, blockedRace);
  await operatorSubscriptionBoundaryPostgresCases(db, blockedRace);
  await operatorFirstAdminRacePostgresCases(db, blockedRace);
  await operatorArchiveSubscriptionRacePostgresCases(db, blockedRace);
  await operatorArchiveLoginRacePostgresCases(db, blockedRace);
  await operatorArchiveRenameRacePostgresCases(db, blockedRace);
  await supportAnnouncementPostgresCases(db);
  const preflightDb = await checkProdDb({
    kind: "postgres",
    db,
    pool,
    close: async () => {},
  } satisfies AppDbHandle);
  assert.ok(
    preflightDb.every((item) => item.ok),
    `checkProdDb 실패: ${JSON.stringify(preflightDb.filter((i) => !i.ok))}`,
  );
  console.log(
    `운영 사전 점검 checkProdDb 실제 PostgreSQL 18 검증 통과 (${preflightDb.length}항목)`,
  );
} finally {
  await pool.end();
}
