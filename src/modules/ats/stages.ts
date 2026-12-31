// 2-3h-2 공고마다 정하는 전형 단계(PRD 5.2 v1.30.111, N3·N4·S1·S3·S5). DB(0067)가 같은 규칙을 다시 막는다.
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { hasOption } from "@/lib/input";
import { recordAudit } from "@/modules/auth";
import { reviewPosting } from "./applicants";
import {
  activeStages,
  FIXED_STAGES,
  type PostingStage,
  STAGE_KINDS,
  STAGE_LIMITS,
  type StageKind,
} from "./labels";
import { atsApplications, atsInterviewPlans, atsPostingStages } from "./schema";
import { AtsError, clean, invalid } from "./service";

const stale = () =>
  new AtsError(
    "CONFLICT",
    "그사이 전형 단계나 지원자의 단계가 바뀌었습니다. 새로 고쳐 확인한 뒤 다시 시도해 주세요.",
  );

// 볼 수 없는 공고면 비어 있다.
export async function readStages(tx: Tx, postingId: string) {
  const [row] = await tx
    .select({ stages: atsPostingStages.stages, version: atsPostingStages.version })
    .from(atsPostingStages)
    .where(eq(atsPostingStages.postingId, postingId));
  return row ?? { stages: [], version: 0 };
}

// 거쳐 간 지원자나 배정이 있어 지우거나 종류를 바꿀 수 없는 단계와, 지금 있는 인원
async function usage(tx: Tx, postingId: string, stages: PostingStage[]) {
  const counts = await tx
    .select({ stage: atsApplications.stage, n: sql<number>`count(*)::int` })
    .from(atsApplications)
    .where(eq(atsApplications.postingId, postingId))
    .groupBy(atsApplications.stage);
  const { rows } = await tx.execute<{ stage: string | null; round: number | null }>(
    sql`select distinct s.stage, null::integer as round from ats_application_events e
        join ats_applications a on a.id = e.application_id
        cross join lateral (values (e.from_stage), (e.to_stage)) s(stage)
        where a.posting_id = ${postingId}
      union select distinct null::text, round from ats_interview_assignments where posting_id = ${postingId}`,
  );
  const here = new Map(counts.map((x) => [x.stage, x.n]));
  const seen = new Set(rows.map((r) => r.stage));
  const rounds = new Set(rows.map((r) => r.round));
  return new Map(
    stages.map((s) => {
      const count = here.get(s.id) ?? 0;
      const assigned = s.round !== undefined && rounds.has(s.round);
      return [s.id, { count, used: count > 0 || seen.has(s.id) || assigned }];
    }),
  );
}

export async function stageEditor(tx: Tx, postingId: string) {
  const posting = await reviewPosting(tx, postingId, "ats.posting.stages");
  const { stages, version } = await readStages(tx, posting.id);
  const used = await usage(tx, posting.id, stages);
  return {
    postingId: posting.id,
    status: posting.status,
    version,
    stages: activeStages(stages).map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      count: used.get(s.id)?.count ?? 0,
      used: used.get(s.id)?.used ?? false,
    })),
  };
}

