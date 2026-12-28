import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { PRIVATE_HEADERS } from "@/lib/json-request";
import { parseStrictJson } from "@/lib/strict-json";
import { AuthError, SecondFactor, withLiveSession, withSession } from "@/modules/auth";
import {
  ContractBulk,
  ContractError,
  notifyBatchEmployees,
  notifyBatchSigner,
} from "@/modules/econtract";
import { BULK_FILE_MB } from "@/modules/econtract/client";
import { SubscriptionError } from "@/modules/subscription";
import { currentSession, sessionToken } from "../../../../session";
import { readForm } from "../../../migration/upload";

export const dynamic = "force-dynamic";
const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: PRIVATE_HEADERS });
const KEYS = [
  "template",
  "companySignerId",
  "companySignerName",
  "common",
  "days",
  "digest",
  "amounts",
  "duplicates",
];

function optionsOf(value: FormDataEntryValue | null) {
  let parsed: unknown;
  try {
    parsed = typeof value === "string" ? parseStrictJson(value) : null;
  } catch {
    parsed = null;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.keys(parsed).some((key) => !KEYS.includes(key))
  )
    throw new ContractError("INPUT", "입력 내용을 확인하세요. 화면을 새로고침한 뒤 다시 하세요.");
  return parsed as Record<string, unknown>;
}

// 일괄 등록의 검사(check)와 요청(request). 두 단계 모두 엑셀을 받아 메모리에서만 읽는다(B4·B5·B7).
export async function POST(request: Request, { params }: { params: Promise<{ step: string }> }) {
  try {
    const { step } = await params;
    if (step !== "check" && step !== "request") return refuse("처리 종류를 확인하세요.", 400);
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return refuse("같은 사이트에서 다시 요청하세요.", 403);
    const session = await currentSession();
    const token = await sessionToken();
    if (!session || session.mustChangePassword || !token)
      return refuse("로그인을 다시 확인하세요.", 401);
    const read = await readForm(request, BULK_FILE_MB * 1024 * 1024);
    if ("error" in read) return refuse(read.error, read.status);
    const input = optionsOf(read.form.get("options"));
    const file = new Uint8Array(await read.file.arrayBuffer());
    const { template, companySignerId, companySignerName, common, days } = input;
    const options = { template, companySignerId, companySignerName, common, days };
    const bulk = new ContractBulk();
    const result = await withLiveSession(getDb(), token, async (tx, live) => {
      await new SecondFactor().require(tx, live);
      if (step === "check") return bulk.check(tx, file, options);
      const { digest, amounts, duplicates } = input;
      return bulk.request(tx, file, options, { digest, amounts, duplicates });
    });
    if (step === "check" || !("id" in result))
      return NextResponse.json({ result }, { headers: PRIVATE_HEADERS });
    // 메일 결과는 업무 결과와 따로 알린다. 실패해도 등록은 그대로다.
    // 직원 단독 서명 묶음(C6)은 회사 서명이 없어 바로 직원들에게 안내를 보낸다.
    if (result.solo) {
      const mails = await notifyBatchEmployees(
        (fn) => withSession(getDb(), session, fn),
        result.id,
      );
      return NextResponse.json(
        {
          result: {
            ...result,
            mails,
            mail: mails.failed ? "failed" : mails.sent ? "mocked" : null,
          },
        },
        { headers: PRIVATE_HEADERS },
      );
    }
    const mail = await notifyBatchSigner((fn) => withSession(getDb(), session, fn), result.id);
    return NextResponse.json({ result: { ...result, mail } }, { headers: PRIVATE_HEADERS });
  } catch (error) {
    return error instanceof ContractError ||
      error instanceof AuthError ||
      error instanceof SubscriptionError
      ? refuse(error.message, 400)
      : refuse("처리하지 못했습니다. 계약 목록에 등록됐는지 확인한 뒤 다시 시도하세요.", 503);
  }
}
