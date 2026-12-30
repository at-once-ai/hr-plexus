// 2-3c-1 지원자 목록·지원서 보기·단계 이동(PRD 5.2, v1.30.103 G1~G12).
// 그 공고의 조직을 맡은 HR만 쓴다. DB 정책(0064)이 같은 규칙을 다시 막는다.
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { atsKeys, EnvError } from "@/config/env";
import type { Tx } from "@/db/client";
import { hasOption } from "@/lib/input";
import { AccessDeniedError, recordAudit } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { requireSubscribed } from "@/modules/subscription";
import type { Answers } from "./applications";
import { type Envelope, type Place, sealJson, unseal } from "./crypto";
import { BOARD_MAX, MOVE_MAX, needsReason, STAGES, type Stage } from "./labels";
import {
  atsApplicationEvents,
  atsApplicationFiles,
  atsApplicationPages,
  atsApplications,
  atsInterviewAssignments,
  atsPostingRevisions,
  atsPostings,
} from "./schema";
import { AtsError, clean, invalid, requireRead, UUID_RE } from "./service";

const PAGE = MOVE_MAX;
type Keys = ReturnType<typeof atsKeys>;

const notFound = () => new AtsError("NOT_FOUND", "지원서를 찾을 수 없습니다.");
const moved = () =>
  new AtsError(
    "CONFLICT",
    "그사이 다른 사람이 단계를 바꾼 지원자가 있습니다. 새로 고쳐 확인한 뒤 다시 시도해 주세요.",
  );

export function keysOrRefuse(): Keys {
  try {
    return atsKeys();
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    throw new AtsError(
      "BUSY",
      "지원서를 여는 데 필요한 서버 설정이 없습니다. 시스템 관리자에게 알려 주세요.",
    );
  }
}
export const open = <T>(value: Envelope, tenant: string, place: Place, keys: Keys) =>
  JSON.parse(unseal(value, tenant, place, keys).toString("utf8")) as T;

export async function reviewPosting(tx: Tx, id: string, action: string) {
  const access = await requireRead(tx);
  const [posting] = UUID_RE.test(id)
    ? await tx.select().from(atsPostings).where(eq(atsPostings.id, id))
    : [];
  if (!posting) throw new AtsError("NOT_FOUND", "채용 공고를 찾을 수 없습니다.");
  if (!access.writes(posting.orgId)) {
    throw new AccessDeniedError("지원자는 이 조직을 맡은 HR 담당자만 볼 수 있습니다.", {
      action,
      targetType: "ats_posting",
      targetId: id,
    });
  }
  return posting;
}

// 같은 공고에 이메일이나 휴대폰이 같은 다른 지원서가 있는지(G11).
// 안쪽 표와 헷갈리지 않게 바깥 표 이름을 직접 적는다.
const duplicated = sql<boolean>`exists (select 1 from ats_applications d
  where d.posting_id = ats_applications.posting_id and d.id <> ats_applications.id and d.status = 'received'
    and (d.email_key = ats_applications.email_key or d.phone_key = ats_applications.phone_key))`;

// 아직 평가를 내지 않은 면접관 수. 단계를 옮기면 이들의 배정이 끝난다.
export const waitingCount = sql<number>`(select count(*)::int from ats_interview_assignments m
  where m.application_id = ats_applications.id and m.ended_at is null
    and not exists (select 1 from ats_evaluations e where e.assignment_id = m.id))`;
// 배정이 끝난 면접관의 평가는 세지 않는다. 면접 단계로 되돌아온 지원자는 다시 배정해야 하기 때문이다(V5).
export const submittedCount = sql<number>`(select count(*)::int from ats_evaluations e
  join ats_interview_assignments m on m.id = e.assignment_id
  where m.application_id = ats_applications.id and m.ended_at is null)`;

const CARD = {
  id: atsApplications.id,
  sealed: atsApplications.sealed,
  stage: atsApplications.stage,
  version: atsApplications.stageVersion,
  receivedAt: atsApplications.receivedAt,
  viewedAt: atsApplications.firstViewedAt,
  emailConfirmed: sql<boolean>`email_confirmed_at is not null`,
  duplicated,
  waiting: waitingCount,
  submitted: submittedCount,
};
type Sealed = { id: string; sealed: Envelope; viewedAt: Date | null };
// 이름만 풀고 연락처와 답변은 내보내지 않는다(G2).
async function named<T extends Sealed>(tx: Tx, rows: T[]) {
  const tenant = (await getTenant(tx)).id;
  const keys = rows.length > 0 ? keysOrRefuse() : null;
  return rows.map(({ sealed, viewedAt, ...row }) => ({
    ...row,
    unread: viewedAt === null,
    name: open<Answers>(sealed, tenant, [row.id, "application"], keys as Keys).name,
  }));
}

