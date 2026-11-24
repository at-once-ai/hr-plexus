import { NextResponse } from "next/server";
import { certificateService } from "@/modules/hris/certificates";
import { certificateFailure, certificateJson, certificateUser, PRIVATE_HEADERS } from "../shared";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    const data = await certificateJson(request, ["employee", "input"]);
    return certificateUser(async (tx) => {
      const result = await certificateService.preview(tx, String(data.employee ?? ""), data.input);
      return NextResponse.json(
        { ...result, pdf: result.pdf.toString("base64") },
        { headers: PRIVATE_HEADERS },
      );
    });
  } catch (error) {
    return certificateFailure(error);
  }
}
