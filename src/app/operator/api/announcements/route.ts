import {
  OperatorRequestError,
  operatorApi,
  operatorCookieToken,
  readOperatorJson,
} from "../shared";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  return operatorApi(request, false, async (auth) => {
    const token = await operatorCookieToken();
    if (!token) throw new OperatorRequestError(401);
    const url = new URL(request.url);
    if (
      [...url.searchParams.keys()].some((key) => key !== "page") ||
      new Set(url.searchParams.keys()).size !== [...url.searchParams.keys()].length
    )
      throw new OperatorRequestError(400);
    const rawPage = url.searchParams.get("page") ?? "1";
    if (!/^\d{1,4}$/.test(rawPage)) throw new OperatorRequestError(400);
    const page = Number(rawPage);
    if (!Number.isSafeInteger(page) || page < 1 || page > 2001) throw new OperatorRequestError(400);
    return auth.listAnnouncements(token, page);
  });
}

export async function POST(request: Request) {
  return operatorApi(request, true, async (auth) => {
    const token = await operatorCookieToken();
    if (!token) throw new OperatorRequestError(401);
    const requestKey = request.headers.get("idempotency-key") ?? "";
    if (!UUID.test(requestKey)) throw new OperatorRequestError(400);
    const body = await readOperatorJson(
      request,
      ["kind", "title", "body", "maintenanceStart", "maintenanceEnd"],
      "announcement",
    );
    if (
      typeof body.kind !== "string" ||
      typeof body.title !== "string" ||
      typeof body.body !== "string"
    )
      throw new OperatorRequestError(400);
    if (
      (body.maintenanceStart !== undefined &&
        body.maintenanceStart !== null &&
        typeof body.maintenanceStart !== "string") ||
      (body.maintenanceEnd !== undefined &&
        body.maintenanceEnd !== null &&
        typeof body.maintenanceEnd !== "string")
    )
      throw new OperatorRequestError(400);
    return auth.createAnnouncementDraft(token, requestKey, {
      kind: body.kind as "maintenance" | "incident",
      title: body.title,
      body: body.body,
      maintenanceStart: body.maintenanceStart as string | null | undefined,
      maintenanceEnd: body.maintenanceEnd as string | null | undefined,
    });
  });
}
