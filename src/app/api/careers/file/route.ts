import { getDb } from "@/db/client";
import { AtsError, CareerIntake, clientKey } from "@/modules/ats";
import { FILES } from "@/modules/ats/client";
import { readForm } from "../../migration/upload";
import { failed, refuse, reply, sameSite } from "../shared";

export const dynamic = "force-dynamic";

// 첨부 하나를 올린다. 어느 지원서인지는 본문을 읽기 전에 알 수 있게 헤더로 받는다.
export async function POST(request: Request) {
  try {
    if (!sameSite(request)) return refuse("같은 사이트에서 다시 요청하세요.", 403);
    const header = (name: string) => request.headers.get(name) ?? "";
    const result = await new CareerIntake(getDb()).attach(
      header("x-career-slug"),
      clientKey(request.headers),
      header("x-career-ticket"),
      Number(header("x-career-file")),
      async () => {
        const read = await readForm(request, FILES.mb * 1024 * 1024);
        if ("error" in read) throw new AtsError("INVALID_INPUT", read.error);
        return { name: read.file.name, bytes: new Uint8Array(await read.file.arrayBuffer()) };
      },
      request.signal,
    );
    return reply(result);
  } catch (error) {
    return failed(error, "file");
  }
}
