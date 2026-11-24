import { NextResponse } from "next/server";
import { certificateService } from "@/modules/hris/certificates";
import { certificateFailure, certificateJson, certificateUser, PRIVATE_HEADERS } from "../shared";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    const data = await certificateJson(request, [
      "employee",
      "input",
      "expected",
      "requestKey",
      "confirmed",
      "reason",
    ]);
    return certificateUser(async (tx) => {
      const id = await certificateService.issue(
        tx,
        String(data.employee ?? ""),
        data.input,
        String(data.expected ?? ""),
        String(data.requestKey ?? ""),
        { confirmed: data.confirmed === true, reason: data.reason ?? "" },
      );
      return NextResponse.json({ id }, { headers: PRIVATE_HEADERS });
    });
  } catch (error) {
    return certificateFailure(error);
  }
}
