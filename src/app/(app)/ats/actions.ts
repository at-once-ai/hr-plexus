"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb, type Tx } from "@/db/client";
import {
  assignInterviewer,
  createPosting,
  deleteDraft,
  deleteTemplate,
  endAssignment,
  moveApplicants,
  movePosting,
  type PostingInput,
  saveTemplate,
  setCareer,
  setInterviewPlan,
  setRetention,
  setStages,
  undoMove,
  updatePosting,
} from "@/modules/ats";
import {
  ANCHOR_SCORES,
  type ApplicationForm,
  FORM_FIELD_KEYS,
  INTERVIEW,
  MAX_QUESTIONS,
  STAGE_LIMITS,
} from "@/modules/ats/client";
import { withSession } from "@/modules/auth";
import { requireSession } from "../../session";
import { atsMessage } from "./view";

export type AtsState = { message?: string; error?: string };

const text = (data: FormData, key: string) => String(data.get(key) ?? "");
const trimmed = (data: FormData, key: string) => text(data, key).trim();
const lines = (data: FormData, key: string) => text(data, key).split(/\r\n?|\n/);
// 빈칸이 0으로 바뀌지 않도록 숫자만 받는다.
const whole = (value: string) => (/^\d{1,9}$/.test(value) ? Number(value) : Number.NaN);

function posting(data: FormData): PostingInput {
  const questions = Array.from({ length: MAX_QUESTIONS }, (_, i) => ({
    label: text(data, `question${i}`),
    long: data.get(`questionLong${i}`) === "on",
    required: data.get(`questionRequired${i}`) === "on",
  }));
  return {
    orgId: trimmed(data, "orgId"),
    jobCodeId: trimmed(data, "jobCodeId") || null,
    title: text(data, "title"),
    // 허용된 값인지는 서비스가 확인한다.
    employmentType: trimmed(data, "employmentType") as PostingInput["employmentType"],
    headcount: whole(trimmed(data, "headcount")),
    workLocation: text(data, "workLocation"),
    summary: text(data, "summary"),
    responsibilities: lines(data, "responsibilities"),
    requirements: lines(data, "requirements"),
    preferred: lines(data, "preferred"),
    conditions: text(data, "conditions"),
    process: text(data, "process"),
    closesOn: trimmed(data, "closesOn") || null,
    form: {
      ...Object.fromEntries(FORM_FIELD_KEYS.map((key) => [key, trimmed(data, key)])),
      questions,
    } as ApplicationForm,
  };
}

async function run<T>(fn: (tx: Tx) => Promise<T>) {
  const session = await requireSession();
  try {
    return { value: await withSession(getDb(), session, fn) };
  } catch (error) {
    return {
      error:
        atsMessage(error) ?? "요청을 처리하지 못했습니다. 입력값을 확인하고 다시 시도해 주세요.",
    };
  }
}

export async function savePostingAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const id = trimmed(data, "id");
  const input = posting(data);
  const result = await run(async (tx) => {
    if (!id) {
      const made = await createPosting(tx, { ...input, planId: trimmed(data, "planId") || null });
      return { id: made.id, done: made.planDropped ? "unlinked" : "saved" };
    }
    await updatePosting(tx, id, whole(trimmed(data, "version")), {
      ...input,
      reason: text(data, "reason"),
      fairChange: data.get("fairChange") === "on",
    });
    return { id, done: "saved" };
  });
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  redirect(`/ats/${result.value.id}?done=${result.value.done}`);
}

export async function movePostingAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const step = trimmed(data, "step");
  if (step !== "publish" && step !== "close" && step !== "end") {
    return { error: "처리할 일을 다시 선택해 주세요." };
  }
  if (data.get("confirmed") !== "on") return { error: "확인란에 체크해 주세요." };
  const id = trimmed(data, "id");
  const result = await run((tx) =>
    movePosting(
      tx,
      id,
      whole(trimmed(data, "version")),
      step,
      whole(trimmed(data, "retentionDays")),
    ),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  redirect(`/ats/${id}?done=${step}`);
}

export async function deleteDraftAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  if (data.get("confirmed") !== "on") return { error: "확인란에 체크해 주세요." };
  const result = await run((tx) =>
    deleteDraft(tx, trimmed(data, "id"), whole(trimmed(data, "version"))),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  redirect("/ats?done=deleted");
}

export async function retentionAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) =>
    setRetention(tx, whole(trimmed(data, "days")), whole(trimmed(data, "version"))),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return { message: "보관 기간을 바꿨습니다. 앞으로 게시하는 공고부터 적용됩니다." };
}

export async function careerAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const open = data.get("open") === "on";
  const result = await run((tx) =>
    setCareer(tx, {
      slug: text(data, "slug"),
      open,
      version: whole(trimmed(data, "version")),
      confirmed: data.get("confirmed") === "on",
    }),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return {
    message: open ? "채용 페이지를 열었습니다." : "저장했습니다. 채용 페이지는 닫혀 있습니다.",
  };
}

