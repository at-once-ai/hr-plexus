// 2-3a 채용 공고(PRD 5.2, v1.30.98 R4·R6·R7).
// - 작성·수정·게시·마감·종료: 전사 HR은 전체, 지정 범위 HR은 맡은 조직과 하위(오늘 조직도).
// - 조회: 위와 같고 경영진은 전사를 읽기만 한다. 리더·구성원·시스템 관리자는 볼 수 없다.
// - 보관 기간 설정: 전사 HR. DB 정책과 트리거(0062)가 같은 규칙을 다시 막는다.
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { hasOption, isCalendarDate } from "@/lib/input";
import { AccessDeniedError, recordAudit } from "@/modules/auth";
import { loadOrgNames, orgChartOrder } from "@/modules/core-hr";
import { codes } from "@/modules/core-hr/schema";
import { headcountVacancies, listJobProfiles } from "@/modules/hris";
import { isSubscribed, requireSubscribed } from "@/modules/subscription";
import {
  type ApplicationForm,
  CONTENT_KEYS,
  CONTENT_LABELS,
  contentText,
  DEFAULT_FORM,
  EMPLOYMENT_TYPES,
  FIELD_USES,
  FORM_FIELD_KEYS,
  FORM_FIELDS,
  MAX_QUESTIONS,
  type PostingContent,
  RETENTION,
} from "./labels";
import { atsPostingRevisions, atsPostings, atsSettings } from "./schema";
import { blockedQuestion, checkWording, INVISIBLE } from "./wording";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LIST = 300;

export class AtsError extends Error {
  readonly code: "INVALID_INPUT" | "NOT_FOUND" | "CONFLICT";
  constructor(code: AtsError["code"], message: string) {
    super(message);
    this.name = "AtsError";
    this.code = code;
  }
}
const invalid = (message: string) => new AtsError("INVALID_INPUT", message);
const stale = () =>
  new AtsError(
    "CONFLICT",
    "그사이 다른 사람이 이 공고를 바꿨습니다. 새로 고쳐 내용을 확인한 뒤 다시 시도해 주세요.",
  );

// ---- 권한 ----

export async function atsAccess(tx: Tx) {
  const res = await tx.execute<{
    actor: boolean;
    all: boolean;
    exec: boolean;
    orgs: string[] | null;
    today: string;
  }>(
    sql`select public.app_ats_actor() as actor,
      (public.app_is_system() or public.app_has_role('hr', true)) as "all",
      public.app_has_role('executive') as exec,
      public.app_ats_write_orgs() as orgs,
      public.app_today()::text as today`,
  );
  const { actor, all, exec, orgs, today } = res.rows[0];
  const canWrite = actor && (orgs === null || orgs.length > 0);
  return {
    canRead: canWrite || (actor && exec),
    canWrite,
    canSetRetention: actor && all,
    writes: (orgId: string) => actor && (orgs === null || orgs.includes(orgId)),
    today,
  };
}

async function requireRead(tx: Tx) {
  await requireSubscribed(tx, "ats");
  const access = await atsAccess(tx);
  if (!access.canRead) {
    throw new AccessDeniedError("채용 공고는 HR 담당자와 경영진만 볼 수 있습니다.", {
      action: "ats.posting.view",
    });
  }
  return access;
}

async function requireWrite(tx: Tx, orgId: string, action: string) {
  const access = await requireRead(tx);
  if (!access.writes(orgId)) {
    throw new AccessDeniedError(
      "이 조직의 채용 공고는 전사 HR 또는 담당 범위 HR만 바꿀 수 있습니다.",
      { action, targetType: "org", targetId: orgId },
    );
  }
  return access;
}

// ---- 입력 확인 ----

