import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { operatorMutationBody } from "../mutation-body";
import { POST as announcement } from "./announcements/route";
import { POST as archive } from "./tenants/[tenantId]/archive/route";
import { POST as credits } from "./tenants/[tenantId]/credits/route";
import { POST as firstAdmin } from "./tenants/[tenantId]/first-admin-password-reset/route";
import { POST as rename } from "./tenants/[tenantId]/name/route";
import { POST as subscription } from "./tenants/[tenantId]/subscriptions/route";

const mocks = vi.hoisted(() => ({
  auth: {
    renameTenant: vi.fn(),
    correctTenantCredit: vi.fn(),
    archiveTenant: vi.fn(),
    resetTenantFirstAdminPassword: vi.fn().mockResolvedValue({ status: "already_processed" }),
    startTenantSubscription: vi.fn(),
    createAnnouncementDraft: vi.fn(),
  },
}));
vi.mock("@/app/operator/api/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./shared")>()),
  operatorCookieToken: async () => "synthetic-token",
  operatorApi: async (_request: Request, _write: boolean, fn: (auth: unknown) => unknown) =>
    fn(mocks.auth),
}));

const tenantId = randomUUID();
const params = { params: Promise.resolve({ tenantId }) };
function request(body: Record<string, string | number | boolean | null>) {
  const text = JSON.stringify(operatorMutationBody(body));
  return new Request("http://localhost:3100/operator/api/tenants", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(text)),
      "idempotency-key": randomUUID(),
    },
    body: text,
  });
}
beforeEach(() => vi.clearAllMocks());
describe("운영사 화면 DTO와 HTTP 경로 연결", () => {
  test("공지 HTTP 경로는 한글 본문5000자를 서비스까지 전달한다", async () => {
    await announcement(request({ kind: "incident", title: "합성 공지", body: "가".repeat(5000) }));
    expect(mocks.auth.createAnnouncementDraft).toHaveBeenCalledWith(
      "synthetic-token",
      expect.any(String),
      expect.objectContaining({ body: "가".repeat(5000) }),
    );
  });
  test("신규 구독의 expectedVersion0을 서비스까지 전달한다", async () => {
    await subscription(
      request({
        action: "start",
        module: "hris",
        startDate: "2026-12-09",
        basis: "합성 근거",
        expectedVersion: 0,
      }),
      params,
    );
    expect(mocks.auth.startTenantSubscription).toHaveBeenCalledWith(
      "synthetic-token",
      tenantId,
      expect.any(String),
      expect.objectContaining({ expectedVersion: 0 }),
    );
  });
  test("이름 변경은 화면 분기 action 없이 업무 DTO를 전달한다", async () => {
    await rename(
      request({
        action: "tenant_name_change",
        name: "합성회사",
        reason: "합성 사유",
        expectedVersion: 1,
        confirmDuplicateName: false,
      }),
      params,
    );
    expect(mocks.auth.renameTenant).toHaveBeenCalledOnce();
  });
  test("크레딧 정정은 action 없이 업무 DTO를 전달한다", async () => {
    await credits(
      request({
        action: "credit_correct",
        usageId: randomUUID(),
        credits: 1,
        expectedRemaining: 1,
        reason: "합성 사유",
      }),
      params,
    );
    expect(mocks.auth.correctTenantCredit).toHaveBeenCalledOnce();
  });
  test("정리 보관은 action 없이 한글2000자 사유를 전달한다", async () => {
    await archive(
      request({ action: "tenant_archive", confirmTenantId: tenantId, reason: "가".repeat(2000) }),
      params,
    );
    expect(mocks.auth.archiveTenant).toHaveBeenCalledOnce();
  });
  test("첫 관리자 메일은 action 없이 사유만 전달한다", async () => {
    await firstAdmin(
      request({ action: "first_admin_password_reset", reason: "합성 사유" }),
      params,
    );
    expect(mocks.auth.resetTenantFirstAdminPassword).toHaveBeenCalledOnce();
  });
});
