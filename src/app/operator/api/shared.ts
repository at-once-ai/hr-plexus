import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isProduction, operatorKeys, operatorNetworkConfig, operatorOrigin } from "@/config/env";
import { getDb } from "@/db/client";
import { OperatorActionError, OperatorAuthError, OperatorAuthentication } from "@/modules/operator";

export const OPERATOR_COOKIE = "operator_session";
export const OPERATOR_PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_BODY = 4096;

function parseJsonWithoutDuplicateKeys(text: string): unknown {
  let index = 0;
  const whitespace = () => {
    while (/\s/.test(text[index] ?? "")) index += 1;
  };
  const string = () => {
    const start = index;
    if (text[index] !== '"') throw new Error();
    index += 1;
    while (index < text.length) {
      if (text[index] === "\\") {
        index += 2;
        continue;
      }
      if (text[index++] === '"') return JSON.parse(text.slice(start, index)) as string;
    }
    throw new Error();
  };
  const value = (): unknown => {
    whitespace();
    if (text[index] === "{") {
      index += 1;
      whitespace();
      const object = Object.create(null) as Record<string, unknown>;
      const keys = new Set<string>();
      if (text[index] === "}") {
        index += 1;
        return object;
      }
      while (true) {
        whitespace();
        const key = string();
        if (keys.has(key)) throw new Error();
        keys.add(key);
        whitespace();
        if (text[index++] !== ":") throw new Error();
        object[key] = value();
        whitespace();
        const separator = text[index++];
        if (separator === "}") return object;
        if (separator !== ",") throw new Error();
      }
    }
    if (text[index] === "[") {
      index += 1;
      whitespace();
      const array: unknown[] = [];
      if (text[index] === "]") {
        index += 1;
        return array;
      }
      while (true) {
        array.push(value());
        whitespace();
        const separator = text[index++];
        if (separator === "]") return array;
        if (separator !== ",") throw new Error();
      }
    }
    if (text[index] === '"') return string();
    const start = index;
    while (index < text.length && !/[\s,\]}]/.test(text[index])) index += 1;
    if (start === index) throw new Error();
    return JSON.parse(text.slice(start, index)) as unknown;
  };
  const result = value();
  whitespace();
  if (index !== text.length) throw new Error();
  return result;
}

export class OperatorRequestError extends Error {
  constructor(readonly status: number) {
    super("운영사 요청을 확인할 수 없습니다.");
  }
}

export function createOperatorAuthentication() {
  const network = operatorNetworkConfig();
  return {
    network,
    auth: new OperatorAuthentication(getDb(), {
      keys: operatorKeys,
      network,
      now: () => new Date(),
    }),
  };
}

export function operatorHostAllowed(
  headers: Headers,
  fallbackOrigin?: string,
  source?: Record<string, string | undefined>,
) {
  const configured = operatorOrigin(source);
  const host = headers.get("host") ?? "";
  if (!host || host.includes(",")) return false;
  let origin: string;
  try {
    const requestUrl = fallbackOrigin ? new URL(fallbackOrigin) : null;
    const protocol = configured ? new URL(configured).protocol : (requestUrl?.protocol ?? "http:");
    const parsed = new URL(`${protocol}//${host}`);
    if (
      parsed.host.toLowerCase() !== host.toLowerCase() ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    )
      return false;
    origin = parsed.origin;
  } catch {
    return false;
  }
  if (configured) return origin === configured;
  if (isProduction(source) || !LOCAL_HOSTS.has(new URL(origin).hostname)) return false;
  return true;
}

export function operatorOriginAllowed(
  request: Request,
  write: boolean,
  source?: Record<string, string | undefined>,
) {
  const url = new URL(request.url);
  if (!operatorHostAllowed(request.headers, url.origin, source)) return false;
  const configured = operatorOrigin(source);
  const expected = configured ?? url.origin;
  const origin = request.headers.get("origin");
  if (!write && !origin) return true;
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    return (
      origin === parsed.origin && !parsed.username && !parsed.password && parsed.origin === expected
    );
  } catch {
    return false;
  }
}

export async function operatorApi<T>(
  request: Request,
  write: boolean,
  run: (auth: OperatorAuthentication, headers: Headers) => Promise<T>,
) {
  try {
    if (!operatorOriginAllowed(request, write)) throw new OperatorRequestError(403);
    const headers = new Headers();
    const { auth, network } = createOperatorAuthentication();
    if (!isProduction()) {
      headers.set("x-operator-proxy-token", network.proxyToken);
      headers.set("x-operator-client-ip", "127.0.0.1");
    } else {
      headers.set("x-operator-proxy-token", request.headers.get("x-operator-proxy-token") ?? "");
      headers.set("x-operator-client-ip", request.headers.get("x-operator-client-ip") ?? "");
    }
    const data = await run(auth, headers);
    return NextResponse.json(data, { headers: OPERATOR_PRIVATE_HEADERS });
  } catch (error) {
    if (error instanceof OperatorRequestError)
      return NextResponse.json(
        { error: error.message },
        { status: error.status, headers: OPERATOR_PRIVATE_HEADERS },
      );
    if (error instanceof OperatorActionError)
      return NextResponse.json(
        { error: error.message },
        { status: 409, headers: OPERATOR_PRIVATE_HEADERS },
      );
    return NextResponse.json(
      { error: error instanceof OperatorAuthError ? error.message : "요청을 처리하지 못했습니다." },
      {
        status: error instanceof OperatorAuthError ? 401 : 503,
        headers: OPERATOR_PRIVATE_HEADERS,
      },
    );
  }
}

export async function readOperatorJson(
  request: Request,
  allowed: readonly string[],
  purpose: "auth" | "mutation" | "announcement" = "auth",
) {
  // JSON의 유니코드 이스케이프까지 수용하되, 서버 업무별 글자 상한은 그대로 검증한다.
  const maxBytes = purpose === "announcement" ? 65_536 : purpose === "mutation" ? 16_384 : MAX_BODY;
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const lengthHeader = request.headers.get("content-length");
  const length = Number(lengthHeader);
  if (
    contentType !== "application/json" ||
    !lengthHeader ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > maxBytes
  )
    throw new OperatorRequestError(413);
  const reader = request.body?.getReader();
  if (!reader) throw new OperatorRequestError(400);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.length;
      if (total > maxBytes || total > length) {
        await reader.cancel();
        throw new OperatorRequestError(413);
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total !== length) throw new OperatorRequestError(400);
  let value: unknown;
  try {
    value = parseJsonWithoutDuplicateKeys(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new OperatorRequestError(400);
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new OperatorRequestError(400);
  const object = value as Record<string, unknown>;
  if (Object.keys(object).some((key) => !allowed.includes(key)))
    throw new OperatorRequestError(400);
  return object;
}

export async function operatorCookieToken() {
  return (await cookies()).get(OPERATOR_COOKIE)?.value ?? null;
}

export function operatorCookieOptions(
  stage: "enroll" | "login" | "session",
  source?: Record<string, string | undefined>,
) {
  return {
    httpOnly: true,
    secure: isProduction(source),
    sameSite: "strict" as const,
    path: "/operator",
    maxAge: stage === "session" ? 8 * 60 * 60 : 5 * 60,
  };
}

export async function setOperatorCookie(token: string, stage: "enroll" | "login" | "session") {
  (await cookies()).set(OPERATOR_COOKIE, token, operatorCookieOptions(stage));
}

export async function clearOperatorCookie() {
  (await cookies()).set(OPERATOR_COOKIE, "", {
    ...operatorCookieOptions("login"),
    maxAge: 0,
  });
}