// input은 화면에 보이는 순서다. 새 단계는 id가 비어 있고, 빠진 단계는 지운다(이력이 있으면 쓰지 않게만 한다).
export async function setStages(
  tx: Tx,
  postingId: string,
  version: number,
  input: { id: string; name: string; kind: string }[],
) {
  const posting = await reviewPosting(tx, postingId, "ats.posting.stages");
  if (posting.status === "ended") {
    throw new AtsError("CONFLICT", "종료한 공고의 전형 단계는 바꿀 수 없습니다.");
  }
  const saved = await readStages(tx, posting.id);
  if (saved.version !== version) throw stale();
  const before = new Map(activeStages(saved.stages).map((s) => [s.id, s]));
  const used = await usage(tx, posting.id, saved.stages);
  if (input.length === 0) throw invalid("접수와 합격 사이에 단계를 하나 이상 두어 주세요.");
  if (input.length > STAGE_LIMITS.count) {
    throw invalid(`접수와 합격 사이의 단계는 ${STAGE_LIMITS.count}개까지 만들 수 있습니다.`);
  }
  // 지운 면접의 번호가 평가 항목의 "쓰지 않는 면접"에 남아 있을 수 있어 그 번호도 다시 쓰지 않는다.
  const [plan] = await tx
    .select({ items: atsInterviewPlans.items })
    .from(atsInterviewPlans)
    .where(eq(atsInterviewPlans.postingId, posting.id));
  let round = Math.max(
    0,
    ...saved.stages.map((s) => s.round ?? 0),
    ...(plan?.items ?? []).flatMap((item) => item.skip ?? []),
  );
  const next: PostingStage[] = input.map((x) => {
    const name = clean(x.name, "단계 이름", STAGE_LIMITS.name);
    if (!name) throw invalid("이름이 없는 단계가 있습니다. 단계 이름을 적어 주세요.");
    if (Object.values(FIXED_STAGES).includes(name)) {
      throw invalid(`"${name}"은(는) 늘 있는 단계라 다른 이름을 적어 주세요.`);
    }
    if (!hasOption(STAGE_KINDS, x.kind)) throw invalid(`"${name}" 단계의 종류를 선택해 주세요.`);
    const kind = x.kind as StageKind;
    const old = x.id ? before.get(x.id) : undefined;
    if (x.id && !old) throw stale();
    if (old && old.kind !== kind && used.get(old.id)?.used) {
      throw invalid(
        `"${old.name}"은(는) 지원자가 거쳐 갔거나 면접관을 배정한 단계라 종류를 바꿀 수 없습니다. 새 단계를 만들어 주세요.`,
      );
    }
    return {
      id: old?.id ?? `s-${randomUUID()}`,
      name,
      kind,
      ...(kind === "interview" ? { round: old?.round ?? ++round } : {}),
    };
  });
  if (new Set(next.map((s) => s.id)).size !== next.length) throw stale();
  if (new Set(next.map((s) => s.name)).size !== next.length) {
    throw invalid("단계 이름이 서로 달라야 합니다.");
  }
  if (next.filter((s) => s.kind === "interview").length > STAGE_LIMITS.interviews) {
    throw invalid(`면접 단계는 ${STAGE_LIMITS.interviews}개까지 만들 수 있습니다.`);
  }
  const kept = new Set(next.map((s) => s.id));
  const removed = [...before.values()].filter((s) => !kept.has(s.id));
  for (const s of removed) {
    const count = used.get(s.id)?.count ?? 0;
    if (count > 0) {
      throw invalid(
        `"${s.name}"에 지원자가 ${count}명 있어 지울 수 없습니다. 먼저 다른 단계로 옮겨 주세요.`,
      );
    }
  }
  const stages = [
    ...next,
    ...saved.stages.filter((s) => s.retired),
    ...removed.filter((s) => used.get(s.id)?.used).map((s) => ({ ...s, retired: true as const })),
  ];
  if (stages.length > STAGE_LIMITS.kept || round > 99) {
    throw invalid("이 공고에서 만들고 지운 단계가 너무 많습니다. 있는 단계의 이름을 고쳐 주세요.");
  }
  const text = (list: PostingStage[]) =>
    JSON.stringify(list.map((s) => [s.id, s.name, s.kind, s.retired === true]));
  if (text(stages) === text(saved.stages)) throw invalid("바뀐 내용이 없습니다.");
  const rows = await tx
    .update(atsPostingStages)
    .set({ stages, version: version + 1 })
    .where(and(eq(atsPostingStages.postingId, posting.id), eq(atsPostingStages.version, version)))
    .returning({ version: atsPostingStages.version })
    .catch((error) => {
      // 확인한 뒤 지원자가 그 단계로 왔으면 DB가 막는다.
      const e = error as { code?: string; cause?: { code?: string } };
      throw (e.cause?.code ?? e.code) === "23514" ? stale() : error;
    });
  if (rows.length === 0) throw stale();
  await recordAudit(tx, {
    action: "ats.posting.stages",
    targetType: "ats_posting",
    targetId: posting.id,
    detail: {
      version: version + 1,
      before: [...before.values()].map((s) => s.name),
      after: next.map((s) => s.name),
    },
  });
  return { published: posting.status === "published" || posting.status === "closed" };
}
