import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { RecordKeys } from "@/config/env";
import type { Sealed } from "../crypto";
import { CertificateError } from "./fields";

export type CertificateAddress = {
  tenant: string;
  subject: string;
  id: string;
  purpose: "issuer" | "document" | "revocation";
};
const aad = (a: CertificateAddress) =>
  Buffer.from(
    JSON.stringify([
      "certificate-v1",
      a.tenant.toLowerCase(),
      a.subject.toLowerCase(),
      a.id.toLowerCase(),
      a.purpose,
    ]),
  );
const LIMIT = 8 * 1024 * 1024;
export function encryptCertificate(
  value: unknown,
  at: CertificateAddress,
  keys: RecordKeys,
): Sealed {
  try {
    const key = keys.keys.get(keys.active);
    if (key?.length !== 32) throw new Error();
    const plain = Buffer.from(JSON.stringify(value));
    if (plain.length > LIMIT) throw new Error();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(at));
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    return {
      keyVersion: keys.active,
      nonce: nonce.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: data.toString("base64"),
    };
  } catch {
    throw new CertificateError("CRYPTO", "보호된 정보를 처리할 수 없습니다. 키 설정을 확인하세요.");
  }
}
export function decryptCertificate<T>(value: Sealed, at: CertificateAddress, keys: RecordKeys): T {
  try {
    const key = keys.keys.get(value.keyVersion);
    if (
      key?.length !== 32 ||
      typeof value.ciphertext !== "string" ||
      value.ciphertext.length > Math.ceil(LIMIT / 3) * 4
    )
      throw new Error();
    const nonce = Buffer.from(value.nonce, "base64");
    const tag = Buffer.from(value.tag, "base64");
    if (nonce.length !== 12 || tag.length !== 16) throw new Error();
    const cipher = createDecipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(at));
    cipher.setAuthTag(tag);
    return JSON.parse(
      Buffer.concat([
        cipher.update(Buffer.from(value.ciphertext, "base64")),
        cipher.final(),
      ]).toString("utf8"),
    ) as T;
  } catch {
    throw new CertificateError("CRYPTO", "보호된 정보를 처리할 수 없습니다. 키 설정을 확인하세요.");
  }
}
