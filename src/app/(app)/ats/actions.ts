"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb, type Tx } from "@/db/client";
import {
  assignInterviewers,
  changeInterviewer,
  confirmChange,
  confirmItems,
  createPosting,
  deleteDraft,
  deleteTemplate,
  endAssignment,
  interviewerDirectory,
  moveApplicants,
  movePosting,
  PlanConfirm,
  type PlanEffect,
  type PostingInput,
  proposeTimes,
  recordDirectNotice,
  type Staff,
  saveNoticeTemplate,
  saveTemplate,
  sendNotices,
  setBrand,
  setCareer,
  setCover,
  setInterviewPlan,
  setLogo,
  setPhotos,
  setPostingInterviewers,
  setRetention,
  setStages,
  undoMove,
  updatePosting,
} from "@/modules/ats";
import {
  ANCHOR_SCORES,
  type ApplicationForm,
  type Criteria,
  FORM_FIELD_KEYS,
  INTERVIEW,
  MAX_QUESTIONS,
  PHOTO,
  SECTION_KEYS,
  STAGE_LIMITS,
} from "@/modules/ats/client";
import { withSession } from "@/modules/auth";
import { requireSession } from "../../session";
import { atsMessage } from "./view";

export type AtsState = {
  message?: string;
  error?: string;
  // 안내 메일을 처리해 고른 사람을 비워야 하는지
  sent?: boolean;
  // 시험 환경에서 메일 대신 여는 지원자 링크
  links?: { name: string; path: string }[];
  // 옮긴 뒤 면접관 배정 결과
  note?: string;
  // 저장하기 전에 확인할, 영향을 받는 평가 수
  ask?: PlanEffect;
};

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
    tagline: text(data, "tagline"),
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
    // 허용된 값인지는 서비스가 확인한다.
    criteria: {
      career: trimmed(data, "criteriaCareer") || null,
      min: trimmed(data, "criteriaMin") ? whole(trimmed(data, "criteriaMin")) : null,
      max: trimmed(data, "criteriaMax") ? whole(trimmed(data, "criteriaMax")) : null,
      degree: trimmed(data, "criteriaDegree") || null,
      expected: data.get("criteriaExpected") === "on",
    } as Criteria,
    sections: SECTION_KEYS.filter((key) => data.get(`section_${key}`) === "on"),
    teamIntro: text(data, "teamIntro"),
    spaceIntro: text(data, "spaceIntro"),
  };
}

