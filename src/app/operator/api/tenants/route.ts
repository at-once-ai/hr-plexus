import { OperatorRequestError, operatorApi, operatorCookieToken } from "../shared";

export const dynamic = "force-dynamic";

const STATUSES = ["all", "active", "scheduled", "inactive", "preparing", "archived"] as const;

export async function GET(request: Request) {
  return operatorApi(request, false, async (auth) => {
    const token = await operatorCookieToken();
    if (!token) throw new OperatorRequestError(401);
    const url = new URL(request.url);
    const keys = [...url.searchParams.keys()];
    if (
      new Set(keys).size !== keys.length ||
      keys.some((key) => !["search", "status", "page"].includes(key))
    )
      throw new OperatorRequestError(400);
    const search = url.searchParams.get("search") ?? "";
    const status = url.searchParams.get("status") ?? "all";
    const rawPage = url.searchParams.get("page") ?? "1";
    if (!STATUSES.includes(status as (typeof STATUSES)[number]) || !/^\d{1,4}$/.test(rawPage))
      throw new OperatorRequestError(400);
    const page = Number(rawPage);
    if (!Number.isSafeInteger(page) || page < 1 || page > 2001) throw new OperatorRequestError(400);
    return auth.listTenants(token, {
      search,
      status: status === "all" ? undefined : (status as Exclude<(typeof STATUSES)[number], "all">),
      page,
    });
  });
}
