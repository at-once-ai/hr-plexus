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
export function seal(value: unknown, address: Address, keys: RecordKeys): Envelope {
  try {
    const key = keys.keys.get(keys.active);
    const text = JSON.stringify(value);
    if (key?.length !== 32 || Buffer.byteLength(text) > 64000) throw new Error();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(address));
    const ciphertext = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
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
  try {
    const key = keys.keys.get(value.keyVersion);
    if (
      key?.length !== 32 ||
      typeof value.ciphertext !== "string" ||
      value.ciphertext.length > 90000
    )
      throw new Error();
    const nonce = Buffer.from(value.nonce, "base64"),
      tag = Buffer.from(value.tag, "base64");
    if (nonce.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(aad(address));
    decipher.setAuthTag(tag);
    return JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(value.ciphertext, "base64")),
        decipher.final(),
      ]).toString("utf8"),
    ) as T;
  } catch {
    throw unavailable();
  }
}
