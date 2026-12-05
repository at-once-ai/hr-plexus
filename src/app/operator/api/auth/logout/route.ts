import {
  clearOperatorCookie,
  operatorApi,
  operatorCookieToken,
  readOperatorJson,
} from "../../shared";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  return operatorApi(request, true, async (auth) => {
    await readOperatorJson(request, []);
    const token = await operatorCookieToken();
    if (token) await auth.logout(token);
    await clearOperatorCookie();
    return { ok: true };
  });
}
