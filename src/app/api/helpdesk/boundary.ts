import { parseStrictJson } from "@/lib/strict-json";
import { HelpdeskError } from "@/modules/helpdesk";

export const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};
export async function readHelpdeskJson(request: Request, allowed: readonly string[], max: number) {
  const length = request.headers.get("content-length");
  if (
    !length ||
    !/^\d+$/.test(length) ||
    !Number.isSafeInteger(Number(length)) ||
    Number(length) > max
  )
    throw new HelpdeskError("INPUT", "요청 크기를 확인하세요.");
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
    throw new HelpdeskError("INPUT", "요청 형식을 확인하세요.");
  const reader = request.body?.getReader();
  if (!reader) throw new HelpdeskError("INPUT", "입력 내용이 없습니다.");
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.length;
      if (total > max || total > Number(length)) {
        await reader.cancel();
        throw new HelpdeskError("INPUT", "요청 크기를 확인하세요.");
      }
      parts.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total !== Number(length)) throw new HelpdeskError("INPUT", "요청 크기를 확인하세요.");
  let value: unknown;
  try {
    value = parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
  } catch {
    throw new HelpdeskError("INPUT", "입력 내용을 확인하세요.");
  }
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw new HelpdeskError(
      "INPUT",
      "허용하지 않은 입력 항목입니다. 화면을 새로고침한 뒤 다시 시도하세요.",
    );
  return value as Record<string, unknown>;
}
