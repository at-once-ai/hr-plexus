import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { type RecordKeys, recordKeys } from "@/config/env";
import { CardError } from "./fields";

export type Sealed = { keyVersion: string; nonce: string; tag: string; ciphertext: string };
export type Address = {
  tenant: string;
  employee: string;
  section: string;
  version: string;
  purpose: "version" | "request" | "decision";
};
const aad = (a: Address) =>
  Buffer.from(
    JSON.stringify([
      a.tenant.toLowerCase(),
      a.employee.toLowerCase(),
      a.section,
      a.version.toLowerCase(),
      a.purpose,
    ]),
  );
export function seal(value: unknown, address: Address, keys: RecordKeys = recordKeys()): Sealed {
  try {
    const key = keys.keys.get(keys.active);
    if (key?.length !== 32) throw new Error();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(address));
    const plaintext = JSON.stringify(value);
    if (Buffer.byteLength(plaintext) > 128000) throw new Error();
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return {
      keyVersion: keys.active,
      nonce: nonce.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: encrypted.toString("base64"),
    };
  } catch {
    throw new CardError(
      "CRYPTO",
      "보호된 정보를 처리할 수 없습니다. 키 설정을 담당자에게 확인하세요.",
    );
  }
}
export function unseal<T>(value: Sealed, address: Address, keys: RecordKeys = recordKeys()): T {
  try {
    const key = keys.keys.get(value.keyVersion);
    if (
      key?.length !== 32 ||
      typeof value.ciphertext !== "string" ||
      value.ciphertext.length > 180000
    )
      throw new Error();
    const nonce = Buffer.from(value.nonce, "base64");
    const tag = Buffer.from(value.tag, "base64");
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
    throw new CardError(
      "CRYPTO",
      "보호된 정보를 처리할 수 없습니다. 키 설정을 담당자에게 확인하세요.",
    );
  }
}
