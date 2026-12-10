import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { RecordKeys } from "@/config/env";
import { HelpdeskError } from "./fields";

export type HelpdeskEnvelope = {
  keyVersion: string;
  nonce: string;
  tag: string;
  ciphertext: string;
};
export type RegulationAddress = { tenant: string; document: string; version: string };
const MAX_PLAIN = 1024 * 1024;
const aad = (at: RegulationAddress) =>
  Buffer.from(
    JSON.stringify([
      "helpdesk-regulation-v1",
      at.tenant.toLowerCase(),
      at.document.toLowerCase(),
      at.version.toLowerCase(),
    ]),
  );
const failed = () =>
  new HelpdeskError("CRYPTO", "규정 보호 정보를 처리할 수 없습니다. 키 설정을 확인하세요.");
function bytes(value: string, length?: number) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw failed();
  const data = Buffer.from(value, "base64");
  if (data.toString("base64") !== value || (length !== undefined && data.length !== length))
    throw failed();
  return data;
}
export function encryptRegulation(
  content: unknown,
  at: RegulationAddress,
  keys: RecordKeys,
): HelpdeskEnvelope {
  try {
    const key = keys.keys.get(keys.active);
    if (key?.length !== 32) throw failed();
    const plain = Buffer.from(JSON.stringify(content));
    if (plain.length > MAX_PLAIN) throw failed();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(at));
    return {
      keyVersion: keys.active,
      nonce: nonce.toString("base64"),
      ciphertext: Buffer.concat([cipher.update(plain), cipher.final()]).toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
    };
  } catch {
    throw failed();
  }
}
export function decryptRegulation(
  content: HelpdeskEnvelope,
  at: RegulationAddress,
  keys: RecordKeys,
): unknown {
  try {
    const key = keys.keys.get(content.keyVersion);
    if (
      key?.length !== 32 ||
      typeof content.ciphertext !== "string" ||
      content.ciphertext.length > Math.ceil(MAX_PLAIN / 3) * 4
    )
      throw failed();
    const decipher = createDecipheriv("aes-256-gcm", key, bytes(content.nonce, 12));
    decipher.setAAD(aad(at));
    decipher.setAuthTag(bytes(content.tag, 16));
    return JSON.parse(
      Buffer.concat([decipher.update(bytes(content.ciphertext)), decipher.final()]).toString(
        "utf8",
      ),
    );
  } catch {
    throw failed();
  }
}
