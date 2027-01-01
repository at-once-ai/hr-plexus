// 2-3h-3 면접관 명단·배정·교체(PRD 5.2 v1.30.114, 계획서 M1~M5, M7). DB(0068)가 이 규칙을 다시 막는다.
// 면접관은 공고(포지션)의 면접마다 정하고, 지원자가 그 면접으로 오면 DB가 배정한다.
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { recordAudit } from "@/modules/auth";
import { getTenant, listCodes, loadOrgNames } from "@/modules/core-hr";
import { isSubscribed, requireSubscribed } from "@/modules/subscription";
import { keysOrRefuse, open, reviewPosting } from "./applicants";
import type { Answers } from "./applications";
import { sealJson } from "./crypto";
import { type ChangeKind, INTERVIEW, interviewsOf } from "./labels";
import {
  atsApplications,
  atsInterviewAssignments,
  atsInterviewerChanges,
  atsInterviewPlans,
  atsPostingInterviewers,
  atsPostingStages,
} from "./schema";
import { AtsError, clean, invalid, UUID_RE } from "./service";
import { readStages } from "./stages";

type DbError = { code?: string; constraint?: string };
export const dbError = (error: unknown) => {
  const e = error as DbError & { cause?: DbError };
  return e.cause?.code ? e.cause : e;
};
export const codeOf = (error: unknown) => String(dbError(error).code);

const NOT_NOW = () =>
  new AtsError(
    "CONFLICT",
    "그사이 지원자의 단계나 직원의 상태가 바뀌었습니다. 새로 고쳐 확인해 주세요.",
  );
const READ_FIRST =
  "이 HR 담당자는 다른 면접관의 평가를 읽었을 수 있어 이 면접의 면접관이 될 수 없습니다.";

function people(ids: string[], max: number) {
  // 순서를 맞춰 두 HR이 같은 사람들을 함께 배정해도 서로 기다리다 멈추지 않게 한다.
  const list = [...new Set(ids)].sort();
  if (!list.every((id) => UUID_RE.test(id))) throw invalid("면접관을 다시 골라 주세요.");
  if (list.length > max) throw invalid(`면접관은 ${max}명까지 고를 수 있습니다.`);
  return list;
}

// ---- 직원 목록(M3) ----

// 이름, 부서, 직책만 싣는다. 채용을 맡은 HR과 지금 배정된 면접관이 아니면 비어 있다.
export async function interviewerDirectory(tx: Tx) {
  await requireSubscribed(tx, "ats");
  const { rows } = await tx.execute<{
    user_id: string;
    name: string;
    org_id: string | null;
    duty_id: string | null;
  }>(sql`select user_id, name, org_id, duty_id from public.app_ats_interviewer_directory()`);
  if (rows.length === 0) return [];
  const orgs = await loadOrgNames(tx);
  const duties = new Map((await listCodes(tx)).map((c) => [c.id, c.name]));
  return rows.map((r) => ({
    id: r.user_id,
    name: r.name,
    org: (r.org_id && orgs.get(r.org_id)) || "소속 없음",
    duty: (r.duty_id && duties.get(r.duty_id)) || "",
  }));
}
export type Staff = Awaited<ReturnType<typeof interviewerDirectory>>[number];

const namesOf = async (tx: Tx, postingId: string) => {
  const { rows } = await tx.execute<{ user_id: string; name: string | null; available: boolean }>(
    sql`select user_id, name, available from public.app_ats_posting_people(${postingId}::uuid)`,
  );
  return new Map(rows.map((r) => [r.user_id, r]));
};

// ---- 공고의 면접관 명단(N8, M1) ----

