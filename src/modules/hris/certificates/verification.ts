import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { sql } from "drizzle-orm";
import { certificateVerificationConfig } from "@/config/env";
import type { Db } from "@/db/client";
import { CertificateError } from "./fields";
import { certificateHash } from "./service";

// 신뢰 프록시는 외부 입력 헤더를 제거하고 실제 연결 IP/공유 토큰을 덮어써야 한다.
// X-Forwarded-For/Host를 그대로 신뢰하지 않는다. 설정/신뢰 증명 부재 시 실패한다.
export function verificationIp(headers: Headers, config = certificateVerificationConfig()) {
  const received = Buffer.from(headers.get("x-hr-verify-proxy") ?? "");
  const expected = Buffer.from(config.proxyToken);
  const ip = headers.get("x-hr-client-ip") ?? "";
  if (received.length !== expected.length || !timingSafeEqual(received, expected) || !isIP(ip))
    throw new CertificateError(
      "VERIFY_UNAVAILABLE",
      "진위 확인을 사용할 수 없습니다. 운영 설정을 확인하세요.",
    );
  const canonical = isIP(ip) === 6 ? new URL(`http://[${ip}]/`).hostname.toLowerCase() : ip;
  return createHmac("sha256", config.rateKey).update(canonical).digest("hex");
}
export type VerificationResult =
  | {
      issuer: string;
      kind: "employment" | "career";
      issuedOn: string;
      status: "issued" | "revoked";
      matches: boolean | null;
    }
  | { limited: true }
  | null;
export async function verifyCertificate(
  db: Db,
  token: unknown,
  digest: unknown,
  ipHash: string,
): Promise<VerificationResult> {
  const validToken = typeof token === "string" && /^[A-Za-z0-9_-]{32}$/.test(token);
  const validHash =
    digest === null || (typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest));
  const lookup = certificateHash(validToken ? token : "invalid-input");
  const result = await db.execute(
    sql`select app_verify_certificate(${lookup},${ipHash},${validHash ? digest : null}::text) as result`,
  );
  const value = result.rows[0].result as VerificationResult;
  if (value && "limited" in value) return value;
  return validToken && validHash ? value : null;
}
