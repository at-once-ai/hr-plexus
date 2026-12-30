"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { submitEvaluation } from "@/modules/ats";
import { INTERVIEW } from "@/modules/ats/client";
import { withSession } from "@/modules/auth";
import { requireSession } from "../../session";
import type { AtsState } from "../ats/actions";
import { atsMessage } from "../ats/view";

export async function submitEvaluationAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  if (data.get("confirmed") !== "on") return { error: "확인란에 체크해 주세요." };
  const session = await requireSession();
  const id = String(data.get("id") ?? "");
  try {
    await withSession(getDb(), session, (tx) =>
      submitEvaluation(tx, id, {
        itemsVersion: Number(data.get("itemsVersion") || Number.NaN),
        scores: Array.from({ length: INTERVIEW.items }, (_, i) => ({
          score: Number(data.get(`score${i}`) || Number.NaN),
          note: String(data.get(`note${i}`) ?? ""),
        })),
        comment: String(data.get("comment") ?? ""),
      }),
    );
  } catch (error) {
    return {
      error: atsMessage(error) ?? "평가를 내지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
    };
  }
  revalidatePath("/", "layout");
  redirect(`/interviews/${encodeURIComponent(id)}?done=1`);
}
