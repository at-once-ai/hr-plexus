import { NextResponse } from "next/server";
import type { Tx } from "@/db/client";
import { getDb } from "@/db/client";
import { AuthError, withSession } from "@/modules/auth";
import { CertificateError } from "@/modules/hris/certificates";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession } from "../../session";

export const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};
export function certificateFailure(error: unknown) {
  if (
    error instanceof CertificateError ||
    error instanceof AuthError ||
    error instanceof SubscriptionError
  )
    return NextResponse.json({ error: error.message }, { status: 400, headers: PRIVATE_HEADERS });
  return NextResponse.json(
    { error: "처리하지 못했습니다. 권한·설정·입력을 확인하세요." },
    { status: 503, headers: PRIVATE_HEADERS },
  );
}
export async function certificateUser(fn: (tx: Tx) => Promise<Response>) {
  const session = await currentSession();
  if (!session)
    return NextResponse.json(
      { error: "로그인이 필요합니다." },
      { status: 401, headers: PRIVATE_HEADERS },
    );
  try {
    return await withSession(getDb(), session, fn);
  } catch (error) {
    return certificateFailure(error);
  }
}
export async function boundedBody(request: Request, max: number) {
  const header = request.headers.get("content-length");
  const length = Number(header);
  if (!header || !Number.isSafeInteger(length) || length < 0 || length > max)
    throw new CertificateError("SIZE", "요청 크기를 확인하세요.");
  const reader = request.body?.getReader();
  if (!reader) throw new CertificateError("INPUT", "요청 내용이 없습니다.");
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.length;
      if (total > max || total > length) {
        await reader.cancel();
        throw new CertificateError("SIZE", "요청 크기를 확인하세요.");
      }
      parts.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total !== length) throw new CertificateError("SIZE", "요청 크기를 확인하세요.");
  return Buffer.concat(parts);
}
export async function certificateJson(request: Request, allowed: readonly string[]) {
  const bytes = await boundedBody(request, 16 * 1024);
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new CertificateError("INPUT", "입력 내용을 확인하세요.");
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new CertificateError("INPUT", "허용하지 않은 입력 항목입니다.");
  return value as Record<string, unknown>;
}
