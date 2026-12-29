import { getDb } from "@/db/client";
import { readJsonRequest } from "@/lib/json-request";
import { AtsError, CareerIntake, clientKey } from "@/modules/ats";
import type { ApplicationInput } from "@/modules/ats/client";
import { failed, refuse, reply, sameSite } from "../shared";

export const dynamic = "force-dynamic";
const FIELDS: Record<string, readonly string[]> = {
  apply: ["slug", "postingId", "version", "ticket", "consent", "notice", "application"],
  finish: ["slug", "ticket", "email", "files"],
  confirm: ["slug", "token"],
};
const inputError = (message: string) => new AtsError("INVALID_INPUT", message);

// 로그인하지 않은 지원자의 처리. 직원 로그인 쿠키는 읽지 않는다.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ operation: string }> },
) {
  const { operation } = await params;
  try {
    if (!Object.hasOwn(FIELDS, operation)) return refuse("처리 종류를 확인하세요.", 404);
    if (!sameSite(request)) return refuse("같은 사이트에서 다시 요청하세요.", 403);
    const max = operation === "apply" ? 256 * 1024 : 4 * 1024;
    const input = await readJsonRequest(request, FIELDS[operation], max, inputError);
    const intake = new CareerIntake(getDb());
    if (operation === "confirm") return reply(await intake.confirm(input.slug, input.token));
    if (operation === "finish") {
      return reply(await intake.finish(input.slug, input.ticket, input.email, input.files));
    }
    const { postingId, version, ticket, consent, notice, application } = input;
    if (!application || typeof application !== "object" || Array.isArray(application)) {
      throw inputError("지원서 내용을 확인해 주세요.");
    }
    const saved = await intake.apply(input.slug, clientKey(request.headers), {
      postingId,
      version,
      ticket,
      consent,
      notice,
      // 항목마다 형식과 길이는 서비스가 확인한다.
      application: application as ApplicationInput,
    });
    return reply(saved);
  } catch (error) {
    return failed(error, operation);
  }
}