async function stageCounts(tx: Tx, postingId: string) {
  const counts = await tx
    .select({ stage: atsApplications.stage, n: sql<number>`count(*)::int` })
    .from(atsApplications)
    .where(eq(atsApplications.postingId, postingId))
    .groupBy(atsApplications.stage);
  return {
    byStage: Object.fromEntries(counts.map((r) => [r.stage, r.n])) as Partial<
      Record<Stage, number>
    >,
    total: counts.reduce((sum, r) => sum + r.n, 0),
  };
}

// 단계별 보드(W3). 불합격은 목록에서만 보고, 단계마다 최근에 접수한 사람부터 BOARD_MAX명을 보인다.
export async function applicantBoard(tx: Tx, postingId: string) {
  const posting = await reviewPosting(tx, postingId, "ats.application.list");
  const rows = await tx
    .select(CARD)
    .from(atsApplications)
    .where(
      sql`${atsApplications.id} in (select r.id from (
        select a.id, row_number() over (partition by a.stage order by a.received_at desc, a.id) as n
        from ats_applications a where a.posting_id = ${posting.id} and a.stage <> 'rejected') r
      where r.n <= ${BOARD_MAX})`,
    )
    .orderBy(desc(atsApplications.receivedAt), asc(atsApplications.id));
  return { ...(await stageCounts(tx, posting.id)), applicants: await named(tx, rows) };
}

export async function listApplicants(
  tx: Tx,
  postingId: string,
  filter: { stage?: string; unread?: boolean; page?: number } = {},
) {
  const posting = await reviewPosting(tx, postingId, "ats.application.list");
  const stage = filter.stage && hasOption(STAGES, filter.stage) ? (filter.stage as Stage) : null;
  const unread = filter.unread === true;
  const { byStage, total } = await stageCounts(tx, postingId);
  const where = and(
    eq(atsApplications.postingId, postingId),
    stage ? eq(atsApplications.stage, stage) : undefined,
    unread ? isNull(atsApplications.firstViewedAt) : undefined,
  );
  const [{ matching }] = await tx
    .select({ matching: sql<number>`count(*)::int` })
    .from(atsApplications)
    .where(where);
  const pages = Math.max(1, Math.ceil(matching / PAGE));
  const wanted = Number.isInteger(filter.page) ? (filter.page as number) : 1;
  const page = Math.min(Math.max(wanted, 1), pages);
  const rows = await tx
    .select({
      ...CARD,
      files: sql<number>`(select count(*)::int from ats_application_files f where f.application_id = ats_applications.id)`,
    })
    .from(atsApplications)
    .where(where)
    .orderBy(desc(atsApplications.receivedAt), asc(atsApplications.id))
    .limit(PAGE)
    .offset((page - 1) * PAGE);
  return {
    posting: { id: posting.id, title: posting.title, status: posting.status },
    stage,
    unread,
    page,
    pages,
    total,
    byStage,
    applicants: await named(tx, rows),
  };
}

// 보던 순서에서 앞뒤 지원자(W5). 단계를 옮기거나 읽어서 조건을 벗어나도 지금 지원자는 자리를 지킨다.
export async function applicantNeighbors(
  tx: Tx,
  postingId: string,
  id: string,
  filter: { stage?: string; unread?: boolean } = {},
) {
  const posting = await reviewPosting(tx, postingId, "ats.application.view");
  const stage = filter.stage && hasOption(STAGES, filter.stage) ? (filter.stage as Stage) : null;
  const unread = filter.unread === true;
  const { rows } = await tx.execute<{
    previous: string | null;
    next: string | null;
    position: number;
    total: number;
  }>(sql`select previous, next, position, total from (
      select a.id, lag(a.id) over w as previous, lead(a.id) over w as next,
        (row_number() over w)::int as position, (count(*) over ())::int as total
      from ats_applications a
      where a.posting_id = ${posting.id} and (a.id = ${id}::uuid or (
        (${stage}::text is null or a.stage = ${stage}::text)
        and (not ${unread}::boolean or a.first_viewed_at is null)))
      window w as (order by a.received_at desc, a.id)
    ) r where r.id = ${id}::uuid`);
  if (!rows[0]) throw notFound();
  return { stage, unread, ...rows[0] };
}

