import { TOTP, URI } from "otpauth";
import { expect, it } from "vitest";
import { acceptedCounter, newTotpSecret } from "./totp";
import { totpUri } from "./totp-uri";

it("인증 앱이 등록 주소를 읽으면 서버가 받아들이는 번호가 나온다", () => {
  const secret = newTotpSecret();
  const parsed = URI.parse(totpUri(secret, "hr+a&b@회사.test"));
  if (!(parsed instanceof TOTP)) throw new Error("시간 기준이 아님");
  expect([parsed.issuer, parsed.label, parsed.digits, parsed.period, parsed.algorithm]).toEqual([
    "HR PLEXUS",
    "hr+a&b@회사.test",
    6,
    30,
    "SHA1",
  ]);
  const now = new Date("2026-12-26T00:00:00Z");
  const code = parsed.generate({ timestamp: now.getTime() });
  expect(acceptedCounter(secret, code, now, null)).not.toBeNull();
});
