import { describe, expect, it } from "vitest";
import { emailDeliveryConfig } from "@/config/env";
import { sendEmail } from "./sender";
import { accountLinkEmail } from "./templates";

describe("1-6 메일 공급자 경계", () => {
  it("개발/시험 기본값은 외부 발송 없는 mock이고 운영 기본값은 차단", async () => {
    expect(emailDeliveryConfig({ NODE_ENV: "test" }).mode).toBe("mock");
    expect(emailDeliveryConfig({ NODE_ENV: "test", EMAIL_DELIVERY_MODE: "" }).mode).toBe("mock");
    expect(emailDeliveryConfig({ NODE_ENV: "production" }).mode).toBe("disabled");
    expect(emailDeliveryConfig({ NODE_ENV: "production", EMAIL_DELIVERY_MODE: "" }).mode).toBe(
      "disabled",
    );
    await expect(
      sendEmail({ to: "recipient@example.test", subject: "test", text: "secret", html: "secret" }),
    ).resolves.toBe("mocked");
  });

  it("SES 발송은 명시적 모드·발신자·HTTPS 앱 주소 없이는 설정되지 않는다", () => {
    expect(() =>
      emailDeliveryConfig({
        NODE_ENV: "test",
        EMAIL_DELIVERY_MODE: "ses",
        EMAIL_FROM: "noreply@example.test",
      }),
    ).toThrow(/운영 환경 전용/);
    expect(() =>
      emailDeliveryConfig({
        NODE_ENV: "development",
        EMAIL_DELIVERY_MODE: "ses",
        EMAIL_FROM: "noreply@example.test",
      }),
    ).toThrow(/운영 환경 전용/);
    expect(() =>
      emailDeliveryConfig({ NODE_ENV: "production", EMAIL_DELIVERY_MODE: "ses" }),
    ).toThrow(/EMAIL_FROM/);
    expect(() =>
      emailDeliveryConfig({
        NODE_ENV: "production",
        EMAIL_DELIVERY_MODE: "ses",
        EMAIL_FROM: "noreply@example.test",
        APP_ORIGIN: "http://example.test",
      }),
    ).toThrow(/APP_ORIGIN/);
    expect(
      emailDeliveryConfig({
        NODE_ENV: "production",
        EMAIL_DELIVERY_MODE: "ses",
        EMAIL_FROM: "noreply@example.test",
        APP_ORIGIN: "https://hr.example.test",
      }).region,
    ).toBe("ap-northeast-2");
  });

  it("인증 토큰을 URL fragment에 넣어 HTTP 경로·쿼리에서 제외한다", () => {
    const message = accountLinkEmail("recipient@example.test", "a".repeat(43), "reset");
    const link = message.text.split("\n").find((line) => line.startsWith("http"));
    expect(link).toBeDefined();
    const url = new URL(link as string);
    expect(url.pathname).toBe("/password-reset");
    expect(url.search).toBe("");
    expect(url.hash).toContain("a".repeat(43));
  });
});