// "안내가 나갔나요?"의 답. 고르지 않았으면 null이다.
const answer = (data: FormData) => {
  const value = trimmed(data, "notified");
  return value === "yes" ? true : value === "no" ? false : null;
};

export async function undoMoveAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const notified = answer(data);
  const result = await run((tx) =>
    undoMove(
      tx,
      trimmed(data, "postingId"),
      { id: trimmed(data, "applicant"), version: whole(trimmed(data, "version")) },
      notified,
      text(data, "reason"),
    ),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return {
    message: `"${result.value.to}"(으)로 되돌렸습니다.${notified ? " 바뀐 내용을 지원자와 면접관에게 다시 알려 주세요." : ""}`,
  };
}

export async function stagesAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const names = data.getAll("stageName").slice(0, STAGE_LIMITS.count + 1);
  const ids = data.getAll("stageId");
  const kinds = data.getAll("stageKind");
  const result = await run((tx) =>
    setStages(
      tx,
      trimmed(data, "postingId"),
      whole(trimmed(data, "version")),
      names.map((name, i) => ({
        id: String(ids[i] ?? ""),
        name: String(name),
        kind: String(kinds[i] ?? ""),
      })),
    ),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return {
    message: `전형 단계를 저장했습니다.${result.value.published ? " 이미 지원한 사람에게 바뀐 전형을 알려 주세요." : ""}`,
  };
}

export async function moveApplicantsAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  // 고른 지원자는 "지원서:단계 버전"으로 온다.
  const targets = data.getAll("applicant").map((value) => {
    const [id, version] = String(value).split(":");
    return { id, version: whole(version ?? "") };
  });
  const result = await run((tx) =>
    moveApplicants(
      tx,
      trimmed(data, "postingId"),
      targets,
      trimmed(data, "stage"),
      text(data, "reason"),
      answer(data),
    ),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return { message: `${result.value}명의 단계를 옮겼습니다. 지원자에게는 알리지 않았습니다.` };
}

export async function interviewPlanAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const postingId = trimmed(data, "postingId");
  const result = await run((tx) =>
    setInterviewPlan(tx, postingId, whole(trimmed(data, "version")), {
      items: Array.from({ length: INTERVIEW.items }, (_, i) => ({
        name: text(data, `item${i}`),
        guide: text(data, `guide${i}`),
        questions: Array.from({ length: INTERVIEW.questions }, (_, n) =>
          text(data, `question${i}_${n}`),
        ),
        anchors: ANCHOR_SCORES.map((_, n) => text(data, `anchor${i}_${n}`)),
        skip: trimmed(data, `skip${i}`).split(",").filter(Boolean).map(whole),
      })),
    }),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  // 주소에 남은 서식을 지운다. 새로 고쳐도 저장한 내용이 보이게 한다.
  if (data.get("fromTemplate") === "on") {
    redirect(`/ats/${encodeURIComponent(postingId)}/interview?done=plan`);
  }
  return { message: "평가 항목을 저장했습니다." };
}

export async function saveTemplateAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) =>
    saveTemplate(tx, trimmed(data, "postingId"), {
      planVersion: whole(trimmed(data, "planVersion")),
      name: text(data, "name"),
      overwrite: data.get("overwrite") === "on",
    }),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  const { name, replaced } = result.value;
  return { message: `"${name}" 서식을 ${replaced ? "바꿨습니다" : "저장했습니다"}.` };
}

export async function deleteTemplateAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) => deleteTemplate(tx, trimmed(data, "id")));
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return { message: "서식을 지웠습니다." };
}

export async function assignInterviewerAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  // 고르지 않은 것과 "모두"를 구분한다. 빈 값을 모두로 보면 엉뚱한 지원서가 열린다.
  const target = trimmed(data, "applicationId");
  if (!target) return { error: "면접관을 배정할 지원자를 골라 주세요." };
  const applicationId = target === "all" ? undefined : target;
  const result = await run((tx) =>
    assignInterviewer(tx, trimmed(data, "postingId"), {
      planVersion: whole(trimmed(data, "planVersion")),
      round: whole(trimmed(data, "round")),
      person: text(data, "person"),
      applicationId,
    }),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  const { name, count } = result.value;
  return {
    message: applicationId
      ? `${name}님을 면접관으로 배정했습니다.`
      : `${name}님을 지원자 ${count}명의 면접관으로 배정했습니다.`,
  };
}

export async function endAssignmentAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) =>
    endAssignment(tx, trimmed(data, "postingId"), trimmed(data, "assignmentId")),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return { message: "배정을 끝냈습니다. 이 면접관은 더 이상 지원서를 볼 수 없습니다." };
}
