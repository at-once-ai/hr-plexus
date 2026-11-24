"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { AuthError, withSession } from "@/modules/auth";
import { CardError, FIELD_KEYS, recordCards, sectionOf } from "@/modules/hris";
import { SubscriptionError } from "@/modules/subscription";
import { requireSession } from "../../session";
import type { SettingsState } from "../settings/actions";

function text(form: FormData, key: string, max: number) {
  const value = form.get(key);
  if (typeof value !== "string" || value.length > max)
    throw new CardError("INPUT", "입력 내용을 확인하세요.");
  return value;
}

export async function cardAction(_: SettingsState, form: FormData): Promise<SettingsState> {
  const session = await requireSession();
  try {
    const action = text(form, "action", 20);
    await withSession(getDb(), session, async (tx) => {
      if (action === "settings") {
        const patch = Object.fromEntries(FIELD_KEYS.map((key) => [key, form.get(key) === "on"]));
        await recordCards.configure(tx, Number(text(form, "version", 12)), patch);
      } else if (action === "save" || action === "request") {
        const employee = text(form, "employee", 36);
        const section = sectionOf(text(form, "section", 20));
        const input: unknown = JSON.parse(text(form, "rows", 128000));
        const version = Number(text(form, "version", 12));
        const reason = text(form, "reason", 2000);
        if (action === "save")
          await recordCards.save(tx, employee, section, version, input, reason);
        else await recordCards.request(tx, employee, section, version, input, reason);
      } else if (["approved", "rejected", "cancelled"].includes(action)) {
        await recordCards.decide(
          tx,
          text(form, "id", 36),
          action as "approved" | "rejected" | "cancelled",
          form.get("reason"),
        );
      } else throw new CardError("INPUT", "처리 종류를 확인하세요.");
    });
    revalidatePath("/hris", "layout");
    revalidatePath("/settings/record-cards");
    return { ok: "처리했습니다. 최신 내용을 확인하세요." };
  } catch (error) {
    if (
      error instanceof CardError ||
      error instanceof AuthError ||
      error instanceof SubscriptionError
    )
      return { error: error.message };
    // DB 오류에는 개인정보가 포함될 수 있으므로 원본 오류를 로그에 출력하지 않는다.
    return { error: "처리하지 못했습니다. 입력·권한·키 설정을 확인한 뒤 다시 시도하세요." };
  }
}
