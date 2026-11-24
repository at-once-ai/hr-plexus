import { NextResponse } from "next/server";
import { CertificateError, certificateService, STAMP_BYTES } from "@/modules/hris/certificates";
import { boundedBody, certificateFailure, certificateUser, PRIVATE_HEADERS } from "../shared";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    const bytes = await boundedBody(request, STAMP_BYTES + 16384);
    const parsed = new Request("http://localhost/", {
      method: "POST",
      headers: { "content-type": request.headers.get("content-type") ?? "" },
      body: Uint8Array.from(bytes).buffer,
    });
    const form = await parsed.formData();
    const allowed = ["version", "name", "representative", "address", "enabled", "reason", "stamp"];
    for (const key of form.keys())
      if (
        !allowed.includes(key) ||
        form.getAll(key).length !== 1 ||
        (key !== "stamp" && typeof form.get(key) !== "string")
      )
        throw new CertificateError("INPUT", "설정 입력 항목을 확인하세요.");
    if (form.has("enabled") && form.get("enabled") !== "on")
      throw new CertificateError("INPUT", "설정 입력 항목을 확인하세요.");
    const file = form.get("stamp");
    if (file !== null && !(file instanceof File))
      throw new CertificateError("INPUT", "직인 파일을 확인하세요.");
    if (file instanceof File && file.size > STAMP_BYTES) throw new Error();
    const stamp =
      file instanceof File && file.size ? new Uint8Array(await file.arrayBuffer()) : undefined;
    return certificateUser(async (tx) => {
      const version = await certificateService.configure(
        tx,
        Number(form.get("version")),
        {
          name: form.get("name"),
          representative: form.get("representative"),
          address: form.get("address") ?? "",
          enabled: form.get("enabled") === "on",
          reason: form.get("reason"),
        },
        stamp,
      );
      return NextResponse.json({ version }, { headers: PRIVATE_HEADERS });
    });
  } catch (error) {
    return certificateFailure(error);
  }
}
