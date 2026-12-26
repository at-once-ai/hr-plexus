// 인증 앱이 읽는 등록 주소. 비밀이 들어 있으므로 링크·로그·서버로 보내지 않고 QR로만 그린다.
const ISSUER = "HR PLEXUS";
export function totpUri(secret: string, account: string) {
  const label = `${encodeURIComponent(ISSUER)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=6&period=30`;
}