async function run<T>(fn: (tx: Tx) => Promise<T>) {
  const session = await requireSession();
  try {
    return { value: await withSession(getDb(), session, fn) };
  } catch (error) {
    return {
      ask: error instanceof PlanConfirm ? error.effect : undefined,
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
      sharedFrom:
        data.get("sharedRefresh") === "on" ? whole(trimmed(data, "brandVersion")) : undefined,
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
      whole(trimmed(data, "brandVersion")),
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
    message: `"${result.value.to}"(으)로 되돌렸습니다.${notified ? " 바뀐 내용을 지원자와 면접관에게 다시 알려 주세요." : ""}${result.value.revived ? " 정해져 있던 면접 시간도 되살아났습니다. 취소됐다고 알렸으면 다시 알리고, 면접 시간 탭에서 겹치는 면접이 없는지 확인해 주세요." : ""}`,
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
  const { count, assigned, interview, lost } = result.value;
  const staff = !interview
    ? ""
    : assigned === count
      ? " 정해 둔 면접관을 배정했습니다."
      : ` ${count > 1 ? `${count - assigned}명은 ` : ""}배정된 면접관이 없습니다. 면접 준비에서 정해 주세요.`;
  const note =
    lost > 0
      ? `${staff} 정해져 있던 면접 시간 ${lost}건이 취소되었습니다. 지원자에게는 알리지 않았으니 직접 알려 주세요. 잘못 옮겼으면 되돌리기를 누르면 시간도 되살아납니다.`
      : staff;
  return {
    message: `${count}명의 단계를 옮겼습니다. 지원자에게는 알리지 않았습니다. 안내 메일 탭에서 보낼 수 있습니다.${note}`,
    note,
  };
}

// 보내기 전 자리를 남기는 일과 결과를 적는 일은 따로 저장한다. 메일을 보내는 동안 DB를 잡아 두지 않는다.
export async function sendNoticesAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const session = await requireSession();
  const targets = data.getAll("applicant").map((value) => {
    const [id, version] = String(value).split(":");
    return { id, version: whole(version ?? "") };
  });
  // 화면에서 본 그 사람의 마지막 안내
  const seen = new Map(data.getAll("seen").map((v) => String(v).split(":") as [string, string]));
  let count: Awaited<ReturnType<typeof sendNotices>>;
  try {
    count = await sendNotices(
      (fn) => withSession(getDb(), session, fn),
      trimmed(data, "postingId"),
      {
        kind: trimmed(data, "kind"),
        targets: targets.map((x) => ({ ...x, seen: seen.get(x.id) ?? "" })),
        subject: text(data, "subject"),
        body: text(data, "body"),
        unconfirmed: data.get("unconfirmed") === "on",
      },
    );
  } catch (error) {
    return {
      error:
        atsMessage(error) ??
        "안내를 끝까지 처리하지 못했습니다. 새로 고쳐 보낸 기록을 먼저 확인해 주세요.",
    };
  }
  revalidatePath("/ats", "layout");
  const done = [
    count.sent > 0 ? `${count.sent}명에게 보냈습니다.` : "",
    count.mocked > 0
      ? `${count.mocked}명을 시험용으로 처리했습니다. 실제 메일은 나가지 않았습니다.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (count.failed + count.unknown === 0) return { message: done, sent: true };
  const wrong = [
    done,
    count.failed > 0
      ? `${count.failed}명에게는 보내지 못했습니다. 그 사람만 다시 보내 주세요.`
      : "",
    count.unknown > 0
      ? `${count.unknown}명은 나갔는지 확인하지 못했습니다. 10분 뒤 보낸 기록을 확인해 주세요.`
      : "",
  ];
  return { error: wrong.filter(Boolean).join(" "), sent: true };
}

export async function directNoticeAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const [id, version, seen] = trimmed(data, "applicant").split(":");
  const result = await run((tx) =>
    recordDirectNotice(tx, trimmed(data, "postingId"), {
      id,
      version: whole(version ?? ""),
      seen: seen ?? "",
      kind: trimmed(data, "kind"),
      memo: text(data, "memo"),
    }),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return { message: "직접 알렸음으로 기록했습니다.", sent: true };
}

export async function noticeTemplateAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) =>
    saveNoticeTemplate(tx, trimmed(data, "kind"), {
      subject: text(data, "subject"),
      body: text(data, "body"),
      version: whole(trimmed(data, "version")),
    }),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return { message: "저장했습니다. 다음에 보내는 안내부터 이 글로 시작합니다." };
}

export async function interviewPlanAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const postingId = trimmed(data, "postingId");
  // 확인 창의 단추가 "지워질 평가 수,남을 평가 수"를 보낸다.
  const [drafts, submitted] = (trimmed(data, "agreed") || "0,0")
    .split(",")
    .map((x) => whole(x) || 0);
  const input = {
    items: Array.from({ length: INTERVIEW.items }, (_, i) => ({
      name: text(data, `item${i}`),
      guide: text(data, `guide${i}`),
      questions: Array.from({ length: INTERVIEW.questions }, (_, n) =>
        text(data, `question${i}_${n}`),
      ),
      anchors: ANCHOR_SCORES.map((_, n) => text(data, `anchor${i}_${n}`)),
      skip: trimmed(data, `skip${i}`).split(",").filter(Boolean).map(whole),
    })),
  };
  const result = await run((tx) =>
    setInterviewPlan(tx, postingId, whole(trimmed(data, "version")), input, { drafts, submitted }),
  );
  if (result.ask) return { ask: result.ask };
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
  return {
    message: `"${name}" 평가표를 ${replaced ? "바꿨습니다" : "저장했습니다"}. 다음 공고에서 가져올 수 있습니다.`,
  };
}

export async function deleteTemplateAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) => deleteTemplate(tx, trimmed(data, "id")));
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return { message: "저장한 평가표를 지웠습니다." };
}

const ids = (data: FormData, key: string) => data.getAll(key).map(String);

// 면접관을 고르는 창이 열릴 때 부른다. 볼 수 없는 사람에게는 빈 목록이다.
export async function staffListAction(): Promise<{ staff: Staff[] } | { error: string }> {
  const result = await run((tx) => interviewerDirectory(tx));
  if (result.error !== undefined) return { error: result.error };
  if (result.value.length === 0) return { error: "직원 목록을 볼 수 없습니다." };
  return { staff: result.value };
}

export async function staffAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) =>
    setPostingInterviewers(tx, trimmed(data, "postingId"), {
      rounds: [trimmed(data, "round"), ...ids(data, "alsoRound")].map(whole),
      before: ids(data, "before"),
      after: ids(data, "userId"),
    }),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/", "layout");
  return {
    message:
      result.value.count > 0
        ? "저장했습니다. 앞으로 오는 지원자에게 자동으로 배정됩니다."
        : "저장했습니다. 앞으로 오는 지원자에게는 배정되지 않습니다.",
  };
}

export async function assignInterviewersAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) =>
    assignInterviewers(tx, trimmed(data, "postingId"), {
      round: whole(trimmed(data, "round")),
      userIds: ids(data, "userId"),
      applicationIds: ids(data, "applicationId"),
    }),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/", "layout");
  return { message: `지원자 ${result.value.people}명에게 면접관을 배정했습니다.` };
}

export async function changeInterviewerAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) =>
    changeInterviewer(tx, trimmed(data, "assignmentId"), {
      kind: trimmed(data, "kind"),
      to: trimmed(data, "userId"),
      reason: text(data, "reason"),
    }),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/", "layout");
  const { kind } = result.value;
  if (kind === "schedule") {
    return { message: "HR에게 일정 조율을 부탁했습니다. 면접관은 그대로 맡고 있습니다." };
  }
  // 넘긴 면접관은 이 지원서를 더 볼 수 없어 목록으로 보낸다.
  if (data.get("mine") === "on") redirect(`/interviews?done=${kind}`);
  return { message: "이 지원자의 면접관을 바꿨습니다." };
}

export async function confirmChangeAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) =>
    trimmed(data, "id")
      ? confirmChange(tx, trimmed(data, "postingId"), trimmed(data, "id"))
      : confirmItems(tx, trimmed(data, "postingId"), whole(trimmed(data, "itemsVersion"))),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/", "layout");
  return { message: "확인했습니다." };
}

export async function endAssignmentAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) =>
    endAssignment(tx, trimmed(data, "postingId"), trimmed(data, "assignmentId")),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return { message: "배정을 끝냈습니다. 이 면접관은 더 이상 지원서를 볼 수 없습니다." };
}

export async function coverAction(id: string, version: number, preset: number): Promise<AtsState> {
  const result = await run((tx) => setCover(tx, String(id), Number(version), { preset }));
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return {};
}

export async function photosAction(
  id: string,
  version: number,
  list: { id: string; caption: string }[],
): Promise<AtsState> {
  if (
    !Array.isArray(list) ||
    list.length > PHOTO.count ||
    list.some((p) => typeof p?.id !== "string" || typeof p.caption !== "string")
  ) {
    return { error: "사진 목록을 다시 확인해 주세요." };
  }
  const photos = list.map(({ id, caption }) => ({ id, caption }));
  const result = await run((tx) => setPhotos(tx, String(id), Number(version), photos));
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return {};
}

// 화면이 JSON으로 보낸다. 모양은 서비스가 확인한다.
function parsed(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export async function brandAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) =>
    setBrand(tx, {
      color: text(data, "color"),
      intro: text(data, "intro"),
      benefits: parsed(text(data, "benefits")),
      version: whole(trimmed(data, "version")),
    }),
  );
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return {
    message:
      "저장했습니다. 색은 모든 공고에 바로 보이고, 회사 소개와 복지는 앞으로 게시하는 공고부터 보입니다.",
  };
}

export async function removeLogoAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const result = await run((tx) => setLogo(tx, whole(trimmed(data, "version")), null));
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/ats", "layout");
  return { message: "로고를 지웠습니다." };
}

export async function proposeTimesAction(_prev: AtsState, data: FormData): Promise<AtsState> {
  const session = await requireSession();
  let count: Awaited<ReturnType<typeof proposeTimes>>;
  try {
    count = await proposeTimes(
      (fn) => withSession(getDb(), session, fn),
      trimmed(data, "postingId"),
      {
        round: whole(trimmed(data, "round")),
        targets: data.getAll("target").map((value) => {
          const [id, version, seen, status] = String(value).split(":");
          return { id, version: whole(version ?? ""), seen: seen ?? "", status: status ?? "" };
        }),
        minutes: whole(trimmed(data, "minutes")),
        starts: data.getAll("start").map(String),
        replyDays: whole(trimmed(data, "replyDays")),
        place: text(data, "place"),
        message: text(data, "message"),
        outside: data.getAll("outside").slice(0, 20).map(String),
        unconfirmed: data.get("unconfirmed") === "on",
      },
    );
  } catch (error) {
    return {
      error:
        atsMessage(error) ??
        "제안을 끝까지 처리하지 못했습니다. 새로 고쳐 지금 상태를 먼저 확인해 주세요.",
    };
  }
  revalidatePath("/ats", "layout");
  const done = [
    count.sent > 0 ? `${count.sent}명에게 보냈습니다.` : "",
    count.mocked > 0
      ? `${count.mocked}명을 시험용으로 처리했습니다. 실제 메일은 나가지 않았습니다.`
      : "",
    count.failed > 0 ? `${count.failed}명에게는 보내지 못했습니다. 다시 제안해 주세요.` : "",
    count.lost.length > 0
      ? `${count.lost.join(", ")} 지원자는 앞서 정한 시간이 이미 취소되었으니 직접 연락해 주세요.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return count.failed > 0
    ? { error: done, sent: true, links: count.links }
    : { message: done, sent: true, links: count.links };
}
