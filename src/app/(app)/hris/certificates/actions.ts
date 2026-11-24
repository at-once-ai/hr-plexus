"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { AuthError, withSession } from "@/modules/auth";
import { CertificateError, certificateService } from "@/modules/hris/certificates";
import { requireSession } from "../../../session";
import type { SettingsState } from "../../settings/actions";

export async function revokeCertificate(_: SettingsState, form: FormData): Promise<SettingsState> {
  const session = await requireSession();
  try {
    await withSession(getDb(), session, (tx) =>
      certificateService.revoke(tx, String(form.get("id") ?? ""), form.get("reason")),
    );
    revalidatePath("/hris/certificates", "page");
    revalidatePath(`/hris/certificates/${form.get("id")}`);
    return { ok: "증명서를 취소했습니다. 이미 전달된 파일을 회수하는 기능은 아닙니다." };
  } catch (error) {
    return {
      error:
        error instanceof CertificateError || error instanceof AuthError
          ? error.message
          : "취소하지 못했습니다. 권한·구독·설정을 확인하세요.",
    };
  }
}
