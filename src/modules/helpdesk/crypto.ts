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
const aad = (at: RegulationAddress, purpose: string) =>
  Buffer.from(
    JSON.stringify([
      purpose,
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
function encrypt(
  content: unknown,
  at: RegulationAddress,
  keys: RecordKeys,
  purpose: string,
): HelpdeskEnvelope {
  try {
    const key = keys.keys.get(keys.active);
    if (key?.length !== 32) throw failed();
    const plain = Buffer.from(JSON.stringify(content));
    if (plain.length > MAX_PLAIN) throw failed();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(at, purpose));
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
function decrypt(
  content: HelpdeskEnvelope,
  at: RegulationAddress,
  keys: RecordKeys,
  purpose: string,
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
    decipher.setAAD(aad(at, purpose));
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

export const encryptRegulation = (content: unknown, at: RegulationAddress, keys: RecordKeys) =>
  encrypt(content, at, keys, "helpdesk-regulation-v1");
export const decryptRegulation = (
  content: HelpdeskEnvelope,
  at: RegulationAddress,
  keys: RecordKeys,
) => decrypt(content, at, keys, "helpdesk-regulation-v1");
// 규정/평가를 서로 다른 목적에 봉인한다. 기존 규정/문의 봉투와 교환할 수 없다.
export const encryptPolicyBundle = (content: unknown, at: RegulationAddress, keys: RecordKeys) =>
  encrypt(content, at, keys, "helpdesk-policy-bundle-v1");
export const decryptPolicyBundle = (
  content: HelpdeskEnvelope,
  at: RegulationAddress,
  keys: RecordKeys,
) => decrypt(content, at, keys, "helpdesk-policy-bundle-v1");
export const encryptPolicyEvaluation = (
  content: unknown,
  at: RegulationAddress,
  keys: RecordKeys,
) => encrypt(content, at, keys, "helpdesk-policy-evaluation-v1");
export const decryptPolicyEvaluation = (
  content: HelpdeskEnvelope,
  at: RegulationAddress,
  keys: RecordKeys,
) => decrypt(content, at, keys, "helpdesk-policy-evaluation-v1");
export const encryptPolicyLinkManifest = (
  content: unknown,
  at: RegulationAddress,
  keys: RecordKeys,
) => encrypt(content, at, keys, "helpdesk-policy-links-v1");
export const decryptPolicyLinkManifest = (
  content: HelpdeskEnvelope,
  at: RegulationAddress,
  keys: RecordKeys,
) => decrypt(content, at, keys, "helpdesk-policy-links-v1");
export const encryptInquiry = (content: unknown, at: RegulationAddress, keys: RecordKeys) =>
  encrypt(content, at, keys, "helpdesk-inquiry-v1");
export const decryptInquiry = (
  content: HelpdeskEnvelope,
  at: RegulationAddress,
  keys: RecordKeys,
) => decrypt(content, at, keys, "helpdesk-inquiry-v1");
