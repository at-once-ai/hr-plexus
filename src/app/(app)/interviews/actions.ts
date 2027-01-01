"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { AtsError, openEvaluation, saveDraft, saveHours, submitEvaluation } from "@/modules/ats";
import { INTERVIEW } from "@/modules/ats/client";
import { withSession } from "@/modules/auth";
import { requireSession } from "../../session";
import type { AtsState } from "../ats/actions";
import { atsMessage } from "../ats/view";
import { formatAt, loadShell } from "../shell";

const evaluation = (data: FormData) => ({
  itemsVersion: Number(data.get("itemsVersion") || Number.NaN),
  scores: Array.from({ length: INTERVIEW.items }, (_, i) => ({
    score: Number(data.get(`score${i}`) || Number.NaN),
    note: String(data.get(`note${i}`) ?? ""),
  })),
  comment: String(data.get("comment") ?? ""),
});

type Draft = Omit<Awaited<ReturnType<typeof openEvaluation>>, "savedAt"> & { savedAt: string };

// 화면이 뜰 때마다 최신 내용을 받는다. 브라우저가 기억한 옛 화면으로 돌아와도 쓰던 글이 보인다.
export async function openEvaluationAction(
  id: string,
): Promise<{ draft: Draft; error?: undefined } | { error: string }> {
  const session = await requireSession();
  try {
    const { savedAt, ...draft } = await withSession(getDb(), session, (tx) =>
      openEvaluation(tx, String(id)),
    );
    const { timezone } = await loadShell();
    return {
      draft: { ...draft, savedAt: savedAt ? formatAt(savedAt, timezone).slice(0, 16) : "" },
    };
  } catch (error) {
    return { error: atsMessage(error) ?? "쓰던 평가를 불러오지 못했습니다." };
  }
}

// 쓰는 동안 화면이 스스로 부른다. stop이면 다시 보내도 저장되지 않는다.
export async function saveDraftAction(
  data: FormData,
): Promise<{ version: number; error?: undefined } | { error: string; stop: boolean }> {
  const session = await requireSession();
  try {
    const { version } = await withSession(getDb(), session, (tx) =>
      saveDraft(tx, String(data.get("id") ?? ""), {
        version: Number(data.get("version") || Number.NaN),
        writer: String(data.get("writer") ?? ""),
        ...evaluation(data),
      }),
    );
    return { version };
  } catch (error) {
    const message = atsMessage(error);
    return {
      error: message ?? "임시 저장하지 못했습니다. 잠시 뒤 다시 저장합니다.",
      // 적은 글이 잘못된 경우는 고치면 다시 저장할 수 있다.
      stop: message !== null && !(error instanceof AtsError && error.code === "INVALID_INPUT"),
    };
  }
}

// 성공하면 화면이 완료 안내로 옮긴다. 여기서 redirect하면 연결 오류와 구분하기 어렵다.
export async function submitEvaluationAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  if (data.get("confirmed") !== "on") return { error: "확인란에 체크해 주세요." };
  const session = await requireSession();
  const id = String(data.get("id") ?? "");
  try {
    await withSession(getDb(), session, (tx) => submitEvaluation(tx, id, evaluation(data)));
  } catch (error) {
    return {
      error: atsMessage(error) ?? "평가를 내지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
    };
  }
  revalidatePath("/", "layout");
  return { message: "평가를 냈습니다." };
}

export async function saveHoursAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const session = await requireSession();
  try {
    const { count } = await withSession(getDb(), session, (tx) =>
      saveHours(tx, {
        week: String(data.get("week") ?? ""),
        hours: data.getAll("hour").slice(0, 400).map(String),
      }),
    );
    revalidatePath("/interviews", "layout");
    return { message: `저장했습니다. 이 주에 가능한 시간은 ${count / 2}시간입니다.` };
  } catch (error) {
    return { error: atsMessage(error) ?? "저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요." };
  }
}
