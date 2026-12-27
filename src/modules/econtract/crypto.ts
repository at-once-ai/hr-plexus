import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { RecordKeys } from "@/config/env";
import { ContractError } from "./terms";

export type Envelope = { keyVersion: string; nonce: string; tag: string; ciphertext: string };
export type Address = { tenant: string; document: string; revision: number };
const aad = (a: Address) =>
  Buffer.from(
    JSON.stringify(["econtract", a.tenant.toLowerCase(), a.document.toLowerCase(), a.revision]),
  );
const unavailable = () =>
  new ContractError(
    "CRYPTO",
    "계약 보호 정보를 처리할 수 없습니다. 담당자에게 설정 확인을 요청하세요.",
  );
// Node의 표준 AES-GCM을 사용한다. 서명/인증서/공인 시각 증명 기능이 아니다.
export const seal = (value: unknown, address: Address, keys: RecordKeys) =>
  encrypt(() => Buffer.from(JSON.stringify(value)), 64000, address, keys);
// 그림으로 된 올린 계약의 완료 문서까지 담는다(0049의 한도와 맞춘다).
const FILE_MAX = 16 * 1024 * 1024;
export const sealBytes = (value: Uint8Array, address: Address, keys: RecordKeys) =>
  encrypt(() => Buffer.from(value), FILE_MAX, address, keys);
function encrypt(read: () => Buffer, max: number, address: Address, keys: RecordKeys): Envelope {
  try {
    const key = keys.keys.get(keys.active);
    const plain = read();
    if (key?.length !== 32 || plain.length > max) throw new Error();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(address));
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    return {
      keyVersion: keys.active,
      nonce: nonce.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    };
  } catch {
    throw unavailable();
  }
}
export function unseal<T>(value: Envelope, address: Address, keys: RecordKeys): T {
  const plain = decrypt(value, 90000, address, keys);
  try {
    return JSON.parse(plain.toString("utf8")) as T;
  } catch {
    throw unavailable();
  }
}
export const unsealBytes = (value: Envelope, address: Address, keys: RecordKeys) =>
  decrypt(value, Math.ceil(FILE_MAX / 3) * 4, address, keys);
function decrypt(value: Envelope, max: number, address: Address, keys: RecordKeys): Buffer {
  try {
    const key = keys.keys.get(value.keyVersion);
    if (key?.length !== 32 || typeof value.ciphertext !== "string" || value.ciphertext.length > max)
      throw new Error();
    const nonce = Buffer.from(value.nonce, "base64"),
      tag = Buffer.from(value.tag, "base64");
    if (nonce.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(aad(address));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(Buffer.from(value.ciphertext, "base64")),
      decipher.final(),
    ]);
  } catch {
    throw unavailable();
  }
}
