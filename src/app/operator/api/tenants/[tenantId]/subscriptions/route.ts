import { SubscriptionError } from "@/modules/subscription";
import {
  OperatorRequestError,
  operatorApi,
  operatorCookieToken,
  readOperatorJson,
} from "../../../shared";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ tenantId: string }> }) {
  return operatorApi(request, false, async (auth) => {
    const token = await operatorCookieToken();
    if (!token) throw new OperatorRequestError(401);
    if (new URL(request.url).search) throw new OperatorRequestError(400);
    const { tenantId } = await params;
    return { items: await auth.listTenantSubscriptions(token, tenantId) };
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
      [
        "action",
        "module",
        "startDate",
        "endDate",
        "basis",
        "subscriptionId",
        "reason",
        "expectedVersion",
      ],
      "mutation",
    );
    try {
      if (body.action === "start") {
        if (
          typeof body.module !== "string" ||
          typeof body.startDate !== "string" ||
          (body.endDate !== undefined &&
            body.endDate !== null &&
            typeof body.endDate !== "string") ||
          typeof body.basis !== "string" ||
          body.expectedVersion !== 0 ||
          body.subscriptionId !== undefined ||
          body.reason !== undefined
        )
          throw new OperatorRequestError(400);
        return await auth.startTenantSubscription(token, tenantId, requestKey, {
          module: body.module,
          startDate: body.startDate,
          endDate: (body.endDate as string | null | undefined) ?? null,
          basis: body.basis,
          expectedVersion: body.expectedVersion,
        });
      }
      if (
        typeof body.subscriptionId !== "string" ||
        !UUID.test(body.subscriptionId) ||
        typeof body.reason !== "string" ||
        !Number.isSafeInteger(body.expectedVersion) ||
        (body.expectedVersion as number) < 1 ||
        body.module !== undefined ||
        body.startDate !== undefined ||
        body.basis !== undefined
      )
        throw new OperatorRequestError(400);
      if (body.action === "end_change") {
        if (body.endDate !== null && typeof body.endDate !== "string")
          throw new OperatorRequestError(400);
        return await auth.changeTenantSubscriptionEndDate(token, tenantId, requestKey, {
          subscriptionId: body.subscriptionId,
          endDate: body.endDate as string | null,
          reason: body.reason,
          expectedVersion: body.expectedVersion as number,
        });
      }
      if (body.action === "cancel" && body.endDate === undefined)
        return await auth.cancelTenantSubscriptionReservation(token, tenantId, requestKey, {
          subscriptionId: body.subscriptionId,
          reason: body.reason,
          expectedVersion: body.expectedVersion as number,
        });
      throw new OperatorRequestError(400);
    } catch (error) {
      if (error instanceof SubscriptionError) throw new OperatorRequestError(409);
      throw error;
    }
  });
}
