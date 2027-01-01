// 공고 화면의 머리와 "지금 할 일"(PRD 5.2 v1.30.107 W1·W2). 건수는 모두 지금 DB에서 센다.
import { eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { loadOrgNames } from "@/modules/core-hr";
import { submittedCount, waitingCount } from "./applicants";
import { activeStages } from "./labels";
import { untoldCount } from "./notices";
import { atsApplications, atsInterviewPlans, atsPostings } from "./schema";
import { AtsError, applicantCounts, jobNames, readCareer, requireRead, UUID_RE } from "./service";
import { readStages } from "./stages";

async function todoCounts(tx: Tx, postingId: string) {
  // 합격은 마지막 단계에서 정한다(S1). 결과를 정할 지원자는 그 단계에 있는 사람이다.
  const last = activeStages((await readStages(tx, postingId)).stages).at(-1);
  const [counts] = await tx
    .select({
      unread: sql<number>`(count(*) filter (where first_viewed_at is null))::int`,
      unassigned: sql<number>`(count(*) filter (where interview_round is not null and ${waitingCount} + ${submittedCount} = 0))::int`,
      waiting: sql<number>`(count(*) filter (where interview_round is not null and ${waitingCount} > 0))::int`,
      evaluated: sql<number>`(count(*) filter (where interview_round is not null and ${waitingCount} = 0 and ${submittedCount} > 0))::int`,
      decide: sql<number>`(count(*) filter (where stage = ${last?.id ?? null}::text and interview_round is null))::int`,
      // 공고를 종료하려면 모두에게 지금 결과를 알려야 한다(R11).
      untold: sql<number>`(count(*) filter (where not exists (select 1 from ats_notices n
        where n.application_id = ats_applications.id and n.stage_version = ats_applications.stage_version
          and n.kind = ats_applications.stage and n.status in ('sent', 'mocked', 'direct'))))::int`,
      untoldPassed: untoldCount("passed"),
      untoldRejected: untoldCount("rejected"),
    })
    .from(atsApplications)
    .where(eq(atsApplications.postingId, postingId));
  const [plan] = await tx
    .select({ version: atsInterviewPlans.version })
    .from(atsInterviewPlans)
    .where(eq(atsInterviewPlans.postingId, postingId));
  const { rows } = await tx.execute<{ changes: number; away: number }>(
    sql`select changes + items as changes, away from public.app_ats_interview_alerts() where posting_id = ${postingId}::uuid`,
  );
  return {
    ...counts,
    // 면접관이 남긴 교체·일정 조율, 다른 HR이 바꾼 평가 항목, 지금 배정할 수 없는 면접관(2-3h-3)
    changes: rows[0]?.changes ?? 0,
    away: rows[0]?.away ?? 0,
    decideStage: last?.id ?? null,
    planMissing: plan === undefined,
  };
}

export async function postingHead(tx: Tx, id: string) {
  const access = await requireRead(tx);
  const [row] = UUID_RE.test(id)
    ? await tx.select().from(atsPostings).where(eq(atsPostings.id, id))
    : [];
  if (!row) throw new AtsError("NOT_FOUND", "채용 공고를 찾을 수 없습니다.");
  const canWrite = access.writes(row.orgId);
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    orgName: (await loadOrgNames(tx)).get(row.orgId) ?? "이름 없는 조직",
    jobName: (await jobNames(tx)).find((j) => j.id === row.jobCodeId)?.name ?? null,
    employmentType: row.employmentType,
    headcount: row.headcount,
    closesOn: row.closesOn,
    publishedAt: row.publishedAt,
    overdue: row.status === "published" && row.closesOn !== null && row.closesOn < access.today,
    received: (await applicantCounts(tx))(id).received,
    career: await readCareer(tx),
    canWrite,
    // 지원자를 볼 수 있는 HR에게만, 접수를 받은 적이 있는 공고에서 보인다.
    todo:
      canWrite && (row.status === "published" || row.status === "closed")
        ? await todoCounts(tx, id)
        : null,
  };
}
