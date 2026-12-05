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
    const input = await readOperatorJson(request, ["code"]);
    if (typeof input.code !== "string") throw new OperatorRequestError(400);
    const token = await operatorCookieToken();
    if (!token) throw new OperatorRequestError(401);
    const result = await auth.finishEnrollment(token, input.code, headers);
    await setOperatorCookie(result.token, "session");
    return { recoveryCodes: result.recoveryCodes };
  });
}
