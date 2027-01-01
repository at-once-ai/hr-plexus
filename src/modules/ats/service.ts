// 2-3a 채용 공고(PRD 5.2, v1.30.98 R4·R6·R7).
// - 작성·수정·게시·마감·종료: 전사 HR은 전체, 지정 범위 HR은 맡은 조직과 하위(오늘 조직도).
// - 조회: 위와 같고 경영진은 전사를 읽기만 한다. 리더·구성원·시스템 관리자는 볼 수 없다.
// - 보관 기간 설정: 전사 HR. DB 정책과 트리거(0062)가 같은 규칙을 다시 막는다.
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { atsApplyMode } from "@/config/env";
import type { Tx } from "@/db/client";
import { hasOption, isCalendarDate } from "@/lib/input";
import { AccessDeniedError, recordAudit } from "@/modules/auth";
import { getTenant, loadOrgNames, orgChartOrder } from "@/modules/core-hr";
import { codes } from "@/modules/core-hr/schema";
import { headcountVacancies, listJobProfiles } from "@/modules/hris";
import { isSubscribed, requireSubscribed } from "@/modules/subscription";
import {
  type ApplicationForm,
  CAREER_KINDS,
  CAREER_MAX,
  CAREER_SLUG,
  CONTENT_KEYS,
  CONTENT_LABELS,
  type Criteria,
  contentText,
  DEFAULT_FORM,
  DEGREES,
  EMPLOYMENT_TYPES,
  FIELD_USES,
  FIXED_STAGES,
  FORM_FIELD_KEYS,
  FORM_FIELDS,
  INTRO_MAX,
  MAX_QUESTIONS,
  NO_CRITERIA,
  type PostingContent,
  RETENTION,
  REVISION_KEYS,
  type RevisionContent,
  SECTION_KEYS,
  type SharedContent,
  stageFlow,
  TAGLINE_MAX,
} from "./labels";
import { readBrand, readCover, readFlow, readPhotos, sameBenefits } from "./looks";
import {
  atsApplications,
  atsPostingRevisions,
  atsPostingStages,
  atsPostings,
  atsSettings,
} from "./schema";
import { blockedQuestion, checkWording, INVISIBLE } from "./wording";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LIST = 300;

export class AtsError extends Error {
  readonly code: "INVALID_INPUT" | "NOT_FOUND" | "CONFLICT" | "GONE" | "LIMITED" | "BUSY";
  constructor(code: AtsError["code"], message: string) {
    super(message);
    this.name = "AtsError";
    this.code = code;
  }
}
export const invalid = (message: string) => new AtsError("INVALID_INPUT", message);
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

