import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { operatorKeys, operatorNetworkConfig } from "@/config/env";
import { disableUser, withContext } from "@/modules/auth";
import { users } from "@/modules/auth/schema";
import { addPersonnelAction } from "@/modules/core-hr";
import { tenants } from "@/modules/core-hr/schema";
import { OperatorAuthentication } from "@/modules/operator";
import { provisionOperator } from "@/modules/operator/commands";
import { setupAuthCompany, TODAY } from "@/test/auth-fixture";
import { approved } from "@/test/core-hr-fixture";
import { createTestDb } from "@/test/db";
import { listPublishedAnnouncements } from "./announcements";

let t: Awaited<ReturnType<typeof createTestDb>>;
let c: Awaited<ReturnType<typeof setupAuthCompany>>;
let opAuth: OperatorAuthentication;
let opToken: string;
let opUserId: string;

beforeAll(async () => {
  t = await createTestDb();
  c = await setupAuthCompany(t.db);
  const keys = operatorKeys({
    OPERATOR_ACTIVE_KEY_VERSION: "sup",
    OPERATOR_ENCRYPTION_KEYS: JSON.stringify({ sup: randomBytes(32).toString("base64") }),
  });
  const network = operatorNetworkConfig({
    OPERATOR_PROXY_TOKEN: randomBytes(32).toString("base64"),
    OPERATOR_RATE_LIMIT_KEY: randomBytes(32).toString("base64"),
  });
  let now = new Date("2026-12-28T09:00:00Z");
  opAuth = new OperatorAuthentication(t.db, { keys: () => keys, network, now: () => now });
  const email = `support-op-${randomUUID()}@operator.test`;
  const created = await provisionOperator(t.db, email, now);
  opUserId = created.userId;
  const headers = new Headers({
    "x-operator-proxy-token": network.proxyToken,
    "x-operator-client-ip": "2001:db8::99",
  });
  const first = await opAuth.login({ email, password: created.temporaryPassword }, headers);
  const password = "support-operator-password-1234";
  const setup = await opAuth.beginEnrollment(first.token, password, headers);
  const code = () => new TOTP({ secret: setup.secret }).generate({ timestamp: now.getTime() });
  const enrolled = await opAuth.finishEnrollment(setup.token, code(), headers);
  now = new Date(now.getTime() + 30_000);
  const reauth = await opAuth.reauthenticate(enrolled.token, password, code(), headers);
  opToken = reauth.token;
});

afterAll(async () => {
  await t?.client.close();
});

