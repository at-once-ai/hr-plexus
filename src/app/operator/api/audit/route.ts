import { OperatorRequestError, operatorApi, operatorCookieToken } from "../shared";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return operatorApi(request, false, async (auth) => {
    const token = await operatorCookieToken();
    if (!token) throw new OperatorRequestError(401);
    const url = new URL(request.url);
    const keys = [...url.searchParams.keys()];
    if (keys.some((key) => key !== "page") || new Set(keys).size !== keys.length)
      throw new OperatorRequestError(400);
    const rawPage = url.searchParams.get("page") ?? "1";
    if (!/^\d{1,4}$/.test(rawPage)) throw new OperatorRequestError(400);
    const page = Number(rawPage);
    if (!Number.isSafeInteger(page) || page < 1 || page > 2001) throw new OperatorRequestError(400);
    return auth.listOperatorAudit(token, page);
  });
}