async function readable(tx: Tx, id: string, action: string) {
  await requireRead(tx);
  const [row] = UUID_RE.test(id)
    ? await tx.select().from(atsApplications).where(eq(atsApplications.id, id))
    : [];
  // 볼 수 없는 지원서는 있는지도 알리지 않는다.
  if (!row) throw notFound();
  await reviewPosting(tx, row.postingId, action);
  return row;
}

type FileInfo = { name: string; omitted: string[]; pages: { width: number; height: number }[] };

export async function openFiles(tx: Tx, id: string, tenant: string, keys: Keys) {
  const files = await tx
    .select()
    .from(atsApplicationFiles)
    .where(eq(atsApplicationFiles.applicationId, id))
    .orderBy(asc(atsApplicationFiles.fileNo));
  return files.map((f) => {
    const info = open<FileInfo>(f.sealed, tenant, [id, "file", f.fileNo], keys);
    return {
      no: f.fileNo,
      name: info.name,
      omitted: info.omitted,
      pages: info.pages.map(({ width, height }) => ({ width, height })),
    };
  });
}

export async function viewApplicant(tx: Tx, given: string) {
  const row = await readable(tx, given, "ats.application.view");
  const { id } = row;
  const keys = keysOrRefuse();
  const tenant = (await getTenant(tx)).id;
  const answers = open<Answers>(row.sealed, tenant, [id, "application"], keys);
  // 낼 때 본 공고의 항목으로 보여 준다(G5).
  const [revision] = await tx
    .select({ content: atsPostingRevisions.content })
    .from(atsPostingRevisions)
    .where(
      and(
        eq(atsPostingRevisions.postingId, row.postingId),
        eq(atsPostingRevisions.version, row.postingVersion),
      ),
    );
  const [posting] = await tx
    .select({ id: atsPostings.id, title: atsPostings.title })
    .from(atsPostings)
    .where(eq(atsPostings.id, row.postingId));
  const files = await openFiles(tx, id, tenant, keys);
  const events = await tx
    .select()
    .from(atsApplicationEvents)
    .where(eq(atsApplicationEvents.applicationId, id))
    .orderBy(desc(atsApplicationEvents.version));
  const same = await tx
    .select({ id: atsApplications.id, receivedAt: atsApplications.receivedAt })
    .from(atsApplications)
    .where(
      and(
        eq(atsApplications.postingId, row.postingId),
        sql`${atsApplications.id} <> ${id}`,
        sql`(${atsApplications.emailKey} = ${row.emailKey} or ${atsApplications.phoneKey} = ${row.phoneKey})`,
      ),
    )
    .orderBy(desc(atsApplications.receivedAt))
    .limit(20);
  await tx.execute(sql`select public.app_ats_mark_viewed(${id}::uuid)`);
  await recordAudit(tx, {
    action: "ats.application.view",
    targetType: "ats_application",
    targetId: id,
    detail: { postingId: row.postingId },
  });
  return {
    id,
    posting,
    form: revision?.content.form ?? null,
    answers,
    stage: row.stage,
    version: row.stageVersion,
    emailConfirmed: row.emailConfirmedAt !== null,
    receivedAt: row.receivedAt,
    decidedAt: row.decidedAt,
    files,
    duplicates: same,
    history: events.map((e) => ({
      version: e.version,
      from: e.fromStage,
      to: e.toStage,
      at: e.createdAt,
      reason: e.reason
        ? open<{ reason: string }>(e.reason, tenant, [id, "event", e.version], keys).reason
        : null,
    })),
  };
}

// 첨부는 맡은 HR과 배정이 살아 있는 면접관이 연다.
async function readableFile(tx: Tx, id: string) {
  await requireSubscribed(tx, "ats");
  if (UUID_RE.test(id)) {
    const [mine] = await tx
      .select()
      .from(atsApplications)
      .where(
        and(
          eq(atsApplications.id, id),
          sql`${atsApplications.id} = any(public.app_ats_interview_applications())`,
        ),
      );
    if (mine) return mine;
  }
  return readable(tx, id, "ats.application.file");
}

