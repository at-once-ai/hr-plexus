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
    const body = await readOperatorJson(
      request,
      ["name", "reason", "expectedVersion", "confirmDuplicateName"],
      "mutation",
    );
    if (
      typeof body.name !== "string" ||
      typeof body.reason !== "string" ||
      !Number.isSafeInteger(body.expectedVersion) ||
      typeof body.confirmDuplicateName !== "boolean"
    )
      throw new OperatorRequestError(400);
    return auth.renameTenant(token, tenantId, requestKey, {
      name: body.name,
      reason: body.reason,
      expectedVersion: body.expectedVersion as number,
      confirmDuplicateName: body.confirmDuplicateName,
    });
  });
}
