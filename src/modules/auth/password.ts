import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import { loadEnv } from "@/config/env";
import { LIMITS } from "@/lib/input";

// 비밀번호와 세션 토큰(PRD 14.4-10, 14.4-13). 원문은 저장하지 않는다.
// 비밀번호는 bcrypt(비용 12, 사람마다 다른 솔트가 해시 안에 들어감). bcrypt는 앞 72바이트만 쓰므로
// 72바이트를 넘는 비밀번호는 받지 않는다.

export async function hashPassword(password: string) {
  return bcrypt.hash(password, loadEnv().bcryptCost);
}

export async function verifyPassword(password: string, stored: string) {
  if (stored.startsWith("scrypt$")) return verifyScrypt(password, stored);
  if (passwordBytes(password) > LIMITS.passwordBytes) return false;
  return bcrypt.compare(password, stored);
}

// 이전 방식(scrypt)이거나 비용이 지금 기준과 다르면 로그인 성공 때 다시 해시해 저장한다
export function needsRehash(stored: string) {
  if (!stored.startsWith("$2")) return true;
  return bcrypt.getRounds(stored) !== loadEnv().bcryptCost;
}

// ---- 이전 방식(scrypt, 0-3~0-S). 확인만 하고 새로 만들지 않는다 ----
const SCRYPT_KEY_LENGTH = 64;

function derive(password: string, salt: Buffer, n: number, r: number, p: number) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, SCRYPT_KEY_LENGTH, { N: n, r, p }, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  );
}

async function verifyScrypt(password: string, stored: string) {
  const [, n, r, p, salt, key] = stored.split("$");
  const expected = Buffer.from(key, "base64");
  const actual = await derive(password, Buffer.from(salt, "base64"), +n, +r, +p);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export const passwordBytes = (password: string) => Buffer.byteLength(password, "utf8");

export const PASSWORD_TOO_LONG = `비밀번호는 ${LIMITS.passwordBytes}바이트(영문·숫자 ${LIMITS.passwordBytes}자, 한글 ${LIMITS.passwordBytes / 3}자)까지 입력할 수 있습니다.`;

// 10자 이상, 72바이트 이하, 영문과 숫자 포함. 맞지 않으면 사유를, 맞으면 null을 돌려준다.
export function passwordProblem(password: string): string | null {
  if (password.length < 10) return "비밀번호는 10자 이상이어야 합니다.";
  if (passwordBytes(password) > LIMITS.passwordBytes) return PASSWORD_TOO_LONG;
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return "비밀번호에는 영문과 숫자가 모두 들어가야 합니다.";
  }
  return null;
}

// 헷갈리는 글자(0, O, 1, l, I)를 뺀 12자 임시 비밀번호
const LETTERS = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGITS = "23456789";

export function generateTemporaryPassword() {
  const all = LETTERS + DIGITS;
  const chars = [LETTERS[randomInt(LETTERS.length)], DIGITS[randomInt(DIGITS.length)]];
  while (chars.length < 12) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

export function newSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
