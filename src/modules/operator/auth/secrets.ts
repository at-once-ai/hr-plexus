import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import { operatorKeys, type RecordKeys } from "@/config/env";

export class OperatorAuthError extends Error {
  constructor() {
    super("운영사 인증을 완료할 수 없습니다. 다시 확인하세요.");
    this.name = "OperatorAuthError";
  }
}

export type ProtectedSecret = {
  keyVersion: string;
  nonce: string;
  tag: string;
  ciphertext: string;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function aad(userId: string, purpose: "pending" | "totp", binding: string) {
  if (!uuid.test(userId) || !uuid.test(binding)) throw new OperatorAuthError();
  return Buffer.from(
    JSON.stringify(["operator-auth-v1", userId.toLowerCase(), purpose, binding.toLowerCase()]),
  );
}

export function protectSecret(
  secret: string,
  userId: string,
  purpose: "pending" | "totp",
  binding: string,
  keys: RecordKeys = operatorKeys(),
): ProtectedSecret {
  try {
    if (!/^[A-Z2-7]{32}$/.test(secret)) throw new Error();
    const key = keys.keys.get(keys.active);
    if (key?.length !== 32) throw new Error();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(userId, purpose, binding));
    const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return {
      keyVersion: keys.active,
      nonce: nonce.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    };
  } catch {
    throw new OperatorAuthError();
  }
}

function decode(value: string, bytes: number) {
  if (typeof value !== "string" || value.length > 100) throw new Error();
  const result = Buffer.from(value, "base64");
  if (result.length !== bytes || result.toString("base64") !== value) throw new Error();
  return result;
}

export function revealSecret(
  sealed: ProtectedSecret,
  userId: string,
  purpose: "pending" | "totp",
  binding: string,
  keys: RecordKeys = operatorKeys(),
) {
  try {
    const key = keys.keys.get(sealed.keyVersion);
    if (key?.length !== 32) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key, decode(sealed.nonce, 12));
    decipher.setAAD(aad(userId, purpose, binding));
    decipher.setAuthTag(decode(sealed.tag, 16));
    const plaintext = Buffer.concat([
      decipher.update(decode(sealed.ciphertext, 32)),
      decipher.final(),
    ]).toString("utf8");
    if (!/^[A-Z2-7]{32}$/.test(plaintext)) throw new Error();
    return plaintext;
  } catch {
    throw new OperatorAuthError();
  }
}

export const newTotpSecret = () => new Secret({ size: 20 }).base32;
export const opaqueToken = () => randomBytes(32).toString("base64url");
export const tokenHash = (value: string) => createHash("sha256").update(value).digest("hex");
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