function clean(value: string, label: string, max: number, multiline = false) {
  const text = (multiline ? value.replace(/\r\n?/g, "\n") : value).trim();
  // 폭 없는 문자만 있으면 빈 값이다(제목이 보이지 않는 공고 방지).
  if (!text.replace(INVISIBLE, "").trim()) return "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 제어 문자를 거부하는 검사
  if ((multiline ? /[\u0000-\u0008\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(text)) {
    throw invalid(`${label}에 사용할 수 없는 문자가 있습니다.`);
  }
  if (text.length > max) {
    throw invalid(`${label}은(는) ${max.toLocaleString("ko-KR")}자까지 입력할 수 있습니다.`);
  }
  return text;
}

function cleanLines(values: string[], label: string) {
  const lines = values.map((v) => clean(v.replace(/\t/g, " "), label, 300)).filter(Boolean);
  if (lines.length > 30) throw invalid(`${label}은(는) 30줄까지 입력할 수 있습니다.`);
  return lines;
}

function checkForm(form: ApplicationForm): ApplicationForm {
  const fields = Object.fromEntries(
    FORM_FIELD_KEYS.map((key) => {
      if (!hasOption(FIELD_USES, form[key])) {
        throw invalid(`${FORM_FIELDS[key]} 항목의 사용 여부를 다시 선택해 주세요.`);
      }
      return [key, form[key]];
    }),
  ) as Omit<ApplicationForm, "questions">;
  const questions = form.questions.flatMap((q) => {
    const label = clean(q.label, "지원자에게 물을 질문", 200);
    if (!label) return [];
    const blocked = blockedQuestion(label);
    if (blocked) {
      throw invalid(
        `"${label}" 질문은 만들 수 없습니다. "${blocked.found}" 표현이 지원서에서 받지 않는 정보(${blocked.label})에 해당합니다.`,
      );
    }
    return [{ label, long: q.long === true, required: q.required === true }];
  });
  if (questions.length > MAX_QUESTIONS) {
    throw invalid(`질문은 ${MAX_QUESTIONS}개까지 만들 수 있습니다.`);
  }
  return { ...fields, questions };
}

function checkContent(input: PostingContent): PostingContent {
  const title = clean(input.title, "공고 제목", 100);
  if (!title) throw invalid("공고 제목을 입력해 주세요.");
  if (!hasOption(EMPLOYMENT_TYPES, input.employmentType)) {
    throw invalid("고용 형태를 선택해 주세요.");
  }
  if (!Number.isInteger(input.headcount) || input.headcount < 1 || input.headcount > 1000) {
    throw invalid("모집 인원은 1~1,000 사이의 숫자로 입력해 주세요.");
  }
  const { closesOn } = input;
  if (
    closesOn !== null &&
    (!isCalendarDate(closesOn) || closesOn < "1970-01-01" || closesOn > "2100-12-31")
  ) {
    throw invalid("접수 마감일이 올바르지 않습니다.");
  }
  return {
    title,
    employmentType: input.employmentType,
    headcount: input.headcount,
    workLocation: clean(input.workLocation, "근무지", 200),
    summary: clean(input.summary, "직무 소개", 1000, true),
    responsibilities: cleanLines(input.responsibilities, "주요 업무"),
    requirements: cleanLines(input.requirements, "자격요건"),
    preferred: cleanLines(input.preferred, "우대사항"),
    conditions: clean(input.conditions, "근로조건", 2000, true),
    process: clean(input.process, "전형 절차", 1000, true),
    closesOn,
    form: checkForm(input.form),
  };
}

// 게시하려면 지원자가 판단하는 데 필요한 내용이 있어야 한다.
export function missingForPublish(content: PostingContent) {
  return (["workLocation", "summary", "responsibilities", "conditions"] as const)
    .filter((key) => content[key].length === 0)
    .map((key) => CONTENT_LABELS[key]);
}

function assertPublishable(content: PostingContent, today: string) {
  const missing = missingForPublish(content);
  if (missing.length > 0) throw invalid(`게시하려면 ${missing.join(", ")}을(를) 채워 주세요.`);
  if (content.closesOn && content.closesOn < today) {
    throw invalid("접수 마감일이 이미 지났습니다. 날짜를 고쳐 주세요.");
  }
}

const contentOf = (row: PostingContent): PostingContent =>
  Object.fromEntries(CONTENT_KEYS.map((key) => [key, row[key]])) as PostingContent;

const changedKeys = (a: PostingContent, b: PostingContent) =>
  // 표시용 글은 빈 값도 "없음"이라 비교에 쓰지 않는다. 지원서 항목만 저장 순서가 달라질 수 있어 글로 견준다.
  CONTENT_KEYS.filter((key) =>
    key === "form"
      ? contentText(a, key) !== contentText(b, key)
      : JSON.stringify(a[key]) !== JSON.stringify(b[key]),
  );

export const postingWording = (content: PostingContent) =>
  checkWording([
    content.title,
    content.workLocation,
    content.summary,
    ...content.responsibilities,
    ...content.requirements,
    ...content.preferred,
    content.conditions,
    content.process,
    ...content.form.questions.map((q) => q.label),
  ]);

// ---- 공고 쓰기 ----

async function checkPlacement(
  tx: Tx,
  input: { orgId: string; jobCodeId: string | null },
  today: string,
) {
  if (!(await orgChartOrder(tx, today)).some((o) => o.id === input.orgId)) {
    throw new AtsError("NOT_FOUND", "오늘 조직도에 있는 조직만 선택할 수 있습니다.");
  }
  if (input.jobCodeId) {
    const [job] = await tx
      .select({ id: codes.id })
      .from(codes)
      .where(and(eq(codes.id, input.jobCodeId), eq(codes.kind, "job")));
    if (!job) throw new AtsError("NOT_FOUND", "Core HR에 등록된 직무를 선택해 주세요.");
  }
}

function checkIds(input: { orgId: string; jobCodeId: string | null }) {
  if (!UUID_RE.test(input.orgId)) throw invalid("조직을 선택해 주세요.");
  if (input.jobCodeId !== null && !UUID_RE.test(input.jobCodeId)) {
    throw invalid("직무를 다시 선택해 주세요.");
  }
}

export type PostingInput = PostingContent & { orgId: string; jobCodeId: string | null };

export async function createPosting(tx: Tx, input: PostingInput & { planId?: string | null }) {
  checkIds(input);
  const content = checkContent(input);
  const { orgId, jobCodeId } = input;
  const { today } = await requireWrite(tx, orgId, "ats.posting.create");
  await checkPlacement(tx, input, today);
  // 결원에서 시작했어도 조직이나 직무를 바꿨으면 그 결원과 잇지 않는다.
  const plan = input.planId
    ? (await openVacancies(tx)).vacancies.find((v) => v.planId === input.planId)
    : undefined;
  const linked =
    plan && plan.orgId === orgId && (plan.jobCodeId === null || plan.jobCodeId === jobCodeId);
  const headcountPlanId = linked ? plan.planId : null;
  const [row] = await tx
    .insert(atsPostings)
    .values({ orgId, jobCodeId, headcountPlanId, ...content })
    .returning({ id: atsPostings.id });
  await recordAudit(tx, {
    action: "ats.posting.create",
    targetType: "ats_posting",
    targetId: row.id,
    detail: { orgId, jobCodeId, headcountPlanId },
  });
  return { id: row.id, planDropped: Boolean(input.planId) && !linked };
}

async function openPosting(tx: Tx, id: string, version: number, action: string) {
  if (!UUID_RE.test(id)) throw invalid("공고를 다시 선택해 주세요.");
  await requireRead(tx);
  const [row] = await tx.select().from(atsPostings).where(eq(atsPostings.id, id));
  if (!row) throw new AtsError("NOT_FOUND", "채용 공고를 찾을 수 없습니다.");
  const { today } = await requireWrite(tx, row.orgId, action);
  if (row.version !== version) throw stale();
  return { row, today };
}

async function change(
  tx: Tx,
  row: { id: string; version: number },
  set: Partial<typeof atsPostings.$inferInsert>,
) {
  const rows = await tx
    .update(atsPostings)
    .set({ ...set, version: row.version + 1 })
    .where(and(eq(atsPostings.id, row.id), eq(atsPostings.version, row.version)))
    .returning({ retentionDays: atsPostings.retentionDays });
  if (rows.length === 0) throw stale();
  return rows[0];
}

export async function updatePosting(
  tx: Tx,
  id: string,
  version: number,
  input: PostingInput & { reason?: string; fairChange?: boolean },
) {
  const content = checkContent(input);
  const { row, today } = await openPosting(tx, id, version, "ats.posting.update");
  const changed = changedKeys(contentOf(row), content);
  let detail = {};
  if (row.status === "draft") {
    checkIds(input);
    const { orgId, jobCodeId } = input;
    await requireWrite(tx, orgId, "ats.posting.update");
    await checkPlacement(tx, input, today);
    const moved = orgId !== row.orgId || jobCodeId !== row.jobCodeId;
    await change(tx, row, {
      ...content,
      orgId,
      jobCodeId,
      ...(moved ? { headcountPlanId: null } : {}),
    });
    if (moved) {
      detail = {
        before: { orgId: row.orgId, jobCodeId: row.jobCodeId, planId: row.headcountPlanId },
        after: { orgId, jobCodeId, planId: null },
      };
    }
  } else if (row.status === "published") {
    if (changed.length === 0) throw invalid("바뀐 내용이 없습니다.");
    assertPublishable(content, today);
    const reason = clean(input.reason ?? "", "바꾼 이유", 200);
    if (!reason) throw invalid("게시한 공고를 고치려면 바꾼 이유를 적어 주세요.");
    if (!input.fairChange) {
      throw invalid("지원자에게 불리한 변경이 아닌지 확인하고 체크해 주세요.");
    }
    await change(tx, row, { ...content, changeReason: reason });
    detail = { fairChange: true };
  } else {
    throw new AtsError("CONFLICT", "마감하거나 종료한 공고는 고칠 수 없습니다.");
  }
  // 공고 문구와 사유는 감사 로그에 옮기지 않는다. 내용은 변경 이력에 있다.
  await recordAudit(tx, {
    action: "ats.posting.update",
    targetType: "ats_posting",
    targetId: id,
    detail: { status: row.status, version: row.version + 1, changed, ...detail },
  });
}

const STEPS = {
  publish: { from: "draft", to: "published", message: "작성 중인 공고만 게시할 수 있습니다." },
  close: { from: "published", to: "closed", message: "게시한 공고만 마감할 수 있습니다." },
  end: { from: "closed", to: "ended", message: "마감한 공고만 종료할 수 있습니다." },
} as const;
export type PostingStep = keyof typeof STEPS;

// 게시할 때는 화면에서 확인한 보관 기간(seenDays)을 함께 받는다. 게시하면 그 기간이 고정된다.
export async function movePosting(
  tx: Tx,
  id: string,
  version: number,
  step: PostingStep,
  seenDays?: number,
) {
  const action = `ats.posting.${step}`;
  const { row, today } = await openPosting(tx, id, version, action);
  const { from, to, message } = STEPS[step];
  if (row.status !== from) throw new AtsError("CONFLICT", message);
  if (step === "publish") {
    assertPublishable(contentOf(row), today);
    // 작성한 뒤 조직이 없어졌을 수 있다.
    await checkPlacement(tx, row, today);
  }
  const { retentionDays } = await change(tx, row, { status: to });
  if (step === "publish" && retentionDays !== seenDays) {
    throw new AtsError(
      "CONFLICT",
      `그사이 보관 기간 설정이 ${retentionDays}일로 바뀌었습니다. 새로 고쳐 확인한 뒤 게시해 주세요.`,
    );
  }
  await recordAudit(tx, {
    action,
    targetType: "ats_posting",
    targetId: id,
    detail: { orgId: row.orgId, version: row.version + 1 },
  });
}

export async function deleteDraft(tx: Tx, id: string, version: number) {
  const { row } = await openPosting(tx, id, version, "ats.posting.delete");
  if (row.status !== "draft") {
    throw new AtsError("CONFLICT", "게시한 적 있는 공고는 지울 수 없습니다.");
  }
  const gone = await tx
    .delete(atsPostings)
    .where(and(eq(atsPostings.id, id), eq(atsPostings.version, version)))
    .returning({ id: atsPostings.id });
  if (gone.length === 0) throw stale();
  await recordAudit(tx, {
    action: "ats.posting.delete",
    targetType: "ats_posting",
    targetId: id,
    detail: { orgId: row.orgId },
  });
}

// ---- 조회 ----

const jobNames = async (tx: Tx) =>
  tx
    .select({ id: codes.id, code: codes.code, name: codes.name })
    .from(codes)
    .where(eq(codes.kind, "job"))
    .orderBy(asc(codes.code));

// 정원 결원은 HRIS를 함께 구독할 때만 쓸 수 있다.
async function openVacancies(tx: Tx) {
  if (!(await isSubscribed(tx, "hris"))) return { vacancies: [], truncated: false };
  return headcountVacancies(tx);
}

export async function listPostings(tx: Tx) {
  const access = await requireRead(tx);
  const orgs = await loadOrgNames(tx);
  const jobs = new Map((await jobNames(tx)).map((j) => [j.id, j.name]));
  const found = await tx
    .select()
    .from(atsPostings)
    .orderBy(
      sql`array_position(array['draft','published','closed','ended'], ${atsPostings.status})`,
      desc(atsPostings.updatedAt),
      asc(atsPostings.id),
    )
    .limit(MAX_LIST + 1);
  const postings = found.slice(0, MAX_LIST).map((p) => ({
    id: p.id,
    title: p.title,
    status: p.status,
    orgName: orgs.get(p.orgId) ?? "이름 없는 조직",
    jobName: p.jobCodeId ? (jobs.get(p.jobCodeId) ?? null) : null,
    headcount: p.headcount,
    closesOn: p.closesOn,
    // 접수 마감일이 지났는데 아직 마감하지 않은 공고
    overdue: p.status === "published" && p.closesOn !== null && p.closesOn < access.today,
  }));

  let vacancies: {
    planId: string;
    orgName: string;
    jobName: string | null;
    vacancyCount: number;
    endDate: string;
    postings: number;
  }[] = [];
  let moreVacancies = false;
  if (access.canWrite) {
    const open = await openVacancies(tx);
    const mine = open.vacancies.filter((v) => access.writes(v.orgId));
    moreVacancies = open.truncated;
    const used = new Map<string, number>();
    if (mine.length > 0) {
      const rows = await tx
        .select({ planId: atsPostings.headcountPlanId, n: sql<number>`count(*)::int` })
        .from(atsPostings)
        .where(
          and(
            inArray(
              atsPostings.headcountPlanId,
              mine.map((v) => v.planId),
            ),
            inArray(atsPostings.status, ["draft", "published", "closed"]),
          ),
        )
        .groupBy(atsPostings.headcountPlanId);
      for (const r of rows) if (r.planId) used.set(r.planId, r.n);
    }
    vacancies = mine.map((v) => ({
      planId: v.planId,
      orgName: orgs.get(v.orgId) ?? "이름 없는 조직",
      jobName: v.jobCodeId ? (jobs.get(v.jobCodeId) ?? null) : null,
      vacancyCount: v.vacancyCount,
      endDate: v.endDate,
      postings: used.get(v.planId) ?? 0,
    }));
  }
  return {
    postings,
    truncated: found.length > MAX_LIST,
    vacancies,
    moreVacancies,
    canWrite: access.canWrite,
  };
}

async function editorOptions(tx: Tx, access: Awaited<ReturnType<typeof atsAccess>>) {
  const orgs = (await orgChartOrder(tx, access.today)).filter((o) => access.writes(o.id));
  const top = Math.min(...orgs.map((o) => o.depth));
  return { orgs: orgs.map((o) => ({ ...o, depth: o.depth - top })), jobs: await jobNames(tx) };
}

// 새 공고의 시작 내용. 결원에서 조직·직무·인원을, 게시된 직무기술서에서 문구를 가져온다.
export async function newPosting(tx: Tx, from: { planId?: string; jobCodeId?: string } = {}) {
  const access = await requireRead(tx);
  if (!access.canWrite) {
    throw new AccessDeniedError("채용 공고는 HR 담당자만 만들 수 있습니다.", {
      action: "ats.posting.create",
    });
  }
  const options = await editorOptions(tx, access);
  const plan = from.planId
    ? (await openVacancies(tx)).vacancies.find(
        (v) => v.planId === from.planId && access.writes(v.orgId),
      )
    : undefined;
  const jobCodeId =
    plan?.jobCodeId ?? options.jobs.find((j) => j.id === from.jobCodeId)?.id ?? null;
  const profile =
    jobCodeId && (await isSubscribed(tx, "hris"))
      ? (await listJobProfiles(tx, { all: true })).find(
          (p) => p.profile.jobCodeId === jobCodeId && p.profile.status === "published",
        )
      : undefined;
  const content: PostingContent = {
    title: options.jobs.find((j) => j.id === jobCodeId)?.name ?? "",
    employmentType: "regular",
    headcount: Math.min(plan?.vacancyCount ?? 1, 1000),
    workLocation: "",
    summary: profile?.profile.summary ?? "",
    responsibilities: profile?.profile.responsibilities ?? [],
    requirements: profile?.profile.requirements ?? [],
    preferred: profile?.profile.preferred ?? [],
    conditions: "",
    process: "",
    closesOn: null,
    form: DEFAULT_FORM,
  };
  return {
    ...options,
    content,
    orgId: plan?.orgId ?? "",
    jobCodeId,
    planId: plan?.planId ?? null,
    planMissing: Boolean(from.planId) && !plan,
    fromProfile: Boolean(profile),
  };
}

export async function viewPosting(tx: Tx, id: string) {
  const access = await requireRead(tx);
  const [row] = UUID_RE.test(id)
    ? await tx.select().from(atsPostings).where(eq(atsPostings.id, id))
    : [];
  if (!row) throw new AtsError("NOT_FOUND", "채용 공고를 찾을 수 없습니다.");
  const content = contentOf(row);
  const revisions = await tx
    .select()
    .from(atsPostingRevisions)
    .where(eq(atsPostingRevisions.postingId, id))
    .orderBy(asc(atsPostingRevisions.version));
  const history = revisions.map((r, i) => {
    const before = revisions[i - 1]?.content;
    return {
      version: r.version,
      kind: r.kind,
      reason: r.reason,
      at: r.createdAt,
      changes:
        r.kind === "edit" && before
          ? changedKeys(before, r.content).map((key) => ({
              label: CONTENT_LABELS[key],
              before: contentText(before, key),
              after: contentText(r.content, key),
            }))
          : [],
    };
  });
  const canWrite = access.writes(row.orgId);
  return {
    id: row.id,
    status: row.status,
    version: row.version,
    orgId: row.orgId,
    jobCodeId: row.jobCodeId,
    orgName: (await loadOrgNames(tx)).get(row.orgId) ?? "이름 없는 조직",
    jobName: (await jobNames(tx)).find((j) => j.id === row.jobCodeId)?.name ?? null,
    content,
    // 게시 전에는 지금 설정값을 미리 보여 준다.
    retentionDays: row.retentionDays ?? (await readRetention(tx)).days,
    overdue: row.status === "published" && row.closesOn !== null && row.closesOn < access.today,
    missing: missingForPublish(content),
    wording: postingWording(content),
    history: history.reverse(),
    canWrite,
    options: canWrite && row.status === "draft" ? await editorOptions(tx, access) : null,
  };
}

// ---- 보관 기간 ----

async function readRetention(tx: Tx) {
  const [row] = await tx.select().from(atsSettings);
  return { days: row?.retentionDays ?? RETENTION.default, version: row?.version ?? 0 };
}

export async function retentionSetting(tx: Tx) {
  const access = await requireRead(tx);
  return { ...(await readRetention(tx)), canEdit: access.canSetRetention };
}

export async function setRetention(tx: Tx, days: number, version: number) {
  const access = await requireRead(tx);
  if (!access.canSetRetention) {
    throw new AccessDeniedError("보관 기간은 전사 범위 HR 담당자만 바꿀 수 있습니다.", {
      action: "ats.settings.update",
    });
  }
  if (!Number.isInteger(days) || days < RETENTION.min || days > RETENTION.max) {
    throw invalid(`보관 기간은 ${RETENTION.min}~${RETENTION.max}일 사이로 입력해 주세요.`);
  }
  const before = await readRetention(tx);
  if (before.version !== version) {
    throw new AtsError("CONFLICT", "그사이 설정이 바뀌었습니다. 새로 고친 뒤 다시 시도해 주세요.");
  }
  if (before.days === days && version > 0) throw invalid("바뀐 내용이 없습니다.");
  // 처음 저장이 겹쳐도 version 조건으로 나중 요청을 막는다.
  const rows = await tx
    .insert(atsSettings)
    .values({ retentionDays: days })
    .onConflictDoUpdate({
      target: atsSettings.tenantId,
      set: { retentionDays: days, version: version + 1 },
      setWhere: eq(atsSettings.version, version),
    })
    .returning({ version: atsSettings.version });
  if (rows.length === 0) {
    throw new AtsError("CONFLICT", "그사이 설정이 바뀌었습니다. 새로 고친 뒤 다시 시도해 주세요.");
  }
  await recordAudit(tx, {
    action: "ats.settings.update",
    targetType: "ats_settings",
    detail: { before: before.days, after: days },
  });
}