// 첨부 한 쪽. 같은 파일을 넘겨 볼 때마다 기록이 쌓이지 않게, 기록할지는 부르는 쪽이 정한다(G12).
export async function applicantPage(
  tx: Tx,
  given: string,
  fileNo: number,
  page: number,
  record: boolean,
) {
  if (!Number.isInteger(fileNo) || !Number.isInteger(page)) throw notFound();
  const row = await readableFile(tx, given);
  const { id } = row;
  const [found] = await tx
    .select({ sealed: atsApplicationPages.sealed })
    .from(atsApplicationPages)
    .where(
      and(
        eq(atsApplicationPages.applicationId, id),
        eq(atsApplicationPages.fileNo, fileNo),
        eq(atsApplicationPages.page, page),
      ),
    );
  if (!found) throw notFound();
  const image = unseal(
    found.sealed,
    (await getTenant(tx)).id,
    [id, "page", fileNo, page],
    keysOrRefuse(),
  );
  if (record) {
    await recordAudit(tx, {
      action: "ats.application.file",
      targetType: "ats_application",
      targetId: id,
      detail: { postingId: row.postingId, fileNo },
    });
  }
  return image;
}

export async function moveApplicants(
  tx: Tx,
  postingId: string,
  targets: { id: string; version: number }[],
  to: string,
  reason = "",
) {
  await reviewPosting(tx, postingId, "ats.application.move");
  if (!hasOption(STAGES, to)) throw invalid("옮길 단계를 선택해 주세요.");
  const stage = to as Stage;
  const ids = [...new Set(targets.map((x) => x.id))].sort();
  if (ids.length === 0) throw invalid("옮길 지원자를 선택해 주세요.");
  if (ids.length > MOVE_MAX) throw invalid(`한 번에 ${MOVE_MAX}명까지 옮길 수 있습니다.`);
  if (ids.length !== targets.length || !ids.every((id) => UUID_RE.test(id))) {
    throw invalid("옮길 지원자를 다시 선택해 주세요.");
  }
  const why = clean(reason, "이유", 500, true);
  const rows = await tx
    .select({
      id: atsApplications.id,
      stage: atsApplications.stage,
      version: atsApplications.stageVersion,
    })
    .from(atsApplications)
    .where(and(eq(atsApplications.postingId, postingId), inArray(atsApplications.id, ids)));
  if (rows.length !== ids.length) throw notFound();
  const now = new Map(rows.map((r) => [r.id, r]));
  for (const { id, version } of targets) {
    const row = now.get(id);
    if (row?.version !== version) throw moved();
    if (row.stage === stage) {
      throw invalid(`이미 "${STAGES[stage]}" 단계인 지원자가 있습니다. 선택을 확인해 주세요.`);
    }
    if (stage === "passed" && row.stage !== "final") {
      throw invalid("합격은 최종 단계의 지원자만 표시할 수 있습니다. 먼저 최종으로 옮겨 주세요.");
    }
    if (needsReason(row.stage, stage) && !why) {
      throw invalid("앞 단계로 되돌리거나 결과를 바꾸려면 이유를 적어 주세요.");
    }
  }
  const tenant = (await getTenant(tx)).id;
  const keys = why ? keysOrRefuse() : null;
  // 여러 사람이 함께 옮겨도 서로 기다리다 멈추지 않게 같은 순서로 처리한다.
  for (const id of ids) {
    const row = now.get(id) as (typeof rows)[number];
    const version = row.version + 1;
    try {
      await tx.insert(atsApplicationEvents).values({
        applicationId: id,
        version,
        fromStage: row.stage,
        toStage: stage,
        reason: keys ? sealJson({ reason: why }, tenant, [id, "event", version], keys) : null,
      });
    } catch (error) {
      const e = error as { code?: string; cause?: { code?: string } };
      if (["40001", "23505"].includes(String(e.cause?.code ?? e.code))) throw moved();
      throw error;
    }
    await recordAudit(tx, {
      action: "ats.application.move",
      targetType: "ats_application",
      targetId: id,
      detail: { postingId, from: row.stage, to: stage },
    });
    // 면접 단계를 벗어나면 DB가 배정을 끝낸다. 누구의 열람이 언제 끝났는지 남긴다(V9).
    if (row.stage !== "interview") continue;
    const ended = await tx
      .select({ id: atsInterviewAssignments.id, userId: atsInterviewAssignments.userId })
      .from(atsInterviewAssignments)
      .where(
        and(
          eq(atsInterviewAssignments.applicationId, id),
          sql`${atsInterviewAssignments.endedAt} = now()`,
        ),
      );
    for (const x of ended) {
      await recordAudit(tx, {
        action: "ats.interview.end",
        targetType: "ats_application",
        targetId: id,
        detail: { postingId, assignmentId: x.id, userId: x.userId, by: "stage" },
      });
    }
  }
  return ids.length;
}
