import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import type { Db } from "@/db/client";
import { disableUser, withContext } from "@/modules/auth";
import { users } from "@/modules/auth/schema";
import { addPersonnelAction } from "@/modules/core-hr";
import { tenants } from "@/modules/core-hr/schema";
import { OperatorAuthentication } from "@/modules/operator";
import { provisionOperator } from "@/modules/operator/commands";
import { listPublishedAnnouncements } from "@/modules/support";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";

// 1-9 고객센터 연결(0055): 실제 PostgreSQL에서 app_user 직접 조회 차단 유지,
// 전용 함수의 published 공지 최소 반환·장애 우선 정렬·철회 즉시 반영·비활성/미인증 차단을 검증한다.
export async function supportAnnouncementPostgresCases(db: Db) {
  const company = await setupAuthCompany(db);
  const keys = operatorKeys({
    OPERATOR_ACTIVE_KEY_VERSION: "sup-pg",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({
      sup_pg: randomBytes(32).toString("base64"),
    }).replace("sup_pg", "sup-pg"),
  });
  const network = operatorNetworkConfig({
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  });
  let now = new Date("2026-12-28T09:00:00Z");
  const auth = new OperatorAuthentication(db, { keys: () => keys, network, now: () => now });
  const email = `support-pg-${randomUUID()}@operator-pg.test`;
  const created = await provisionOperator(db, email, now);
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": "2001:db8::109",
  });
  const password = "support-pg-operator-1234";
  const first = await auth.login({ email, password: created.temporaryPassword }, headers);
  const setup = await auth.beginEnrollment(first.token, password, headers);
  const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
  const enrolled = await auth.finishEnrollment(setup.token, code(), headers);
  now = new Date(now.getTime() + 30_000);
  const reauth = await auth.reauthenticate(enrolled.token, password, code(), headers);

  // 1) app_user의 operator_announcements·operator_announcement_requests 직접 조회 차단 유지(42501)
  for (const query of [
    sql`select * from operator_announcements`,
    sql`select * from operator_announcement_requests`,
  ]) {
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.execute(sql`set local role app_user`);
        await tx.execute(query);
      }),
      (err: { cause?: { code?: string }; code?: string }) =>
        err?.cause?.code === "42501" || err?.code === "42501",
    );
  }

  // 2) 미인증 문맥에서 전용 함수 호출 차단
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_user`);
      await tx.execute(sql`select * from app_published_announcements(10)`);
    }),
  );

  // 3) 초안·게시(점검/장애) 생성 → published만 반환·운영사 ID 비노출·장애 우선
  const draftOnly = await auth.createAnnouncementDraft(reauth.token, randomUUID(), {
    kind: "maintenance",
    title: "PG 초안 비노출 공지",
    body: "초안은 고객사에 노출되면 안 됩니다.",
    maintenanceStart: "2026-12-29T01:00:00+09:00",
    maintenanceEnd: "2026-12-29T02:00:00+09:00",
  });
  const maintDraft = await auth.createAnnouncementDraft(reauth.token, randomUUID(), {
    kind: "maintenance",
    title: "PG 점검 게시 공지",
    body: "점검 공지 본문",
    maintenanceStart: "2026-12-30T01:00:00+09:00",
    maintenanceEnd: "2026-12-30T02:00:00+09:00",
  });
  const maintPub = await auth.publishAnnouncement(reauth.token, randomUUID(), {
    announcementId: maintDraft.id,
    expectedVersion: 1,
  });
  const incDraft = await auth.createAnnouncementDraft(reauth.token, randomUUID(), {
    kind: "incident",
    title: "PG 장애 게시 공지",
    body: "장애 공지 본문",
  });
  const incPub = await auth.publishAnnouncement(reauth.token, randomUUID(), {
    announcementId: incDraft.id,
    expectedVersion: 1,
  });

  const rows = await withContext(
    db,
    company.tenantId,
    { kind: "user", userId: company.users.a1 },
    (tx) => listPublishedAnnouncements(tx),
    { today: TODAY },
  );
  const relevant = rows.filter(
    (r) => r.id === draftOnly.id || r.id === maintPub.id || r.id === incPub.id,
  );
  assert.deepEqual(
    relevant.map((r) => r.id),
    [incPub.id, maintPub.id],
  );
  assert.ok(!JSON.stringify(relevant).includes(created.userId));

  // 4) 철회 시 즉시 제외
  await auth.withdrawAnnouncement(reauth.token, randomUUID(), {
    announcementId: incPub.id,
    expectedVersion: 2,
  });
  const afterWithdraw = await withContext(
    db,
    company.tenantId,
    { kind: "user", userId: company.users.a1 },
    (tx) => listPublishedAnnouncements(tx),
    { today: TODAY },
  );
  assert.ok(!afterWithdraw.some((r) => r.id === incPub.id));
  assert.ok(afterWithdraw.some((r) => r.id === maintPub.id));

  // 정리: 테스트에서 만든 점검 공지도 철회해 후속 시험에 잔여 공지를 남기지 않음
  await auth.withdrawAnnouncement(reauth.token, randomUUID(), {
    announcementId: maintPub.id,
    expectedVersion: 2,
  });

  // 5) 비활성 계정·임시 비밀번호 계정·퇴사자·보관 고객사는 전용 함수 호출 차단
  await withContext(
    db,
    company.tenantId,
    { kind: "system" },
    (tx) => disableUser(tx, company.users.m2),
    { today: TODAY },
  );
  await assert.rejects(
    withContext(
      db,
      company.tenantId,
      { kind: "user", userId: company.users.m2 },
      (tx) => listPublishedAnnouncements(tx),
      { today: TODAY },
    ),
  );

  await db.update(users).set({ mustChangePassword: true }).where(eq(users.id, company.users.a1));
  try {
    await assert.rejects(
      withContext(
        db,
        company.tenantId,
        { kind: "user", userId: company.users.a1 },
        (tx) => listPublishedAnnouncements(tx),
        { today: TODAY },
      ),
    );
  } finally {
    await db.update(users).set({ mustChangePassword: false }).where(eq(users.id, company.users.a1));
  }

  await withContext(
    db,
    company.tenantId,
    { kind: "system" },
    (tx) =>
      approved(
        tx,
        TODAY,
        (changeId) =>
          addPersonnelAction(tx, changeId, company.people.lead2, { status: "terminated" }),
        "personnel",
      ),
    { today: TODAY },
  );
  await assert.rejects(
    withContext(
      db,
      company.tenantId,
      { kind: "user", userId: company.users.lead2 },
      (tx) => listPublishedAnnouncements(tx),
      { today: TODAY },
    ),
  );

  await db
    .update(tenants)
    .set({ archivedAt: new Date("2026-12-28T10:00:00Z") })
    .where(eq(tenants.id, company.tenantId));
  try {
    await assert.rejects(
      withContext(
        db,
        company.tenantId,
        { kind: "user", userId: company.users.a1 },
        (tx) => listPublishedAnnouncements(tx),
        { today: TODAY },
      ),
    );
  } finally {
    await db.update(tenants).set({ archivedAt: null }).where(eq(tenants.id, company.tenantId));
  }

  console.log("고객센터 1-9(0055) 운영사 공지 격리·전용함수 실제 PostgreSQL 검증 통과");
}
