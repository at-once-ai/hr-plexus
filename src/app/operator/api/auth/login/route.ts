import {
  OperatorRequestError,
  operatorApi,
  readOperatorJson,
  setOperatorCookie,
} from "../../shared";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  return operatorApi(request, true, async (auth, headers) => {
    const input = await readOperatorJson(request, ["email", "password"]);
    if (typeof input.email !== "string" || typeof input.password !== "string")
      throw new OperatorRequestError(400);
    const result = await auth.login({ email: input.email, password: input.password }, headers);
    const stage = result.stage === "enroll" ? "enroll" : "login";
    await setOperatorCookie(result.token, stage);
    return { stage, passwordChangeRequired: result.passwordChangeRequired };
  });
}
