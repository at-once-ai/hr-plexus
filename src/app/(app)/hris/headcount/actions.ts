"use server";

import { revalidatePath } from "next/cache";
import { getDb, type Tx } from "@/db/client";
import { AccessDeniedError, withSession } from "@/modules/auth";
import {
  cancelHeadcountPlan,
  createHeadcountPlan,
  HrisJobsError,
  updateHeadcountPlan,
} from "@/modules/hris";
import { requireSession } from "../../../session";

export type HeadcountActionState = { message?: string; error?: string };

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "").trim();

// 빈칸이 0명으로 저장되지 않도록 숫자만 받는다.
const whole = (value: string) => (/^\d{1,9}$/.test(value) ? Number(value) : Number.NaN);

const fields = (formData: FormData) => ({
  startDate: text(formData, "startDate"),
  endDate: text(formData, "endDate"),
  planned: whole(text(formData, "planned")),
  note: text(formData, "note"),
});

async function run(message: string, fn: (tx: Tx) => Promise<unknown>) {
  const session = await requireSession();
  try {
    await withSession(getDb(), session, fn);
  } catch (error) {
    if (error instanceof HrisJobsError || error instanceof AccessDeniedError)
      return { error: error.message };
    return { error: "요청을 처리하지 못했습니다. 입력값과 권한을 확인해 주세요." };
  }
  revalidatePath("/hris/headcount");
  return { message };
}

export async function createPlanAction(
  _prev: HeadcountActionState,
  formData: FormData,
): Promise<HeadcountActionState> {
  return run("정원 계획을 등록했습니다.", (tx) =>
    createHeadcountPlan(tx, {
      orgId: text(formData, "orgId"),
      jobCodeId: text(formData, "jobCodeId") || null,
      ...fields(formData),
    }),
  );
}

export async function updatePlanAction(
  _prev: HeadcountActionState,
  formData: FormData,
): Promise<HeadcountActionState> {
  return run("정원 계획을 수정했습니다.", (tx) =>
    updateHeadcountPlan(tx, text(formData, "planId"), {
      ...fields(formData),
      version: whole(text(formData, "version")),
    }),
  );
}

export async function cancelPlanAction(
  _prev: HeadcountActionState,
  formData: FormData,
): Promise<HeadcountActionState> {
  return run("정원 계획을 취소했습니다.", (tx) =>
    cancelHeadcountPlan(tx, text(formData, "planId"), whole(text(formData, "version"))),
  );
}
