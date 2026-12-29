// 지원서·첨부 암호화(PRD 5.2 R14). 채용 전용 키의 AES-256-GCM이며, 저장 위치를 함께 묶어 옮겨 붙이지 못하게 한다.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { RecordKeys } from "@/config/env";

export type Envelope = { keyVersion: string; nonce: string; tag: string; ciphertext: string };
// 예: ["지원서 id", "file", 1, 3]
export type Place = readonly (string | number)[];

const aad = (tenant: string, place: Place) =>
  Buffer.from(JSON.stringify(["ats", tenant.toLowerCase(), ...place]));

export function seal(
  plain: Uint8Array,
  tenant: string,
  place: Place,
  { active, keys }: RecordKeys,
): Envelope {
  const key = keys.get(active);
  if (!key) throw new Error("ATS_KEY");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad(tenant, place));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    keyVersion: active,
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function unseal(value: Envelope, tenant: string, place: Place, { keys }: RecordKeys) {
  const key = keys.get(value.keyVersion);
  const nonce = Buffer.from(value.nonce, "base64");
  const tag = Buffer.from(value.tag, "base64");
  if (!key || nonce.length !== 12 || tag.length !== 16) throw new Error("ATS_KEY");
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(aad(tenant, place));
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(Buffer.from(value.ciphertext, "base64")),
    decipher.final(),
  ]);
}

export const sealJson = (value: unknown, tenant: string, place: Place, keys: RecordKeys) =>
  seal(Buffer.from(JSON.stringify(value)), tenant, place, keys);

// 원문 대신 견주는 값. 쓰임이 다르면 값도 다르다.
export const lookupKey = (key: Buffer, purpose: string, value: string) =>
  createHmac("sha256", key)
    .update(JSON.stringify([purpose, value]))
    .digest("hex");
