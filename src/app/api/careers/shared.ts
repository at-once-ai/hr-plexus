import { NextResponse } from "next/server";
import { EnvError } from "@/config/env";
import { PRIVATE_HEADERS } from "@/lib/json-request";
import { AtsError } from "@/modules/ats";

const STATUS = {
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  GONE: 410,
  LIMITED: 429,
  BUSY: 503,
} as const;

export const reply = (result: unknown = null) =>
  NextResponse.json({ result }, { headers: PRIVATE_HEADERS });

export const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: PRIVATE_HEADERS });

// 지원 내용이 서버 기록에 남지 않게 오류 원문은 적지 않는다(R15). 어디서 난 어떤 종류인지만 남긴다.
export function failed(error: unknown, operation: string) {
  if (error instanceof AtsError) return refuse(error.message, STATUS[error.code]);
  if (error instanceof EnvError) console.error("[careers]", operation, error.message);
  else {
    const e = error as { name?: string; code?: unknown; cause?: { code?: unknown } } | null;
    const code = String(e?.cause?.code ?? e?.code ?? "");
    console.error("[careers]", operation, /^[A-Z0-9_]{1,40}$/.test(code) ? code : "UNKNOWN");
  }
  return refuse("처리하지 못했습니다. 쓴 내용은 그대로 두고 잠시 뒤 다시 시도해 주세요.", 500);
}

export const sameSite = (request: Request) =>
  request.headers.get("origin") === new URL(request.url).origin;
