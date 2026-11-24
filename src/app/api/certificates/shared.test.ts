import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { certificateVerificationConfig } from "@/config/env";
import { verificationIp } from "@/modules/hris/certificates";
import { boundedBody, certificateJson } from "./shared";

function request(body: string, length = Buffer.byteLength(body)) {
  return new Request("http://localhost/api/certificates/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": String(length) },
    body,
  });
}
describe("증명서 요청 경계", () => {
  it("허용하지 않은 최상위 입력과 본문 크기 위조를 거부한다", async () => {
    await expect(
      certificateJson(request(JSON.stringify({ employee: "시험", admin: true })), ["employee"]),
    ).rejects.toMatchObject({ code: "INPUT" });
    await expect(boundedBody(request("과대한 본문", 1), 20)).rejects.toMatchObject({
      code: "SIZE",
    });
    await expect(boundedBody(request("x", 100000), 20)).rejects.toMatchObject({ code: "SIZE" });
  });
  it("검증 프록시 설정 누락·위조를 거부하고 IP 원문 없이 정규화한다", () => {
    expect(() => certificateVerificationConfig({})).toThrow("CERTIFICATE_VERIFY_PROXY_TOKEN");
    const config = { proxyToken: randomBytes(32).toString("base64"), rateKey: randomBytes(32) };
    expect(() => verificationIp(new Headers({ "x-forwarded-for": "127.0.0.1" }), config)).toThrow(
      "진위 확인",
    );
    const header = (ip: string) =>
      new Headers({ "x-hr-verify-proxy": config.proxyToken, "x-hr-client-ip": ip });
    const first = verificationIp(header("2001:db8::1"), config);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toContain("2001:");
    expect(verificationIp(header("2001:0db8:0:0:0:0:0:1"), config)).toBe(first);
    expect(() => verificationIp(header("127.0.0.1, 8.8.8.8"), config)).toThrow("진위 확인");
  });
});
