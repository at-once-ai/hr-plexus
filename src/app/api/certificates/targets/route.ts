import { NextResponse } from "next/server";
import { certificateService } from "@/modules/hris/certificates";
import { certificateFailure, certificateJson, certificateUser, PRIVATE_HEADERS } from "../shared";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    const data = await certificateJson(request, ["query", "page"]);
    return certificateUser(async (tx) =>
      NextResponse.json(
        await certificateService.targets(tx, String(data.query ?? ""), Number(data.page ?? 1)),
        { headers: PRIVATE_HEADERS },
      ),
    );
  } catch (error) {
    return certificateFailure(error);
  }
}
