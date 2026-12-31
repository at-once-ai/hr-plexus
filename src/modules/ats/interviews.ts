// 2-3c-2 면접 기준·면접관 배정·평가(PRD 5.2 R3·R5·R9, 계획서 V1~V9).
// 배정은 그 공고를 맡은 HR만, 평가는 배정된 본인만 한다. DB(0065)가 이 규칙을 다시 막는다.
// 다음 둘은 DB가 아니라 여기에서만 지킨다: 면접관에게 연락처를 빼는 것(암호문 한 덩어리라 DB가 나눌 수 없다),
// 면접관을 겸한 HR에게 자기 평가 전까지 다른 평가를 감추는 것.
import { and, asc, count, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { AccessDeniedError, recordAudit } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { isSubscribed, requireSubscribed } from "@/modules/subscription";
import {
  keysOrRefuse,
  open,
  openFiles,
  reviewPosting,
  submittedCount,
  waitingCount,
} from "./applicants";
import type { Answers } from "./applications";
import { sealJson } from "./crypto";
import {
  ANCHOR_SCORES,
  type ApplicationForm,
  INTERVIEW,
  type InterviewItem,
  interviewsOf,
  roundItems,
  SCORES,
  SUBMITTED,
} from "./labels";
import {
  atsApplications,
  atsEvaluationDrafts,
  atsEvaluations,
  atsEvaluationTemplates,
  atsInterviewAssignments,
  atsInterviewPlans,
} from "./schema";
import { AtsError, atsAccess, clean, invalid, requireRead, UUID_RE } from "./service";
import { readStages } from "./stages";
import { blockedQuestion } from "./wording";

type Score = { score: number; note: string };
type Evaluation = { scores: Score[]; comment: string };
// 쓰던 평가. 점수를 아직 고르지 않았으면 null이고, 항목이 바뀌어도 알아볼 수 있게 이름을 함께 둔다.
type Draft = {
  items: { name: string; score: number | null; note: string }[];
  comment: string;
  // 항목이 바뀌어 옮길 곳이 없는 근거. 평가를 낼 때까지 남긴다.
  left: Note[];
};
type Note = { name: string; note: string };

const gone = () =>
  new AtsError(
    "NOT_FOUND",
    "배정된 지원자를 찾을 수 없습니다. 배정이 끝났거나 지금 재직 중이 아니면 볼 수 없습니다.",
  );
const locked = () =>
  new AtsError("CONFLICT", "이 공고에 평가가 나와서 평가 항목을 바꿀 수 없습니다.");
const itemsChanged = () =>
  new AtsError(
    "CONFLICT",
    "쓰는 사이 평가 항목이 바뀌었습니다. 새로 고치면 마지막으로 임시 저장한 근거를 옮겨 둡니다. 그 뒤에 쓴 내용은 따로 옮겨 둔 다음 새로 고쳐 주세요.",
  );
type DbError = { code?: string; constraint?: string };
const dbError = (error: unknown) => {
  const e = error as DbError & { cause?: DbError };
  return e.cause?.code ? e.cause : e;
};
const codeOf = (error: unknown) => String(dbError(error).code);

const interviewStages = async (tx: Tx, postingId: string) =>
  interviewsOf((await readStages(tx, postingId)).stages);

// ---- 평가 항목(V2, V3) ----

async function readPlan(tx: Tx, postingId: string) {
  const [plan] = await tx
    .select()
    .from(atsInterviewPlans)
    .where(eq(atsInterviewPlans.postingId, postingId));
  return plan ?? null;
}

// 배정 현황표(W4): 면접 단계 지원자와 면접마다의 면접관. 점수는 싣지 않고 냈는지만 보인다.
async function assignmentStatus(tx: Tx, postingId: string) {
  const people = await tx
    .select({
      id: atsApplications.id,
      sealed: atsApplications.sealed,
      round: atsApplications.interviewRound,
      receivedAt: atsApplications.receivedAt,
    })
    .from(atsApplications)
    .where(and(eq(atsApplications.postingId, postingId), isNotNull(atsApplications.interviewRound)))
    // 면접관이 없는 사람, 평가를 기다리는 사람 순서로 위에 둔다.
    .orderBy(
      sql`case when ${waitingCount} + ${submittedCount} = 0 then 0 when ${waitingCount} > 0 then 1 else 2 end`,
      asc(atsApplications.receivedAt),
      asc(atsApplications.id),
    )
    .limit(INTERVIEW.status);
  if (people.length === 0) return [];
  const { rows } = await tx.execute<{
    application_id: string;
    id: string;
    round: number;
    name: string | null;
    ended: boolean;
    available: boolean;
    submitted: boolean;
  }>(sql`select a.id as application_id, i.assignment_id as id, i.round, i.name, i.available,
      i.ended_at is not null as ended,
      e.assignment_id is not null as submitted
    from ats_applications a cross join lateral public.app_ats_interviewers(a.id) i
    left join ats_evaluations e on e.assignment_id = i.assignment_id
    where a.id in ${people.map((p) => p.id)} and (i.ended_at is null or e.assignment_id is not null)
    order by i.round, i.assigned_at, i.assignment_id`);
  const keys = keysOrRefuse();
  const tenant = (await getTenant(tx)).id;
  return people.map((p) => ({
    id: p.id,
    round: p.round as number,
    name: open<Answers>(p.sealed, tenant, [p.id, "application"], keys).name,
    receivedAt: p.receivedAt,
    interviewers: rows
      .filter((r) => r.application_id === p.id)
      .map((r) => ({
        id: r.id,
        round: r.round,
        name: r.name ?? "이름 없음",
        ended: r.ended,
        submitted: r.submitted,
        away: !r.submitted && !r.available,
      })),
  }));
}

export async function interviewPlan(tx: Tx, postingId: string) {
  const posting = await reviewPosting(tx, postingId, "ats.interview.plan");
  const plan = await readPlan(tx, posting.id);
  const [evaluated] = await tx
    .select({ id: atsEvaluations.assignmentId })
    .from(atsEvaluations)
    .where(eq(atsEvaluations.postingId, posting.id))
    .limit(1);
  const here = await tx
    .select({ round: atsApplications.interviewRound, n: sql<number>`count(*)::int` })
    .from(atsApplications)
    .where(
      and(eq(atsApplications.postingId, posting.id), isNotNull(atsApplications.interviewRound)),
    )
    .groupBy(atsApplications.interviewRound);
  return {
    posting: { id: posting.id, title: posting.title },
    interviews: (await interviewStages(tx, posting.id)).map((x) => ({
      ...x,
      count: here.find((h) => h.round === x.round)?.n ?? 0,
    })),
    items: plan?.items ?? [],
    version: plan?.version ?? 0,
    // 평가가 나오면 잠긴다(V3).
    locked: evaluated !== undefined,
    interviewing: here.reduce((sum, h) => sum + h.n, 0),
    people: await assignmentStatus(tx, posting.id),
  };
}

export async function setInterviewPlan(
  tx: Tx,
  postingId: string,
  version: number,
  input: { items: InterviewItem[] },
) {
  const posting = await reviewPosting(tx, postingId, "ats.interview.plan");
  const interviews = await interviewStages(tx, posting.id);
  if (interviews.length === 0) {
    throw invalid("이 공고에 면접 단계가 없습니다. 전형 단계에서 면접을 먼저 더해 주세요.");
  }
  const items = input.items.flatMap((item) => {
    const name = clean(item.name, "평가 항목", INTERVIEW.itemName);
    const guide = clean(item.guide, "항목 설명", INTERVIEW.guide);
    const questions = [
      ...new Set((item.questions ?? []).map((q) => clean(q, "면접 질문", INTERVIEW.question))),
    ].filter(Boolean);
    const anchors = ANCHOR_SCORES.map((n, i) =>
      clean(item.anchors?.[i] ?? "", `${n}점 기준`, INTERVIEW.anchor),
    );
    if (!name) {
      if (guide || questions.length > 0 || anchors.some(Boolean)) {
        throw invalid("이름이 없는 평가 항목이 있습니다. 항목 이름을 적어 주세요.");
      }
      return [];
    }
    if (questions.length > INTERVIEW.questions) {
      throw invalid(`"${name}" 항목의 질문은 ${INTERVIEW.questions}개까지 적을 수 있습니다.`);
    }
    for (const text of [name, guide, ...questions, ...anchors]) {
      const blocked = blockedQuestion(text);
      if (blocked) {
        throw invalid(
          `"${name}" 항목은 만들 수 없습니다. "${blocked.found}" 표현이 채용에서 평가하지 않는 정보(${blocked.label})에 해당합니다.`,
        );
      }
    }
    const skip = interviews.map((x) => x.round).filter((round) => item.skip?.includes(round));
    if (skip.length === interviews.length) {
      throw invalid(`"${name}" 항목을 쓸 면접을 하나 이상 골라 주세요.`);
    }
    // 적지 않은 값은 넣지 않는다. 항목이 그대로면 쓰던 평가도 그대로 받는다.
    return [
      {
        name,
        guide,
        ...(questions.length > 0 ? { questions } : {}),
        ...(anchors.some(Boolean) ? { anchors } : {}),
        ...(skip.length > 0 ? { skip } : {}),
      },
    ];
  });
  if (items.length === 0) throw invalid("평가 항목을 하나 이상 적어 주세요.");
  if (items.length > INTERVIEW.items) {
    throw invalid(`평가 항목은 ${INTERVIEW.items}개까지 만들 수 있습니다.`);
  }
  if (new Set(items.map((i) => i.name)).size !== items.length) {
    throw invalid("평가 항목 이름이 서로 달라야 합니다.");
  }
  const bare = interviews.find((x) => roundItems(items, x.round).length === 0);
  if (bare) throw invalid(`"${bare.name}"에서 쓸 평가 항목을 하나 이상 골라 주세요.`);
  const set = { items };
  let saved: { version: number }[];
  try {
    saved =
      version === 0
        ? await tx
            .insert(atsInterviewPlans)
            .values({ postingId: posting.id, ...set })
            .onConflictDoNothing()
            .returning({ version: atsInterviewPlans.version })
        : await tx
            .update(atsInterviewPlans)
            .set({ ...set, version: version + 1 })
            .where(
              and(
                eq(atsInterviewPlans.postingId, posting.id),
                eq(atsInterviewPlans.version, version),
              ),
            )
            .returning({ version: atsInterviewPlans.version });
  } catch (error) {
    if (codeOf(error) !== "23514") throw error;
    throw locked();
  }
  if (saved.length === 0) {
    throw new AtsError(
      "CONFLICT",
      "그사이 다른 사람이 평가 항목을 바꿨습니다. 새로 고쳐 확인한 뒤 다시 시도해 주세요.",
    );
  }
  await recordAudit(tx, {
    action: "ats.interview.plan",
    targetType: "ats_posting",
    targetId: posting.id,
    detail: { version: saved[0].version, items: items.length },
  });
}

// ---- 평가표 서식(W11) ----

async function requireTemplates(tx: Tx, action: string) {
  await requireRead(tx);
  const access = await atsAccess(tx);
  if (!access.canWrite) {
    throw new AccessDeniedError("평가표 서식은 HR 담당자만 쓸 수 있습니다.", { action });
  }
  return access;
}

export async function listTemplates(tx: Tx) {
  const access = await requireTemplates(tx, "ats.template.view");
  const rows = await tx
    .select({
      id: atsEvaluationTemplates.id,
      name: atsEvaluationTemplates.name,
      rounds: atsEvaluationTemplates.rounds,
      items: atsEvaluationTemplates.items,
      updatedAt: atsEvaluationTemplates.updatedAt,
      mine: sql<boolean>`${atsEvaluationTemplates.createdBy} is not distinct from public.app_user_id()`,
    })
    .from(atsEvaluationTemplates)
    .orderBy(asc(atsEvaluationTemplates.name));
  // 고치고 지우는 일은 만든 사람과 전사 HR만 한다. DB가 다시 막는다.
  return rows.map(({ mine, ...row }) => ({ ...row, canEdit: mine || access.canSetRetention }));
}

// 그 공고에 저장된 평가표를 서식으로 남긴다.
export async function saveTemplate(
  tx: Tx,
  postingId: string,
  input: { planVersion: number; name: string; overwrite: boolean },
) {
  const posting = await reviewPosting(tx, postingId, "ats.template.save");
  const plan = await readPlan(tx, posting.id);
  if (!plan) throw invalid("평가 항목을 먼저 저장해 주세요.");
  if (plan.version !== input.planVersion) {
    throw new AtsError(
      "CONFLICT",
      "그사이 평가 항목이 바뀌었습니다. 새로 고쳐 확인한 뒤 다시 저장해 주세요.",
    );
  }
  const name = clean(input.name, "서식 이름", INTERVIEW.templateName);
  if (!name) throw invalid("서식 이름을 적어 주세요.");
  const interviews = await interviewStages(tx, posting.id);
  if (interviews.length === 0) throw invalid("이 공고에 면접 단계가 없습니다.");
  // 다른 공고에서 쓸 수 있게 면접 번호를 몇 번째 면접인지로 바꾼다.
  const content = {
    rounds: interviews.map((x) => x.name),
    items: plan.items.map(({ skip, ...item }) => {
      const places = interviews.flatMap((x, i) => (skip?.includes(x.round) ? [i + 1] : []));
      return places.length > 0 ? { ...item, skip: places } : item;
    }),
  };
  const [same] = await tx
    .select({ id: atsEvaluationTemplates.id })
    .from(atsEvaluationTemplates)
    .where(eq(atsEvaluationTemplates.name, name));
  let id: string | undefined;
  if (same) {
    if (!input.overwrite) {
      throw new AtsError(
        "CONFLICT",
        `"${name}" 서식이 이미 있습니다. 바꾸려면 "같은 이름의 서식 바꾸기"에 체크해 주세요.`,
      );
    }
    const [saved] = await tx
      .update(atsEvaluationTemplates)
      .set(content)
      .where(eq(atsEvaluationTemplates.id, same.id))
      .returning({ id: atsEvaluationTemplates.id });
    if (!saved) {
      throw new AtsError(
        "CONFLICT",
        `"${name}" 서식은 만든 사람과 전사 HR만 바꿀 수 있습니다. 다른 이름으로 저장해 주세요.`,
      );
    }
    id = saved.id;
  } else {
    const [{ n }] = await tx.select({ n: count() }).from(atsEvaluationTemplates);
    if (n >= INTERVIEW.templates) {
      throw invalid(
        `서식은 ${INTERVIEW.templates}개까지 저장할 수 있습니다. 채용 설정에서 쓰지 않는 서식을 지워 주세요.`,
      );
    }
    const [saved] = await tx
      .insert(atsEvaluationTemplates)
      .values({ name, ...content })
      .onConflictDoNothing()
      .returning({ id: atsEvaluationTemplates.id });
    if (!saved) {
      throw new AtsError("CONFLICT", `그사이 "${name}" 서식이 생겼습니다. 다시 시도해 주세요.`);
    }
    id = saved.id;
  }
  await recordAudit(tx, {
    action: "ats.template.save",
    targetType: "ats_evaluation_template",
    targetId: id,
    detail: { postingId: posting.id, items: plan.items.length, overwrite: same !== undefined },
  });
  return { name, replaced: same !== undefined };
}

export async function deleteTemplate(tx: Tx, id: string) {
  await requireTemplates(tx, "ats.template.delete");
  const [row] = UUID_RE.test(id)
    ? await tx
        .delete(atsEvaluationTemplates)
        .where(eq(atsEvaluationTemplates.id, id))
        .returning({ name: atsEvaluationTemplates.name })
    : [];
  if (!row) {
    throw new AtsError(
      "NOT_FOUND",
      "이미 지웠거나 지울 수 없는 서식입니다. 만든 사람과 전사 HR만 지울 수 있습니다.",
    );
  }
  await recordAudit(tx, {
    action: "ats.template.delete",
    targetType: "ats_evaluation_template",
    targetId: id,
    detail: { name: row.name },
  });
  return row;
}

// ---- 배정(V4, V5) ----

// applicationId가 없으면 그 면접에 있는 지원자 모두에게 배정한다.
export async function assignInterviewer(
  tx: Tx,
  postingId: string,
  // planVersion은 화면에서 본 평가 항목이다. round는 전형 단계의 면접 번호다.
  input: { planVersion: number; round: number; person: string; applicationId?: string },
) {
  const posting = await reviewPosting(tx, postingId, "ats.interview.assign");
  // 배정이 끝날 때까지 기준이 바뀌지 않게 잡아 둔다.
  const [plan] = await tx
    .select()
    .from(atsInterviewPlans)
    .where(eq(atsInterviewPlans.postingId, posting.id))
    .for("share");
  if (!plan) throw invalid("평가 항목을 먼저 정해 주세요.");
  if (plan.version !== input.planVersion) {
    throw new AtsError(
      "CONFLICT",
      "그사이 평가 항목이 바뀌었습니다. 새로 고쳐 확인한 뒤 다시 배정해 주세요.",
    );
  }
  const { round, applicationId } = input;
  const interview = (await interviewStages(tx, posting.id)).find((x) => x.round === round);
  if (!interview) {
    throw invalid("면접을 다시 선택해 주세요.");
  }
  const person = clean(input.person, "사번 또는 이름", 100);
  if (!person) throw invalid("면접관의 사번이나 이름을 적어 주세요.");
  const { rows: found } = await tx.execute<{ user_id: string; name: string; emp_no: string }>(
    sql`select user_id, name, emp_no from public.app_ats_find_interviewers(${person})`,
  );
  if (found.length === 0) {
    throw new AtsError(
      "NOT_FOUND",
      "재직 중이고 계정이 있는 직원을 찾지 못했습니다. 사번이나 이름을 정확히 적어 주세요.",
    );
  }
  if (found.length > 1) throw invalid("이름이 같은 직원이 여러 명입니다. 사번으로 적어 주세요.");
  if (applicationId !== undefined && !UUID_RE.test(applicationId)) throw gone();
  const people = await tx
    .select({ id: atsApplications.id, round: atsApplications.interviewRound })
    .from(atsApplications)
    .where(
      and(
        eq(atsApplications.postingId, posting.id),
        applicationId
          ? eq(atsApplications.id, applicationId)
          : eq(atsApplications.interviewRound, round),
      ),
    )
    // 단계 이동과 같은 순서로 잠가 서로 기다리다 멈추지 않게 한다.
    .orderBy(atsApplications.id)
    .limit(INTERVIEW.assign + 1);
  if (applicationId && people.length === 0) {
    throw new AtsError("NOT_FOUND", "지원서를 찾을 수 없습니다.");
  }
  if (people.length === 0 || people.some((p) => p.round !== round)) {
    throw invalid(
      `지금 "${interview.name}" 단계인 지원자에게만 이 면접의 면접관을 배정할 수 있습니다.`,
    );
  }
  if (people.length > INTERVIEW.assign) {
    throw invalid(
      `한꺼번에 ${INTERVIEW.assign}명까지 배정할 수 있습니다. 지원서 화면에서 나눠 배정해 주세요.`,
    );
  }
  const { user_id: userId, name } = found[0];
  let done: { id: string; applicationId: string }[];
  try {
    done = await tx
      .insert(atsInterviewAssignments)
      .values(people.map((p) => ({ applicationId: p.id, postingId: posting.id, round, userId })))
      .onConflictDoUpdate({
        target: [
          atsInterviewAssignments.tenantId,
          atsInterviewAssignments.applicationId,
          atsInterviewAssignments.round,
          atsInterviewAssignments.userId,
        ],
        set: { endedAt: null },
        setWhere: sql`${atsInterviewAssignments.endedAt} is not null`,
      })
      .returning({
        id: atsInterviewAssignments.id,
        applicationId: atsInterviewAssignments.applicationId,
      });
  } catch (error) {
    if (codeOf(error) !== "23514") throw error;
    if (dbError(error).constraint === "ats_interview_read_first") {
      throw invalid(
        applicationId
          ? "다른 면접관이 이미 평가를 내서 자신을 배정할 수 없습니다. 평가를 읽은 뒤 평가하는 일을 막기 위해서입니다."
          : "다른 면접관이 이미 평가를 낸 지원자가 있어 자신을 배정할 수 없습니다. 평가가 없는 지원자는 지원서 화면에서 한 명씩 배정해 주세요.",
      );
    }
    throw new AtsError(
      "CONFLICT",
      "그사이 지원자의 단계나 직원의 상태가 바뀌었습니다. 새로 고쳐 확인해 주세요.",
    );
  }
  if (done.length === 0) throw invalid(`${name}님은 이미 이 면접에 배정되어 있습니다.`);
  for (const row of done) {
    await recordAudit(tx, {
      action: "ats.interview.assign",
      targetType: "ats_application",
      targetId: row.applicationId,
      detail: { postingId: posting.id, assignmentId: row.id, round, userId },
    });
  }
  return { name, count: done.length };
}

export async function endAssignment(tx: Tx, postingId: string, assignmentId: string) {
  const posting = await reviewPosting(tx, postingId, "ats.interview.end");
  const rows = UUID_RE.test(assignmentId)
    ? await tx
        .update(atsInterviewAssignments)
        .set({ endedAt: new Date() })
        .where(
          and(
            eq(atsInterviewAssignments.id, assignmentId),
            eq(atsInterviewAssignments.postingId, posting.id),
            isNull(atsInterviewAssignments.endedAt),
          ),
        )
        .returning({
          applicationId: atsInterviewAssignments.applicationId,
          userId: atsInterviewAssignments.userId,
        })
    : [];
  if (rows.length === 0) throw new AtsError("NOT_FOUND", "이미 끝났거나 없는 배정입니다.");
  await recordAudit(tx, {
    action: "ats.interview.end",
    targetType: "ats_application",
    targetId: rows[0].applicationId,
    detail: { postingId: posting.id, assignmentId, userId: rows[0].userId },
  });
}

// ---- 평가 읽기 ----

async function readEvaluations(tx: Tx, applicationId: string) {
  const { rows } = await tx.execute<{
    assignment_id: string;
    round: number;
    user_id: string;
    name: string | null;
    emp_no: string | null;
    ended: boolean;
    available: boolean;
    mine: boolean;
  }>(
    sql`select assignment_id, round, user_id, name, emp_no, ended_at is not null as ended, available,
      user_id = public.app_user_id() as mine
    from public.app_ats_interviewers(${applicationId}::uuid)`,
  );
  const saved =
    rows.length > 0
      ? await tx
          .select()
          .from(atsEvaluations)
          .where(
            inArray(
              atsEvaluations.assignmentId,
              rows.map((r) => r.assignment_id),
            ),
          )
      : [];
  return { rows, saved: new Map(saved.map((e) => [e.assignmentId, e])) };
}

// 맡은 HR의 지원서 화면. 자신도 면접관이면 자기 평가를 내기 전에는 그 차수의 평가를 감춘다(V8).
export async function applicantInterviews(tx: Tx, postingId: string, applicationId: string) {
  const posting = await reviewPosting(tx, postingId, "ats.application.view");
  const plan = await readPlan(tx, posting.id);
  const { stages } = await readStages(tx, posting.id);
  const { rows, saved } = await readEvaluations(tx, applicationId);
  const waiting = new Set(
    rows.filter((r) => r.mine && !r.ended && !saved.has(r.assignment_id)).map((r) => r.round),
  );
  const keys = saved.size > 0 ? keysOrRefuse() : null;
  const tenant = (await getTenant(tx)).id;
  return {
    version: plan?.version ?? 0,
    // 지금 쓰는 면접과, 지웠지만 배정이나 평가가 남은 면접
    interviews: stages.flatMap(({ round, name, retired }) =>
      round !== undefined && (!retired || rows.some((r) => r.round === round))
        ? [{ round, name }]
        : [],
    ),
    items: plan?.items ?? [],
    assignments: rows.map((r) => {
      const evaluation = saved.get(r.assignment_id);
      const hidden = evaluation !== undefined && waiting.has(r.round);
      return {
        id: r.assignment_id,
        round: r.round,
        name: r.name ?? "이름 없음",
        empNo: r.emp_no,
        ended: r.ended,
        // 휴직·퇴사·계정 중지로 지금 지원서를 볼 수 없는 면접관(V5)
        away: !r.ended && !r.available,
        submittedAt: evaluation?.submittedAt ?? null,
        hidden,
        evaluation:
          evaluation && keys && !hidden
            ? open<Evaluation>(evaluation.sealed, tenant, [r.assignment_id, "evaluation"], keys)
            : null,
      };
    }),
  };
}

// ---- 면접관 화면(V6~V8) ----

type Mine = {
  assignment_id: string;
  application_id: string;
  title: string;
  round_name: string;
  items_version: number;
  items: InterviewItem[];
  form: ApplicationForm | null;
  submitted: boolean;
};

const loadMine = async (tx: Tx) =>
  (
    await tx.execute<Mine>(
      sql`select assignment_id, application_id, title, round_name, items_version, items, form,
        submitted_at is not null as submitted
      from public.app_ats_my_interviews()`,
    )
  ).rows;

// 메뉴에 보일 배정 수와 아직 내지 않은 평가 수. 채용을 구독하지 않으면 0이다.
export async function myInterviewCount(tx: Tx) {
  if (!(await isSubscribed(tx, "ats"))) return { total: 0, waiting: 0 };
  const { rows } = await tx.execute<{ total: number; waiting: number }>(
    sql`select total, waiting from public.app_ats_my_interview_count()`,
  );
  return { total: rows[0].total, waiting: rows[0].waiting };
}

export async function myInterviews(tx: Tx) {
  await requireSubscribed(tx, "ats");
  const mine = await loadMine(tx);
  if (mine.length === 0) return [];
  const rows = await tx
    .select({ id: atsApplications.id, sealed: atsApplications.sealed })
    .from(atsApplications)
    .where(inArray(atsApplications.id, [...new Set(mine.map((m) => m.application_id))]));
  const keys = keysOrRefuse();
  const tenant = (await getTenant(tx)).id;
  const names = new Map(
    rows.map((r) => [r.id, open<Answers>(r.sealed, tenant, [r.id, "application"], keys).name]),
  );
  return mine.map((m) => ({
    id: m.assignment_id,
    name: names.get(m.application_id) ?? "",
    title: m.title,
    round: m.round_name,
    submitted: m.submitted,
  }));
}

async function myAssignment(tx: Tx, id: string) {
  await requireSubscribed(tx, "ats");
  const mine = (await loadMine(tx)).find((m) => m.assignment_id === id.toLowerCase());
  if (!mine) throw gone();
  return mine;
}

const notesLeft = (draft: Draft, items: InterviewItem[]): Note[] => {
  const names = new Set(items.map((item) => item.name));
  return [
    ...draft.left,
    ...draft.items.flatMap(({ name, note }) => (note && !names.has(name) ? [{ name, note }] : [])),
  ].slice(-INTERVIEW.items);
};

async function readDraft(
  tx: Tx,
  mine: Mine,
  tenant: string,
  keys: ReturnType<typeof keysOrRefuse>,
) {
  const [row] = await tx
    .select()
    .from(atsEvaluationDrafts)
    .where(eq(atsEvaluationDrafts.assignmentId, mine.assignment_id));
  if (!row) return null;
  return { row, draft: open<Draft>(row.sealed, tenant, [mine.assignment_id, "draft"], keys) };
}

// 평가 양식을 채울 최신 내용. 화면이 뜰 때마다 부르며, 지원서를 다시 읽지 않으므로 열람 기록은 남기지 않는다.
// 항목이 바뀌었으면 이름이 같은 항목의 근거만 옮기고 점수는 다시 고르게 한다.
export async function openEvaluation(tx: Tx, given: string) {
  const mine = await myAssignment(tx, given);
  if (mine.submitted) throw new AtsError("CONFLICT", SUBMITTED);
  const found = await readDraft(tx, mine, (await getTenant(tx)).id, keysOrRefuse());
  const changed = found !== null && found.row.itemsVersion !== mine.items_version;
  return {
    itemsVersion: mine.items_version,
    items: mine.items,
    version: found?.row.version ?? 0,
    savedAt: found?.row.updatedAt ?? null,
    changed,
    scores: mine.items.map((item) => {
      const old = found?.draft.items.find((x) => x.name === item.name);
      return { score: changed ? null : (old?.score ?? null), note: old?.note ?? "" };
    }),
    comment: found?.draft.comment ?? "",
    left: found ? notesLeft(found.draft, mine.items) : [],
  };
}

export async function viewInterview(tx: Tx, given: string) {
  const mine = await myAssignment(tx, given);
  const applicationId = mine.application_id;
  const [row] = await tx
    .select({ sealed: atsApplications.sealed, postingId: atsApplications.postingId })
    .from(atsApplications)
    .where(eq(atsApplications.id, applicationId));
  if (!row) throw gone();
  const keys = keysOrRefuse();
  const tenant = (await getTenant(tx)).id;
  // 연락처는 서버 밖으로 내보내지 않는다.
  const { email, phone, ...answers } = open<Answers>(
    row.sealed,
    tenant,
    [applicationId, "application"],
    keys,
  );
  const files = await openFiles(tx, applicationId, tenant, keys);
  const { rows, saved } = mine.submitted
    ? await readEvaluations(tx, applicationId)
    : { rows: [], saved: new Map<string, typeof atsEvaluations.$inferSelect>() };
  const round = rows.find((r) => r.assignment_id === mine.assignment_id)?.round;
  await recordAudit(tx, {
    action: "ats.interview.view",
    targetType: "ats_application",
    targetId: applicationId,
    detail: { postingId: row.postingId, assignmentId: mine.assignment_id },
  });
  return {
    id: mine.assignment_id,
    applicationId,
    title: mine.title,
    round: mine.round_name,
    itemsVersion: mine.items_version,
    items: mine.items,
    form: mine.form,
    answers,
    files,
    submitted: mine.submitted,
    evaluations: rows
      .filter((r) => r.mine === false || r.assignment_id === mine.assignment_id)
      .filter((r) => r.round === round)
      .flatMap((r) => {
        const e = saved.get(r.assignment_id);
        if (!e) return [];
        return [
          {
            id: r.assignment_id,
            name: r.name ?? "이름 없음",
            mine: r.mine,
            submittedAt: e.submittedAt,
            ...open<Evaluation>(e.sealed, tenant, [r.assignment_id, "evaluation"], keys),
          },
        ];
      }),
  };
}

// 임시 저장(W12). 본인만 읽는다. 잦으므로 감사 로그에는 남기지 않는다.
// version은 화면이 알고 있는 저장본(처음은 0), writer는 그 창의 번호다. 다른 창에서 쓴 내용을 덮지 않게 한다.
export async function saveDraft(
  tx: Tx,
  given: string,
  input: {
    version: number;
    writer: string;
    itemsVersion: number;
    scores: { score: number | null; note: string }[];
    comment: string;
  },
  // 시험에서만 따로 준다.
  givenKeys?: ReturnType<typeof keysOrRefuse>,
) {
  const mine = await myAssignment(tx, given);
  if (mine.submitted) throw new AtsError("CONFLICT", SUBMITTED);
  if (mine.items_version !== input.itemsVersion) throw itemsChanged();
  if (!Number.isInteger(input.version) || !UUID_RE.test(input.writer)) {
    throw invalid("화면을 새로 고친 뒤 다시 써 주세요.");
  }
  const id = mine.assignment_id;
  const tenant = (await getTenant(tx)).id;
  const keys = givenKeys ?? keysOrRefuse();
  const before = await readDraft(tx, mine, tenant, keys);
  const draft: Draft = {
    items: mine.items.map((item, i) => {
      const { score = null, note = "" } = input.scores[i] ?? {};
      return {
        name: item.name,
        score: SCORES.some((s) => s === score) ? score : null,
        note: clean(note, `"${item.name}" 근거`, INTERVIEW.note, true),
      };
    }),
    comment: clean(input.comment, "전체 의견", INTERVIEW.comment, true),
    left: before ? notesLeft(before.draft, mine.items) : [],
  };
  const values = {
    writer: input.writer,
    itemsVersion: input.itemsVersion,
    sealed: sealJson(draft, tenant, [id, "draft"], keys),
  };
  try {
    const [saved] = await tx
      .insert(atsEvaluationDrafts)
      .values({ assignmentId: id, ...values })
      .onConflictDoUpdate({
        target: [atsEvaluationDrafts.tenantId, atsEvaluationDrafts.assignmentId],
        set: { ...values, version: sql`${atsEvaluationDrafts.version} + 1` },
        setWhere: sql`${atsEvaluationDrafts.version} = ${input.version} or ${atsEvaluationDrafts.writer} = ${input.writer}`,
      })
      .returning({ version: atsEvaluationDrafts.version });
    if (saved) return saved;
  } catch (error) {
    if (codeOf(error) === "42501") throw gone();
    if (dbError(error).constraint === "ats_evaluation_submitted") {
      throw new AtsError("CONFLICT", SUBMITTED);
    }
    throw error;
  }
  throw new AtsError(
    "CONFLICT",
    "다른 창이나 기기에서 이 평가를 임시 저장했습니다. 지금부터 이 화면에 쓰는 내용은 저장되지 않습니다. 필요한 글을 복사해 둔 뒤 새로 고치면 저장된 내용이 보입니다.",
  );
}

export async function submitEvaluation(
  tx: Tx,
  given: string,
  // itemsVersion은 면접관이 화면에서 본 평가 항목이다. 바뀐 항목에 옛 점수가 붙지 않게 한다.
  input: { itemsVersion: number; scores: Score[]; comment: string },
  givenKeys?: ReturnType<typeof keysOrRefuse>,
) {
  const mine = await myAssignment(tx, given);
  if (mine.submitted) throw new AtsError("CONFLICT", SUBMITTED);
  if (mine.items_version !== input.itemsVersion) throw itemsChanged();
  const scores = mine.items.map((item, i) => {
    const score = input.scores[i]?.score;
    if (!SCORES.some((s) => s === score)) {
      throw invalid(`"${item.name}" 항목의 점수를 골라 주세요.`);
    }
    const note = clean(input.scores[i].note, `"${item.name}" 근거`, INTERVIEW.note, true);
    if (!note) throw invalid(`"${item.name}" 항목의 근거를 적어 주세요.`);
    return { score, note };
  });
  const comment = clean(input.comment, "전체 의견", INTERVIEW.comment, true);
  const id = mine.assignment_id;
  const tenant = (await getTenant(tx)).id;
  const [row] = await tx
    .select({ postingId: atsApplications.postingId })
    .from(atsApplications)
    .where(eq(atsApplications.id, mine.application_id));
  if (!row) throw gone();
  try {
    await tx.insert(atsEvaluations).values({
      assignmentId: id,
      postingId: row.postingId,
      itemsVersion: input.itemsVersion,
      sealed: sealJson(
        { scores, comment },
        tenant,
        [id, "evaluation"],
        givenKeys ?? keysOrRefuse(),
      ),
    });
  } catch (error) {
    const code = codeOf(error);
    if (code === "23505") throw new AtsError("CONFLICT", SUBMITTED);
    if (dbError(error).constraint === "ats_evaluation_items_changed") throw itemsChanged();
    // 쓰는 사이 배정이 끝났거나 재직이 아니게 됐다.
    if (code === "42501") throw gone();
    throw error;
  }
  await recordAudit(tx, {
    action: "ats.evaluation.submit",
    targetType: "ats_application",
    targetId: mine.application_id,
    detail: { postingId: row.postingId, assignmentId: id },
  });
}
