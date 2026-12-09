import { dispatchAccountLink } from "@/modules/auth";
import {
  OperatorRequestError,
  operatorApi,
  operatorCookieToken,
  readOperatorJson,
} from "../../../shared";

export const dynamic = "force-dynamic";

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
    const body = await readOperatorJson(request, ["reason"], "mutation");
    if (typeof body.reason !== "string") throw new OperatorRequestError(400);
    const result = await auth.resetTenantFirstAdminPassword(
      token,
      tenantId,
      requestKey,
      body.reason,
    );
    if (result.status === "already_processed") return result;
    try {
      const delivery = await dispatchAccountLink({
        email: result.email,
        token: result.token,
        purpose: result.purpose,
      });
      return { status: "issued" as const, delivery };
    } catch {
      return { status: "delivery_failed" as const };
    }
  });
}
