import { Secret, TOTP } from "otpauth";

// 인증 앱 번호(TOTP, 6자리·30초·앞뒤 1구간). 운영사와 고객사 계정이 같은 판정을 쓴다.
export const newTotpSecret = () => new Secret({ size: 20 }).base32;

// 맞으면 그 번호의 시간 구간을 돌려준다. 이미 쓴 구간의 번호는 거부한다.
export function acceptedCounter(
  secret: string,
  token: string,
  now: Date,
  lastCounter: number | null,
) {
  if (!/^[0-9]{6}$/.test(token) || !Number.isFinite(now.getTime())) return null;
  const totp = new TOTP({ secret, algorithm: "SHA1", digits: 6, period: 30 });
  const counter = totp.counter({ timestamp: now.getTime() });
  const delta = totp.validate({
    token,
    timestamp: now.getTime(),
    window: 1,
    afterCounter: lastCounter,
  });
  return delta === null ? null : counter + delta;
}
