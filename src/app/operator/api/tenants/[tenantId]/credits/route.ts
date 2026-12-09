import { SubscriptionError } from "@/modules/subscription";
import {
  OperatorRequestError,
  operatorApi,
  operatorCookieToken,
  readOperatorJson,
} from "../../../shared";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request, { params }: { params: Promise<{ tenantId: string }> }) {
  return operatorApi(request, false, async (auth) => {
    const token = await operatorCookieToken();
    if (!token) throw new OperatorRequestError(401);
    const url = new URL(request.url);
    const keys = [...url.searchParams.keys()];
    if (new Set(keys).size !== keys.length || keys.some((key) => !["month", "page"].includes(key)))
      throw new OperatorRequestError(400);
    const month = url.searchParams.get("month") ?? undefined;
    const rawPage = url.searchParams.get("page") ?? "1";
    if (
      (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) ||
      !/^\d{1,4}$/.test(rawPage)
    )
      throw new OperatorRequestError(400);
    const page = Number(rawPage);
    if (!Number.isSafeInteger(page) || page < 1 || page > 2001) throw new OperatorRequestError(400);
    const { tenantId } = await params;
    if (!UUID.test(tenantId)) throw new OperatorRequestError(400);
    return auth.listTenantCredits(token, tenantId, month, page);
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ tenantId: string }> },
) {
  return operatorApi(request, true, async (auth) => {
    const token = await operatorCookieToken();
    if (!token) throw new OperatorRequestError(401);
    const requestKey = request.headers.get("idempotency-key") ?? "";
    if (!UUID.test(requestKey)) throw new OperatorRequestError(400);
    const { tenantId } = await params;
    if (!UUID.test(tenantId)) throw new OperatorRequestError(400);
    const body = await readOperatorJson(
      request,
      ["usageId", "credits", "reason", "expectedRemaining"],
      "mutation",
    );
    if (
      typeof body.usageId !== "string" ||
      !UUID.test(body.usageId) ||
      !Number.isSafeInteger(body.credits) ||
      !Number.isSafeInteger(body.expectedRemaining) ||
      typeof body.reason !== "string"
    )
      throw new OperatorRequestError(400);
    try {
      return await auth.correctTenantCredit(token, tenantId, requestKey, {
        usageId: body.usageId,
        credits: body.credits as number,
        reason: body.reason,
        expectedRemaining: body.expectedRemaining as number,
      });
    } catch (error) {
      if (error instanceof SubscriptionError) throw new OperatorRequestError(409);
      throw error;
    }
  });
}