describe("1-9 고객센터 운영사 공지 DB 격리·최소 노출(S1)", () => {
  test("app_user는 operator_announcements와 요청 표를 직접 조회할 수 없다", async () => {
    for (const query of [
      sql`select * from operator_announcements`,
      sql`select * from operator_announcement_requests`,
    ]) {
      await expect(
        t.db.transaction(async (tx) => {
          await tx.execute(sql`set local role app_user`);
          await tx.execute(query);
        }),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    }
  });

  test("전용 함수는 게시(published) 공지만 장애 우선·최소 컬럼으로 반환하고 철회 시 즉시 사라진다", async () => {
    const draftOnly = await opAuth.createAnnouncementDraft(opToken, randomUUID(), {
      kind: "maintenance",
      title: "초안 공지(비노출)",
      body: "고객사에 보이면 안 되는 초안 본문",
      maintenanceStart: "2026-12-29T01:00:00+09:00",
      maintenanceEnd: "2026-12-29T02:00:00+09:00",
    });

    const maintenanceDraft = await opAuth.createAnnouncementDraft(opToken, randomUUID(), {
      kind: "maintenance",
      title: "정기 DB 점검 안내",
      body: "점검 시간 동안 접속이 일시 중단됩니다.\n작업 완료 후 정상화됩니다.",
      maintenanceStart: "2026-12-30T02:00:00+09:00",
      maintenanceEnd: "2026-12-30T03:00:00+09:00",
    });
    const maintenancePub = await opAuth.publishAnnouncement(opToken, randomUUID(), {
      announcementId: maintenanceDraft.id,
      expectedVersion: 1,
    });

    const incidentDraft = await opAuth.createAnnouncementDraft(opToken, randomUUID(), {
      kind: "incident",
      title: "일부 증명서 PDF 지연 안내",
      body: "원인을 확인해 복구 중입니다.",
    });
    const incidentPub = await opAuth.publishAnnouncement(opToken, randomUUID(), {
      announcementId: incidentDraft.id,
      expectedVersion: 1,
    });

    // 일반 구성원(최소 권한) 문맥에서 조회: 게시 2건만 노출, 장애가 점검보다 먼저 정렬
    const visible = await withContext(
      t.db,
      c.tenantId,
      { kind: "user", userId: c.users.a1 },
      (tx) => listPublishedAnnouncements(tx),
      { today: TODAY },
    );
    expect(visible.map((item) => item.id)).toEqual([incidentPub.id, maintenancePub.id]);
    expect(visible.some((item) => item.id === draftOnly.id)).toBe(false);
    // 운영사 계정 ID나 내부 컬럼이 응답에 포함되지 않는다
    const serialized = JSON.stringify(visible);
    expect(serialized).not.toContain(opUserId);
    expect(serialized).not.toContain("createdBy");
    expect(serialized).not.toContain("created_by");
    expect(serialized).not.toContain("withdrawnAt");
    expect(Object.keys(visible[0]).sort()).toEqual([
      "body",
      "id",
      "kind",
      "maintenanceEnd",
      "maintenanceStart",
      "publishedAt",
      "title",
    ]);

    // 장애 공지 철회 → 즉시 고객사 조회에서 사라짐
    await opAuth.withdrawAnnouncement(opToken, randomUUID(), {
      announcementId: incidentPub.id,
      expectedVersion: 2,
    });
    const afterWithdraw = await withContext(
      t.db,
      c.tenantId,
      { kind: "user", userId: c.users.a1 },
      (tx) => listPublishedAnnouncements(tx),
      { today: TODAY },
    );
    expect(afterWithdraw.map((item) => item.id)).toEqual([maintenancePub.id]);

    // p_limit=1 상한 적용 확인
    const limited = await withContext(
      t.db,
      c.tenantId,
      { kind: "user", userId: c.users.a1 },
      (tx) => listPublishedAnnouncements(tx, 1),
      { today: TODAY },
    );
    expect(limited).toHaveLength(1);
  });

  test("미인증 문맥·비활성 계정·퇴사자·보관된 고객사는 전용 함수 호출이 DB에서 차단된다", async () => {
    // 1) 고객사 문맥 없음
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(sql`set local role app_user`);
        await tx.execute(sql`select * from app_published_announcements(10)`);
      }),
    ).rejects.toThrow();

    // 2) 사용자 문맥 없음(actor=null)
    await expect(
      withContext(t.db, c.tenantId, null, (tx) => listPublishedAnnouncements(tx), { today: TODAY }),
    ).rejects.toThrow();

    // 3) 비활성화된 계정(disabled_at IS NOT NULL)
    await withContext(t.db, c.tenantId, { kind: "system" }, (tx) => disableUser(tx, c.users.m2), {
      today: TODAY,
    });
    await expect(
      withContext(
        t.db,
        c.tenantId,
        { kind: "user", userId: c.users.m2 },
        (tx) => listPublishedAnnouncements(tx),
        { today: TODAY },
      ),
    ).rejects.toThrow();

    // 4) 퇴사 처리된 사원 계정
    await withContext(
      t.db,
      c.tenantId,
      { kind: "system" },
      (tx) =>
        approved(
          tx,
          TODAY,
          (changeId) => addPersonnelAction(tx, changeId, c.people.lead2, { status: "terminated" }),
          "personnel",
        ),
      { today: TODAY },
    );
    await expect(
      withContext(
        t.db,
        c.tenantId,
        { kind: "user", userId: c.users.lead2 },
        (tx) => listPublishedAnnouncements(tx),
        { today: TODAY },
      ),
    ).rejects.toThrow();

    // 5) 임시 비밀번호 미변경 계정(must_change_password = true)
    await t.db.update(users).set({ mustChangePassword: true }).where(eq(users.id, c.users.a1));
    try {
      await expect(
        withContext(
          t.db,
          c.tenantId,
          { kind: "user", userId: c.users.a1 },
          (tx) => listPublishedAnnouncements(tx),
          { today: TODAY },
        ),
      ).rejects.toThrow();
    } finally {
      await t.db.update(users).set({ mustChangePassword: false }).where(eq(users.id, c.users.a1));
    }

    // 6) 보관 처리된 고객사(archived_at IS NOT NULL)
    await t.db
      .update(tenants)
      .set({ archivedAt: new Date("2026-12-28T10:00:00Z") })
      .where(eq(tenants.id, c.tenantId));
    try {
      await expect(
        withContext(
          t.db,
          c.tenantId,
          { kind: "user", userId: c.users.a1 },
          (tx) => listPublishedAnnouncements(tx),
          { today: TODAY },
        ),
      ).rejects.toThrow();
    } finally {
      await t.db.update(tenants).set({ archivedAt: null }).where(eq(tenants.id, c.tenantId));
    }
  });
});