export async function requireRead(tx: Tx) {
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

export function clean(value: string, label: string, max: number, multiline = false) {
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

function checkCriteria(input: Criteria): Criteria {
  const { career, min, max, degree } = input;
  if (career !== null && !hasOption(CAREER_KINDS, career)) {
    throw invalid("경력 조건을 다시 선택해 주세요.");
  }
  if (degree !== null && degree !== "any" && !hasOption(DEGREES, degree)) {
    throw invalid("학력 조건을 다시 선택해 주세요.");
  }
  const years = (n: number | null): n is number =>
    n !== null && Number.isInteger(n) && n >= 1 && n <= CAREER_MAX;
  const experienced = career === "experienced";
  if (experienced && !years(min)) {
    throw invalid(`최소 연차를 1~${CAREER_MAX}년 사이에서 선택해 주세요.`);
  }
  if (experienced && max !== null && (!years(max) || max < (min as number))) {
    throw invalid("최대 연차는 최소 연차와 같거나 길어야 합니다.");
  }
  return {
    career,
    min: experienced ? min : null,
    max: experienced ? max : null,
    degree,
    expected: degree !== null && degree !== "any" && input.expected === true,
  };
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
    tagline: clean(input.tagline, "한 줄 소개", TAGLINE_MAX),
    employmentType: input.employmentType,
    headcount: input.headcount,
    workLocation: clean(input.workLocation, "근무지", 200),
    summary: clean(input.summary, "직무 소개", 1000, true),
    responsibilities: cleanLines(input.responsibilities, "주요 업무"),
    requirements: cleanLines(input.requirements, "자격요건"),
    preferred: cleanLines(input.preferred, "우대사항"),
    conditions: clean(input.conditions, "근로조건", 2000, true),
    process: clean(input.process, "전형 안내", 1000, true),
    closesOn,
    criteria: checkCriteria(input.criteria),
    form: checkForm(input.form),
    sections: SECTION_KEYS.filter((key) => input.sections.includes(key)),
    teamIntro: clean(input.teamIntro, "채용부서 소개", INTRO_MAX, true),
    spaceIntro: clean(input.spaceIntro, "근무환경", INTRO_MAX, true),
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

export const contentOf = (row: PostingContent): PostingContent =>
  Object.fromEntries(CONTENT_KEYS.map((key) => [key, row[key]])) as PostingContent;

const revisionOf = (row: RevisionContent): RevisionContent => ({
  ...contentOf(row),
  companyIntro: row.companyIntro,
  benefits: row.benefits,
});
// 칸이 생기기 전의 이력에는 그 값이 없다. 2-3h-4의 "일하는 환경"은 직접 추가한 복지로 읽는다(0070과 같은 규칙).
export function oldRevision(content: Partial<RevisionContent> & { workplace?: string[] }) {
  return {
    tagline: "",
    sections: SECTION_KEYS,
    teamIntro: "",
    spaceIntro: "",
    companyIntro: "",
    criteria: NO_CRITERIA,
    benefits: (content.workplace ?? []).map((name) => ({ icon: "custom", name, detail: "" })),
    ...content,
  } as RevisionContent;
}

export const changedKeys = (a: RevisionContent, b: RevisionContent) =>
  // 표시용 글은 빈 값도 "없음"이라 비교에 쓰지 않는다. 지원서 항목과 지원 조건은 저장 순서가 달라질 수 있어 글로 견준다.
  REVISION_KEYS.filter((key) =>
    key === "form" || key === "criteria"
      ? contentText(a, key) !== contentText(b, key)
      : key === "benefits"
        ? !sameBenefits(a.benefits, b.benefits)
        : JSON.stringify(a[key]) !== JSON.stringify(b[key]),
  );

export const postingWording = (content: RevisionContent, captions: string[] = []) =>
  checkWording([
    content.title,
    content.tagline,
    content.workLocation,
    content.summary,
    ...content.responsibilities,
    ...content.requirements,
    ...content.preferred,
    content.conditions,
    content.process,
    ...content.form.questions.map((q) => q.label),
    content.companyIntro,
    content.teamIntro,
    content.spaceIntro,
    ...content.benefits.flatMap((b) => [b.name, b.detail]),
    ...captions,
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
  input: PostingInput & {
    reason?: string;
    fairChange?: boolean;
    // 게시한 공고의 회사 소개와 복지를 화면에서 본 버전의 채용 설정으로 바꾼다(K1)
    sharedFrom?: number;
  },
) {
  const content = checkContent(input);
  const { row, today } = await openPosting(tx, id, version, "ats.posting.update");
  const before = revisionOf(row);
  let shared: SharedContent = before;
  if (row.status === "published" && input.sharedFrom !== undefined) {
    const brand = await readBrand(tx);
    if (brand.version !== input.sharedFrom) throw brandMoved("저장해 주세요");
    shared = { companyIntro: brand.intro, benefits: brand.benefits };
  }
  const changed = changedKeys(before, {
    ...content,
    companyIntro: shared.companyIntro,
    benefits: shared.benefits,
  });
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
    await change(tx, row, {
      ...content,
      companyIntro: shared.companyIntro,
      benefits: shared.benefits,
      changeReason: reason,
    }).catch((error: unknown) => {
      // 확인한 뒤 채용 설정이 또 바뀌었으면 DB가 막는다.
      const e = error as { code?: string; cause?: { code?: string } };
      const moved = input.sharedFrom !== undefined && (e.cause?.code ?? e.code) === "23514";
      throw moved ? brandMoved("저장해 주세요") : error;
    });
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
const hasApplicants = () =>
  new AtsError(
    "CONFLICT",
    "접수한 지원자가 있어 종료할 수 없습니다. 결과를 알리는 기능이 만들어진 뒤 모두에게 알리고 종료합니다.",
  );

const brandMoved = (then: string) =>
  new AtsError(
    "CONFLICT",
    `그사이 로고, 회사 색, 회사 소개, 복지 설정이 바뀌었습니다. 새로 고쳐 확인한 뒤 ${then}.`,
  );

// 게시할 때는 화면에서 확인한 보관 기간과 회사 꾸미기의 버전을 함께 받는다. 게시하면 기간, 회사 소개, 복지가 고정된다.
export async function movePosting(
  tx: Tx,
  id: string,
  version: number,
  step: PostingStep,
  seenDays?: number,
  seenBrand = 0,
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
  if (step === "end" && (await applicantCounts(tx))(id).received > 0) {
    throw hasApplicants();
  }
  const { retentionDays } = await change(tx, row, { status: to }).catch((error) => {
    // 종료하는 사이 접수가 끝났으면 DB가 막는다.
    const e = error as { code?: string; cause?: { code?: string } };
    throw step === "end" && (e.cause?.code ?? e.code) === "23514" ? hasApplicants() : error;
  });
  if (step === "publish" && retentionDays !== seenDays) {
    throw new AtsError(
      "CONFLICT",
      `그사이 보관 기간 설정이 ${retentionDays}일로 바뀌었습니다. 새로 고쳐 확인한 뒤 게시해 주세요.`,
    );
  }
  if (step === "publish" && (await readBrand(tx)).version !== seenBrand) {
    throw brandMoved("게시해 주세요");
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

// 접수, 읽지 않음 인원수. 볼 수 있는 공고만 센다(G3).
export async function applicantCounts(tx: Tx) {
  const { rows } = await tx.execute<{
    posting_id: string;
    received: number;
    unread: number;
  }>(sql`select posting_id, received, unread from public.app_ats_applicant_counts()`);
  const found = new Map(
    rows.map(({ posting_id, received, unread }) => [
      posting_id,
      { received: Number(received), unread: Number(unread) },
    ]),
  );
  return (id: string) => found.get(id) ?? { received: 0, unread: 0 };
}

export const jobNames = async (tx: Tx) =>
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
  const counts = await applicantCounts(tx);
  // 단계별 인원은 지원자를 볼 수 있는 공고에만 붙인다(아래 canReview와 같은 조건).
  const stages = access.canWrite
    ? await tx
        .select({
          postingId: atsApplications.postingId,
          stage: atsApplications.stage,
          n: sql<number>`count(*)::int`,
        })
        .from(atsApplications)
        .groupBy(atsApplications.postingId, atsApplications.stage)
    : [];
  const found = await tx
    .select()
    .from(atsPostings)
    .orderBy(
      sql`array_position(array['draft','published','closed','ended'], ${atsPostings.status})`,
      desc(atsPostings.updatedAt),
      asc(atsPostings.id),
    )
    .limit(MAX_LIST + 1);
  const flows = new Map(
    stages.length > 0
      ? (await tx.select().from(atsPostingStages)).map((x) => [x.postingId, stageFlow(x.stages)])
      : [],
  );
  const postings = found.slice(0, MAX_LIST).map((p) => ({
    id: p.id,
    title: p.title,
    status: p.status,
    orgName: orgs.get(p.orgId) ?? "이름 없는 조직",
    jobName: p.jobCodeId ? (jobs.get(p.jobCodeId) ?? null) : null,
    headcount: p.headcount,
    closesOn: p.closesOn,
    publishedAt: p.publishedAt,
    ...counts(p.id),
    byStage: access.writes(p.orgId)
      ? [...(flows.get(p.id) ?? []), { id: "rejected", name: FIXED_STAGES.rejected }].flatMap(
          (s) => {
            const n = stages.find((x) => x.postingId === p.id && x.stage === s.id)?.n;
            return n ? [{ stage: s.id, name: s.name, n }] : [];
          },
        )
      : [],
    canReview: access.writes(p.orgId),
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
    career: await readCareer(tx),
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
    tagline: "",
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
    criteria: NO_CRITERIA,
    form: DEFAULT_FORM,
    sections: SECTION_KEYS,
    teamIntro: "",
    spaceIntro: "",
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
  const contents = revisions.map((r) => oldRevision(r.content));
  const history = revisions.map((r, i) => {
    const before = contents[i - 1];
    return {
      version: r.version,
      kind: r.kind,
      reason: r.reason,
      at: r.createdAt,
      changes:
        r.kind === "edit" && before
          ? changedKeys(before, contents[i]).map((key) => ({
              label: CONTENT_LABELS[key],
              before: contentText(before, key),
              after: contentText(contents[i], key),
            }))
          : [],
    };
  });
  const canWrite = access.writes(row.orgId);
  const { intro, benefits, ...brand } = await readBrand(tx);
  // 게시 전에는 지금 설정값을 미리 보여 준다.
  const latest: SharedContent = { companyIntro: intro, benefits };
  const shared: SharedContent =
    row.status === "draft" ? latest : { companyIntro: row.companyIntro, benefits: row.benefits };
  const photos = await readPhotos(tx, id);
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
    ...(await applicantCounts(tx))(id),
    career: await readCareer(tx),
    company: (await getTenant(tx)).name,
    brand,
    cover: await readCover(tx, id),
    flow: await readFlow(tx, id),
    shared,
    // 게시한 뒤 채용 설정의 회사 소개나 복지가 바뀌었다
    sharedOutdated:
      shared.companyIntro !== latest.companyIntro ||
      !sameBenefits(shared.benefits, latest.benefits),
    photos,
    missing: missingForPublish(content),
    wording: postingWording(
      { ...content, ...shared },
      photos.map((p) => p.caption),
    ),
    history: history.reverse(),
    canWrite,
    options: canWrite && row.status === "draft" ? await editorOptions(tx, access) : null,
  };
}

// ---- 채용 페이지 주소 ----

export async function readCareer(tx: Tx) {
  const [row] = await tx.select().from(atsSettings);
  // 접수를 막아 둔 환경에서는 열어 두었어도 밖에서 볼 수 없다(B12).
  const available = atsApplyMode() !== "disabled";
  return {
    slug: row?.careerSlug ?? "",
    open: available && (row?.careerOpen ?? false),
    available,
  };
}

export async function setCareer(
  tx: Tx,
  input: { slug: string; open: boolean; version: number; confirmed: boolean },
) {
  const access = await requireRead(tx);
  if (!access.canSetRetention) {
    throw new AccessDeniedError("채용 페이지는 전사 범위 HR 담당자만 바꿀 수 있습니다.", {
      action: "ats.career.update",
    });
  }
  const { open, version } = input;
  const slug = input.slug.trim();
  if (!CAREER_SLUG.test(slug)) {
    throw invalid(
      "주소는 영문 소문자, 숫자, 붙임표(-)로 3~40자를 입력해 주세요. 처음과 끝에는 붙임표를 쓸 수 없습니다.",
    );
  }
  if (open && atsApplyMode() === "disabled") {
    throw invalid("이 환경에서는 아직 채용 페이지를 열 수 없습니다.");
  }
  const before = { ...(await readCareer(tx)), version: (await readRetention(tx)).version };
  if (before.version !== version) throw settingsStale();
  if (before.slug === slug && before.open === open) throw invalid("바뀐 내용이 없습니다.");
  if (before.open && (before.slug !== slug || !open) && !input.confirmed) {
    throw invalid(
      "페이지를 닫거나 주소를 바꾸면 이미 알린 주소와 확인 링크를 쓸 수 없습니다. 확인란에 체크해 주세요.",
    );
  }
  let rows: { version: number }[];
  try {
    // 주소가 겹쳐도 바깥 트랜잭션이 이어지게 저장점 안에서 쓴다.
    rows = await tx.transaction((sp) =>
      sp
        .insert(atsSettings)
        .values({ careerSlug: slug, careerOpen: open })
        .onConflictDoUpdate({
          target: atsSettings.tenantId,
          set: { careerSlug: slug, careerOpen: open, version: version + 1 },
          setWhere: eq(atsSettings.version, version),
        })
        .returning({ version: atsSettings.version }),
    );
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    if ((e.cause?.code ?? e.code) === "23505") {
      throw invalid("이미 다른 곳에서 쓰는 주소입니다. 다른 주소를 입력해 주세요.");
    }
    if ((e.cause?.code ?? e.code) === "23514") {
      throw invalid(
        "채용 페이지 주소는 회사마다 10개까지 쓸 수 있습니다. 쓰던 주소를 입력해 주세요.",
      );
    }
    throw error;
  }
  if (rows.length === 0) throw settingsStale();
  await recordAudit(tx, {
    action: "ats.career.update",
    targetType: "ats_settings",
    detail: { before: { slug: before.slug, open: before.open }, after: { slug, open } },
  });
}

// ---- 보관 기간 ----

const settingsStale = () =>
  new AtsError("CONFLICT", "그사이 설정이 바뀌었습니다. 새로 고친 뒤 다시 시도해 주세요.");

async function readRetention(tx: Tx) {
  const [row] = await tx.select().from(atsSettings);
  return { days: row?.retentionDays ?? RETENTION.default, version: row?.version ?? 0 };
}

export async function retentionSetting(tx: Tx) {
  const access = await requireRead(tx);
  return {
    ...(await readRetention(tx)),
    career: await readCareer(tx),
    canEdit: access.canSetRetention,
  };
}

export async function setRetention(tx: Tx, days: number, version: number) {
  const access = await requireRead(tx);
  if (!access.canSetRetention) {
    throw new AccessDeniedError("보관 기간은 전사 범위 HR 담당자만 바꿀 수 있습니다.", {
      action: "ats.settings.update",
    });
  }
  if (!Number.isInteger(days) || days < RETENTION.min || days > RETENTION.max) {
    throw invalid(`보관 기간은 ${RETENTION.min}~${RETENTION.max}일(3년) 사이로 입력해 주세요.`);
  }
  const before = await readRetention(tx);
  if (before.version !== version) throw settingsStale();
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
  if (rows.length === 0) throw settingsStale();
  await recordAudit(tx, {
    action: "ats.settings.update",
    targetType: "ats_settings",
    detail: { before: before.days, after: days },
  });
}