export async function postingInterviewers(tx: Tx, postingId: string) {
  const rows = await tx
    .select({ round: atsPostingInterviewers.round, id: atsPostingInterviewers.userId })
    .from(atsPostingInterviewers)
    .where(eq(atsPostingInterviewers.postingId, postingId));
  const names = await namesOf(tx, postingId);
  return rows
    .map((r) => ({
      ...r,
      name: names.get(r.id)?.name ?? "이름 없음",
      // 휴직·퇴사·계정 중지로 자동 배정에서 빠지는 사람(M2)
      away: !names.get(r.id)?.available,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko") || a.id.localeCompare(b.id));
}

// 앞으로 이 면접으로 오는 지원자부터 적용한다. 이미 있는 지원자의 배정은 바꾸지 않는다(M1).
// before는 화면에서 본 명단이다. 그사이 다른 사람이 바꿨으면 덮지 않는다.
export async function setPostingInterviewers(
  tx: Tx,
  postingId: string,
  input: { rounds: number[]; before: string[]; after: string[] },
) {
  const posting = await reviewPosting(tx, postingId, "ats.interview.staff");
  if (posting.status === "ended") {
    throw new AtsError("CONFLICT", "종료한 공고의 면접관은 바꿀 수 없습니다.");
  }
  const after = people(input.after, INTERVIEW.staff);
  // 지원자 이동은 이 줄을 공유 잠금으로 잡는다. 바꾸는 사이 옮겨 온 지원자가 반쪽 명단을 받지 않게 한다.
  await tx
    .select({ version: atsPostingStages.version })
    .from(atsPostingStages)
    .where(eq(atsPostingStages.postingId, posting.id))
    .for("update");
  const interviews = interviewsOf((await readStages(tx, posting.id)).stages);
  const rounds = [...new Set(input.rounds)];
  const [main] = rounds;
  if (rounds.length === 0 || !rounds.every((r) => interviews.some((x) => x.round === r))) {
    throw invalid("면접을 다시 선택해 주세요.");
  }
  const saved = await tx
    .select({ round: atsPostingInterviewers.round, id: atsPostingInterviewers.userId })
    .from(atsPostingInterviewers)
    .where(
      and(
        eq(atsPostingInterviewers.postingId, posting.id),
        inArray(atsPostingInterviewers.round, rounds),
      ),
    );
  const key = (ids: string[]) => [...new Set(ids)].sort().join();
  const now = (round: number) => saved.filter((x) => x.round === round).map((x) => x.id);
  if (key(now(main)) !== key(input.before)) {
    throw new AtsError(
      "CONFLICT",
      "그사이 다른 사람이 면접관을 바꿨습니다. 새로 고쳐 확인한 뒤 다시 시도해 주세요.",
    );
  }
  for (const round of rounds) {
    const had = now(round);
    const gone = had.filter((id) => !after.includes(id));
    const added = after.filter((id) => !had.includes(id));
    if (gone.length === 0 && added.length === 0) continue;
    if (gone.length > 0) {
      await tx
        .delete(atsPostingInterviewers)
        .where(
          and(
            eq(atsPostingInterviewers.postingId, posting.id),
            eq(atsPostingInterviewers.round, round),
            inArray(atsPostingInterviewers.userId, gone),
          ),
        );
    }
    if (added.length > 0) {
      try {
        await tx
          .insert(atsPostingInterviewers)
          .values(added.map((userId) => ({ postingId: posting.id, round, userId })));
      } catch (error) {
        if (codeOf(error) !== "23514") throw error;
        throw invalid("지금 재직 중이 아니거나 계정이 없는 직원이 있습니다. 다시 골라 주세요.");
      }
    }
    await recordAudit(tx, {
      action: "ats.interview.staff",
      targetType: "ats_posting",
      targetId: posting.id,
      detail: { round, added, removed: gone },
    });
  }
  return { count: after.length };
}

// ---- 이미 있는 지원자에게 배정(M1) ----

// HR이 직접 고른 지원자에게만 배정한다. "모두"는 두지 않는다.
export async function assignInterviewers(
  tx: Tx,
  postingId: string,
  // round는 전형 단계의 면접 번호다.
  input: { round: number; userIds: string[]; applicationIds: string[] },
) {
  const posting = await reviewPosting(tx, postingId, "ats.interview.assign");
  const [plan] = await tx
    .select({ version: atsInterviewPlans.version })
    .from(atsInterviewPlans)
    .where(eq(atsInterviewPlans.postingId, posting.id));
  if (!plan) throw invalid("평가 항목을 먼저 정해 주세요.");
  const { round } = input;
  const interview = interviewsOf((await readStages(tx, posting.id)).stages).find(
    (x) => x.round === round,
  );
  if (!interview) throw invalid("면접을 다시 선택해 주세요.");
  const users = people(input.userIds, INTERVIEW.staff);
  if (users.length === 0) throw invalid("면접관을 골라 주세요.");
  const ids = [...new Set(input.applicationIds)];
  if (ids.length === 0) throw invalid("면접관을 배정할 지원자를 골라 주세요.");
  if (ids.length > INTERVIEW.status) {
    throw invalid(`한 번에 지원자 ${INTERVIEW.status}명까지 배정할 수 있습니다.`);
  }
  const found = ids.every((id) => UUID_RE.test(id))
    ? await tx
        .select({ id: atsApplications.id, round: atsApplications.interviewRound })
        .from(atsApplications)
        .where(and(eq(atsApplications.postingId, posting.id), inArray(atsApplications.id, ids)))
        // 단계 이동과 같은 순서로 잠가 서로 기다리다 멈추지 않게 한다.
        .orderBy(asc(atsApplications.id))
    : [];
  if (found.length !== ids.length) {
    throw new AtsError("NOT_FOUND", "지원서를 찾을 수 없습니다.");
  }
  if (found.some((p) => p.round !== round)) {
    throw invalid(
      `지금 "${interview.name}" 단계인 지원자에게만 이 면접의 면접관을 배정할 수 있습니다.`,
    );
  }
  let done: { id: string; applicationId: string; userId: string }[];
  try {
    done = await tx
      .insert(atsInterviewAssignments)
      .values(
        found.flatMap((p) =>
          users.map((userId) => ({
            applicationId: p.id,
            postingId: posting.id,
            round,
            userId,
          })),
        ),
      )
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
        userId: atsInterviewAssignments.userId,
      });
  } catch (error) {
    if (codeOf(error) !== "23514") throw error;
    if (dbError(error).constraint === "ats_interview_read_first") {
      throw invalid(
        "다른 면접관이 이미 평가를 낸 지원자에게는 자신을 배정할 수 없습니다. 평가를 읽은 뒤 평가하는 일을 막기 위해서입니다.",
      );
    }
    throw NOT_NOW();
  }
  if (done.length === 0) throw invalid("고른 면접관이 모두 이미 배정되어 있습니다.");
  for (const row of done) {
    await recordAudit(tx, {
      action: "ats.interview.assign",
      targetType: "ats_application",
      targetId: row.applicationId,
      detail: { postingId: posting.id, assignmentId: row.id, round, userId: row.userId },
    });
  }
  return { people: new Set(done.map((x) => x.applicationId)).size, count: done.length };
}

// 단계 이동이나 되돌리기로 DB가 배정한 사람. 누구에게 언제 열렸는지 남긴다(V9).
export async function recordAssigned(
  tx: Tx,
  postingId: string,
  applicationId: string,
  by: "undo" | "auto",
) {
  const rows = await tx
    .select({ id: atsInterviewAssignments.id, userId: atsInterviewAssignments.userId })
    .from(atsInterviewAssignments)
    .where(
      and(
        eq(atsInterviewAssignments.applicationId, applicationId),
        isNull(atsInterviewAssignments.endedAt),
        sql`${atsInterviewAssignments.assignedAt} = now()`,
      ),
    );
  for (const x of rows) {
    await recordAudit(tx, {
      action: "ats.interview.assign",
      targetType: "ats_application",
      targetId: applicationId,
      detail: { postingId, assignmentId: x.id, userId: x.userId, by },
    });
  }
  return rows.length;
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

// ---- 지원자 한 명의 면접관 바꾸기(N15, M1, M4, M5) ----

// 배정된 본인이나 맡은 HR이 한다. 다른 지원자의 배정은 바뀌지 않는다.
export async function changeInterviewer(
  tx: Tx,
  assignmentId: string,
  input: { kind: string; to: string; reason: string },
  keys = keysOrRefuse(),
) {
  await requireSubscribed(tx, "ats");
  const kind = (["replace", "leave", "schedule"] as const).find((k) => k === input.kind);
  if (!kind) throw invalid("어떻게 할지 골라 주세요.");
  if (kind === "replace" && !UUID_RE.test(input.to)) throw invalid("대신할 직원을 골라 주세요.");
  const why = clean(input.reason, "이유", 500, true);
  if (!why) throw invalid("이유를 적어 주세요.");
  const gone = () =>
    new AtsError("NOT_FOUND", "이미 끝났거나 없는 배정입니다. 새로 고쳐 확인해 주세요.");
  if (!UUID_RE.test(assignmentId)) throw gone();
  // 넘긴 뒤에는 면접관이 읽을 수 없어 먼저 찾아 둔다.
  const [seat] = (
    await tx.execute<{ application_id: string }>(
      sql`select application_id from public.app_ats_my_interviews() where assignment_id = ${assignmentId}::uuid
        union select application_id from ats_interview_assignments where id = ${assignmentId}::uuid`,
    )
  ).rows;
  if (!seat) throw gone();
  const id = randomUUID();
  const tenant = (await getTenant(tx)).id;
  try {
    // 나머지 칸은 DB가 배정에서 채운다. 면접관은 이 기록을 읽을 수 없어 돌려받지 않는다.
    await tx.execute(sql`insert into ats_interviewer_changes
      (id, assignment_id, posting_id, application_id, round, kind, from_user, to_user, reason)
      select ${id}::uuid, ${assignmentId}::uuid, ${id}::uuid, ${id}::uuid, 0, ${kind}, ${id}::uuid,
        ${kind === "replace" ? input.to : null}::uuid,
        ${JSON.stringify(sealJson({ reason: why }, tenant, [id, "change"], keys))}::jsonb`);
  } catch (error) {
    const { code, constraint } = dbError(error);
    if (code === "42501") throw gone();
    if (code !== "23514") throw error;
    if (constraint === "ats_change_started") {
      throw new AtsError(
        "CONFLICT",
        "평가를 쓰기 시작한 뒤에는 면접관을 바꿀 수 없습니다. 더 봐야 하면 전형 단계를 늘려 주세요.",
      );
    }
    if (constraint === "ats_change_last") {
      throw new AtsError(
        "CONFLICT",
        "이 면접의 마지막 면접관이라 빠질 수 없습니다. 다른 직원에게 넘기거나 HR에게 일정 조율을 부탁해 주세요.",
      );
    }
    if (constraint === "ats_change_waiting") {
      throw new AtsError("CONFLICT", "이미 HR에게 일정 조율을 부탁했습니다.");
    }
    if (constraint === "ats_change_target") {
      throw invalid("이미 이 면접의 면접관이거나 지금 면접관을 할 수 없는 직원입니다.");
    }
    if (constraint === "ats_interview_read_first") throw invalid(READ_FIRST);
    if (constraint === "ats_change_ended") throw gone();
    throw NOT_NOW();
  }
  await recordAudit(tx, {
    action: "ats.interview.change",
    targetType: "ats_application",
    targetId: seat.application_id,
    detail: { assignmentId, changeId: id, kind, ...(kind === "replace" ? { to: input.to } : {}) },
  });
  return { kind };
}

// 맡은 HR이 아직 확인하지 않은 교체·빠짐·일정 조율 부탁
export async function openChanges(tx: Tx, postingId: string) {
  const rows = await tx
    .select({
      id: atsInterviewerChanges.id,
      applicationId: atsInterviewerChanges.applicationId,
      round: atsInterviewerChanges.round,
      kind: atsInterviewerChanges.kind,
      from: atsInterviewerChanges.fromUser,
      to: atsInterviewerChanges.toUser,
      reason: atsInterviewerChanges.reason,
      createdAt: atsInterviewerChanges.createdAt,
      sealed: atsApplications.sealed,
    })
    .from(atsInterviewerChanges)
    .innerJoin(atsApplications, eq(atsApplications.id, atsInterviewerChanges.applicationId))
    .where(
      and(eq(atsInterviewerChanges.postingId, postingId), isNull(atsInterviewerChanges.seenAt)),
    )
    .orderBy(asc(atsInterviewerChanges.createdAt), asc(atsInterviewerChanges.id))
    .limit(INTERVIEW.status);
  if (rows.length === 0) return [];
  const keys = keysOrRefuse();
  const tenant = (await getTenant(tx)).id;
  const names = await namesOf(tx, postingId);
  const name = (id: string | null) => (id && names.get(id)?.name) || "이름 없음";
  return rows.map((r) => ({
    id: r.id,
    applicationId: r.applicationId,
    applicant: open<Answers>(r.sealed, tenant, [r.applicationId, "application"], keys).name,
    round: r.round,
    kind: r.kind as ChangeKind,
    from: name(r.from),
    to: r.to ? name(r.to) : null,
    reason: open<{ reason: string }>(r.reason, tenant, [r.id, "change"], keys).reason,
    createdAt: r.createdAt,
  }));
}

export async function confirmChange(tx: Tx, postingId: string, id: string) {
  const posting = await reviewPosting(tx, postingId, "ats.interview.confirm");
  const rows = UUID_RE.test(id)
    ? await tx
        .update(atsInterviewerChanges)
        .set({ seenAt: new Date() })
        .where(
          and(
            eq(atsInterviewerChanges.id, id),
            eq(atsInterviewerChanges.postingId, posting.id),
            isNull(atsInterviewerChanges.seenAt),
          ),
        )
        .returning({ applicationId: atsInterviewerChanges.applicationId })
    : [];
  if (rows.length === 0) throw new AtsError("NOT_FOUND", "이미 확인한 알림입니다.");
  await recordAudit(tx, {
    action: "ats.interview.confirm",
    targetType: "ats_application",
    targetId: rows[0].applicationId,
    detail: { postingId: posting.id, changeId: id },
  });
}

// 다른 HR이 바꾼 평가 항목을 확인한다(N10). version은 화면에서 본 항목 버전이다.
export async function confirmItems(tx: Tx, postingId: string, version: number) {
  if (!Number.isInteger(version)) throw invalid("새로 고쳐 다시 확인해 주세요.");
  const posting = await reviewPosting(tx, postingId, "ats.interview.confirm");
  const { rows } = await tx.execute<{ n: number }>(
    sql`select public.app_ats_confirm_items(${posting.id}::uuid, ${version}::integer) as n`,
  );
  if (!rows[0]?.n) throw new AtsError("NOT_FOUND", "이미 확인한 알림입니다.");
  await recordAudit(tx, {
    action: "ats.interview.confirm",
    targetType: "ats_posting",
    targetId: posting.id,
    detail: { items: rows[0].n },
  });
}

// ---- 메인 화면 알림(M7) ----

// 면접관에게는 쓸 평가를, 맡은 HR에게는 면접관에 관해 확인할 공고를 준다. 지원자 이름은 싣지 않는다.
export async function interviewAlerts(tx: Tx) {
  if (!(await isSubscribed(tx, "ats"))) return { mine: [], postings: [] };
  const { rows: mine } = await tx.execute<{
    id: string;
    title: string;
    round: string;
    fresh: boolean;
    changed: boolean;
    submitted: boolean;
  }>(sql`select assignment_id as id, title, round_name as round, seen_at is null as fresh,
      coalesce(items_at > seen_at, false) as changed, submitted_at is not null as submitted
    from public.app_ats_my_interviews() where submitted_at is null or items_at > seen_at`);
  const { rows: postings } = await tx.execute<{
    id: string;
    title: string;
    unassigned: number;
    changes: number;
    away: number;
    items: number;
  }>(sql`select posting_id as id, title, unassigned, changes, away, items
    from public.app_ats_interview_alerts() where unassigned + changes + away + items > 0 order by title, posting_id`);
  return { mine, postings };
}
