import {
  OperatorRequestError,
  operatorApi,
  operatorCookieToken,
  readOperatorJson,
  setOperatorCookie,
} from "../../../shared";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  return operatorApi(request, true, async (auth, headers) => {
    const input = await readOperatorJson(request, ["newPassword"]);
    if (
      input.newPassword !== undefined &&
      input.newPassword !== null &&
      typeof input.newPassword !== "string"
    )
      throw new OperatorRequestError(400);
    const token = await operatorCookieToken();
    if (!token) throw new OperatorRequestError(401);
    const result = await auth.beginEnrollment(
      token,
      (input.newPassword as string | null | undefined) ?? null,
      headers,
    );
    await setOperatorCookie(result.token, "enroll");
    return { secret: result.secret };
  });
}
