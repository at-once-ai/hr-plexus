// 공고 화면의 머리와 "지금 할 일"(PRD 5.2 v1.30.107 W1·W2). 건수는 모두 지금 DB에서 센다.
import { eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { loadOrgNames } from "@/modules/core-hr";
import { submittedCount, waitingCount } from "./applicants";
import { atsApplications, atsInterviewPlans, atsPostings } from "./schema";
import { AtsError, applicantCounts, jobNames, readCareer, requireRead, UUID_RE } from "./service";

async function todoCounts(tx: Tx, postingId: string) {
  const [counts] = await tx
    .select({
      unread: sql<number>`(count(*) filter (where first_viewed_at is null))::int`,
      unassigned: sql<number>`(count(*) filter (where stage = 'interview' and ${waitingCount} + ${submittedCount} = 0))::int`,
      waiting: sql<number>`(count(*) filter (where stage = 'interview' and ${waitingCount} > 0))::int`,
      evaluated: sql<number>`(count(*) filter (where stage = 'interview' and ${waitingCount} = 0 and ${submittedCount} > 0))::int`,
      decide: sql<number>`(count(*) filter (where stage = 'final'))::int`,
    })
    .from(atsApplications)
    .where(eq(atsApplications.postingId, postingId));
  const [plan] = await tx
    .select({ version: atsInterviewPlans.version })
    .from(atsInterviewPlans)
    .where(eq(atsInterviewPlans.postingId, postingId));
  return { ...counts, planMissing: plan === undefined };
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
