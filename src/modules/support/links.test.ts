import { describe, expect, test } from "vitest";
import { EnvError, supportConfig } from "@/config/env";
import { parseSafeSupportEmail, parseSafeSupportUrl, readSupportChannel } from "./links";

describe("1-9 고객센터 외부 링크·이메일 안전 검증(S2)", () => {
  test("외부 고객센터 URL은 https:// 스킴만 허용한다", () => {
    expect(parseSafeSupportUrl("https://support.example.com/hc/ko")).toBe(
      "https://support.example.com/hc/ko",
    );
    expect(parseSafeSupportUrl("  https://help.example.com/tickets?lang=ko#new  ")).toBe(
      "https://help.example.com/tickets?lang=ko#new",
    );
  });

  test("http·javascript·data·자격정보·제어문자·공백·길이초과 URL을 모두 차단한다", () => {
    const blocked = [
      "",
      "   ",
      "http://support.example.com",
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "mailto:support@example.com",
      "//support.example.com/hc",
      "/support",
      "https://user:pass@support.example.com/hc",
      "https://user@support.example.com/hc",
      "https://support.example.com/hc\nX-Injected: 1",
      "\nhttps://support.example.com/hc",
      "https://support.example.com/hc\r\n",
      "https:support.example.com/hc",
      "https://support.example.com/hc with space",
      `https://support.example.com/${"a".repeat(2040)}`,
      `https://support.example.com/${"가".repeat(300)}`,
      "not a url",
    ];
    for (const candidate of blocked) {
      expect(parseSafeSupportUrl(candidate), candidate).toBeNull();
    }
  });

  test("지원 이메일 형식을 엄격히 검증한다", () => {
    expect(parseSafeSupportEmail("support@example.com")).toBe("support@example.com");
    expect(parseSafeSupportEmail("  help.desk+hr@company.co.kr  ")).toBe(
      "help.desk+hr@company.co.kr",
    );
    for (const bad of [
      "",
      "plainaddress",
      "a@localhost",
      "a@b.c",
      "bad\nheader@example.com",
      "\r\nsupport@example.com",
      "support@example.com?subject=x&body=https://evil.com",
      "support@example.com%0d%0aSubject:fake.com",
      "support@foo/bar.com",
      "support@example.com#frag",
      "a..b@example.com",
      "support@example..com",
      "space here@example.com",
      `${"a".repeat(250)}@example.com`,
    ]) {
      expect(parseSafeSupportEmail(bad), bad).toBeNull();
    }
  });

  test("supportConfig는 미설정 시 null을 반환하고 잘못된 값은 원문 없이 EnvError를 던진다", () => {
    expect(supportConfig({})).toEqual({ portalUrl: null, email: null });
    expect(
      supportConfig({
        SUPPORT_PORTAL_URL: "https://support.example.com",
        SUPPORT_EMAIL: "support@example.com",
      }),
    ).toEqual({
      portalUrl: "https://support.example.com/",
      email: "support@example.com",
    });

    const badUrl = "javascript:alert('secret-payload')";
    let thrown: unknown;
    try {
      supportConfig({ SUPPORT_PORTAL_URL: badUrl });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(EnvError);
    expect(String(thrown)).toContain("SUPPORT_PORTAL_URL");
    expect(String(thrown)).not.toContain("secret-payload");

    expect(() => supportConfig({ SUPPORT_EMAIL: "not-an-email" })).toThrow(EnvError);
    expect(() =>
      supportConfig({ SUPPORT_PORTAL_URL: "\nhttps://support.example.com/hc\r\n" }),
    ).toThrow(EnvError);
    expect(() => supportConfig({ SUPPORT_EMAIL: "support@example.com\r\n" })).toThrow(EnvError);
  });

  test("readSupportChannel은 잘못된 환경변수가 들어와도 안전하게 차단(null + misconfigured)한다", () => {
    expect(readSupportChannel({})).toEqual({
      portalUrl: null,
      email: null,
      misconfigured: false,
    });
    expect(
      readSupportChannel({
        SUPPORT_PORTAL_URL: "http://insecure.example.com",
      }),
    ).toEqual({
      portalUrl: null,
      email: null,
      misconfigured: true,
    });
    expect(
      readSupportChannel({
        SUPPORT_PORTAL_URL: "https://support.example.com/ko",
        SUPPORT_EMAIL: "help@example.com",
      }),
    ).toEqual({
      portalUrl: "https://support.example.com/ko",
      email: "help@example.com",
      misconfigured: false,
    });
  });
});
