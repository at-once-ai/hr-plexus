// 2-2a 직무·역량 체계 서비스(PRD 5.1, v1.30.92 J1~J6).
// - hris 구독 고객사 전용, 전사 HR만 역량 사전·직무기술서·필요 역량 작성/수정/게시/보관 가능.
// - 지정 범위 HR·리더·경영진·일반 구성원은 역량 사전 및 게시된 직무기술서 열람(초안/보관본은 HR만 열람).
// - 시스템 관리자는 업무 데이터 비공개.
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { currentActor, hasPermission, recordAudit } from "@/modules/auth";
import { codes } from "@/modules/core-hr/schema";
import type { CompetencyCategory, JobProfileStatus } from "./jobs-labels";
import { hrisCompetencies, hrisJobProfileCompetencies, hrisJobProfiles } from "./jobs-schema";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class HrisJobsError extends Error {
  readonly code: "FORBIDDEN" | "INVALID_INPUT" | "NOT_FOUND" | "CONFLICT" | "SUBSCRIPTION_REQUIRED";
  constructor(
    code: "FORBIDDEN" | "INVALID_INPUT" | "NOT_FOUND" | "CONFLICT" | "SUBSCRIPTION_REQUIRED",
    message: string,
  ) {
    super(message);
    this.name = "HrisJobsError";
    this.code = code;
  }
}

function hasControlChar(value: string, allowMultiline = false): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (allowMultiline && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function assertCleanText(
  value: string,
  label: string,
  min: number,
  max: number,
  allowMultiline = false,
): string {
  if (hasControlChar(value, allowMultiline)) {
    throw new HrisJobsError("INVALID_INPUT", `${label}에 제어 문자를 사용할 수 없습니다.`);
  }
  const normalized = allowMultiline ? value.replace(/\r\n?/g, "\n") : value;
  const trimmed = normalized.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new HrisJobsError(
      "INVALID_INPUT",
      `${label}은(는) ${min}~${max}자 이내로 입력해 주세요.`,
    );
  }
  return trimmed;
}

function normalizeBullets(items: string[] | undefined, label: string): string[] {
  if (!items) return [];
  const cleaned = items.map((s) => s.trim()).filter((s) => s.length > 0);
  if (cleaned.length > 30) {
    throw new HrisJobsError("INVALID_INPUT", `${label}은(는) 최대 30개까지 입력할 수 있습니다.`);
  }
  for (const line of cleaned) {
    assertCleanText(line, label, 1, 300);
  }
  return cleaned;
}

export function parsePgErrorCode(error: unknown): string | undefined {
  const err = error as { code?: string; cause?: { code?: string } } | null;
  return err?.code ?? err?.cause?.code;
}

export async function requireHrisSubscription(tx: Tx) {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select public.app_module_subscribed('hris', public.app_today()) as ok`,
  );
  if (!res.rows[0]?.ok) {
    throw new HrisJobsError(
      "SUBSCRIPTION_REQUIRED",
      "인사기록(HRIS) 모듈을 구독 중인 회사만 이용할 수 있습니다.",
    );
  }
}

async function requireCanRead(tx: Tx) {
  await requireHrisSubscription(tx);
  const res = await tx.execute<{ ok: boolean }>(sql`select public.app_hris_jobs_can_read() as ok`);
  if (!res.rows[0]?.ok) {
    throw new HrisJobsError("FORBIDDEN", "직무·역량 정보를 조회할 권한이 없습니다.");
  }
}

async function requireHrAll(tx: Tx, actionLabel: string) {
  await requireHrisSubscription(tx);
  if (!(await hasPermission(tx, "hr.all"))) {
    throw new HrisJobsError("FORBIDDEN", `전사 범위 HR 담당자만 ${actionLabel}할 수 있습니다.`);
  }
}

export async function listCompetencies(tx: Tx, includeInactive = false) {
  await requireCanRead(tx);
  if (includeInactive) {
    return tx
      .select()
      .from(hrisCompetencies)
      .orderBy(asc(hrisCompetencies.category), asc(hrisCompetencies.code));
  }
  return tx
    .select()
    .from(hrisCompetencies)
    .where(eq(hrisCompetencies.active, true))
    .orderBy(asc(hrisCompetencies.category), asc(hrisCompetencies.code));
}

export type CreateCompetencyInput = {
  code: string;
  name: string;
  category: CompetencyCategory;
  description: string;
  levelGuide?: Record<string, string>;
};

function sanitizeLevelGuide(raw?: Record<string, string>): Record<string, string> {
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const key of ["1", "2", "3", "4", "5"]) {
    const val = raw[key];
    if (typeof val === "string" && val.trim().length > 0) {
      out[key] = assertCleanText(val, `숙련 수준 ${key}단계 안내`, 1, 300);
    }
  }
  return out;
}

export async function createCompetency(tx: Tx, input: CreateCompetencyInput) {
  await requireHrAll(tx, "역량 사전을 등록");
  const code = assertCleanText(input.code, "역량 코드", 1, 40).toUpperCase();
  if (!/^[A-Z0-9_-]+$/.test(code)) {
    throw new HrisJobsError(
      "INVALID_INPUT",
      "역량 코드는 영문 대문자·숫자·하이픈(-)·밑줄(_)만 사용할 수 있습니다.",
    );
  }
  const name = assertCleanText(input.name, "역량 이름", 1, 80);
  if (input.category !== "core" && input.category !== "leadership" && input.category !== "job") {
    throw new HrisJobsError("INVALID_INPUT", "지원하지 않는 역량 구분입니다.");
  }
  const description = assertCleanText(input.description, "역량 설명", 2, 1000, true);
  const levelGuide = sanitizeLevelGuide(input.levelGuide);
  const actor = await currentActor(tx);
  const userId = actor?.kind === "user" ? actor.userId : null;

  try {
    const [created] = await tx
      .insert(hrisCompetencies)
      .values({
        code,
        name,
        category: input.category,
        description,
        levelGuide,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning();

    await recordAudit(tx, {
      action: "hris.competency.create",
      targetType: "hris_competency",
      targetId: created.id,
      detail: { code, name, category: input.category },
    });
    return created;
  } catch (error) {
    if (parsePgErrorCode(error) === "23505") {
      throw new HrisJobsError("CONFLICT", `이미 존재하는 역량 코드(${code})입니다.`);
    }
    throw error;
  }
}

export async function toggleCompetency(tx: Tx, competencyId: string, active: boolean) {
  await requireHrAll(tx, "역량 사용 상태를 변경");
  if (!UUID_RE.test(competencyId)) {
    throw new HrisJobsError("INVALID_INPUT", "역량 ID 형식이 올바르지 않습니다.");
  }
  const actor = await currentActor(tx);
  const [updated] = await tx
    .update(hrisCompetencies)
    .set({
      active,
      updatedBy: actor?.kind === "user" ? actor.userId : null,
      updatedAt: new Date(),
    })
    .where(eq(hrisCompetencies.id, competencyId))
    .returning();
  if (!updated) throw new HrisJobsError("NOT_FOUND", "역량을 찾을 수 없습니다.");

  await recordAudit(tx, {
    action: "hris.competency.toggle",
    targetType: "hris_competency",
    targetId: updated.id,
    detail: { code: updated.code, active },
  });
  return updated;
}

export async function listJobCodes(tx: Tx) {
  await requireCanRead(tx);
  return tx
    .select({ id: codes.id, code: codes.code, name: codes.name })
    .from(codes)
    .where(eq(codes.kind, "job"))
    .orderBy(asc(codes.code));
}

export type SaveJobProfileInput = {
  jobCodeId: string;
  jobFamily: string;
  summary: string;
  responsibilities: string[];
  requirements: string[];
  preferred: string[];
  competencies?: Array<{
    competencyId: string;
    requiredLevel: number;
    required?: boolean;
    note?: string | null;
  }>;
};

export async function saveJobProfile(tx: Tx, input: SaveJobProfileInput) {
  await requireHrAll(tx, "직무기술서를 저장");
  if (!UUID_RE.test(input.jobCodeId)) {
    throw new HrisJobsError("INVALID_INPUT", "직무 코드 ID 형식이 올바르지 않습니다.");
  }
  const jobFamily = assertCleanText(input.jobFamily, "직군", 1, 80);
  const summary = assertCleanText(input.summary, "직무 요약", 2, 500, true);
  const responsibilities = normalizeBullets(input.responsibilities, "역할·책임");
  const requirements = normalizeBullets(input.requirements, "자격요건");
  const preferred = normalizeBullets(input.preferred, "우대사항");

  const [jobCode] = await tx
    .select({ id: codes.id, code: codes.code, name: codes.name, kind: codes.kind })
    .from(codes)
    .where(and(eq(codes.id, input.jobCodeId), eq(codes.kind, "job")))
    .limit(1);
  if (!jobCode) {
    throw new HrisJobsError(
      "NOT_FOUND",
      "Core HR에 등록된 직무 코드(kind=job)를 찾을 수 없습니다.",
    );
  }

  const actor = await currentActor(tx);
  const userId = actor?.kind === "user" ? actor.userId : null;

  const [saved] = await tx
    .insert(hrisJobProfiles)
    .values({
      jobCodeId: jobCode.id,
      jobFamily,
      summary,
      responsibilities,
      requirements,
      preferred,
      status: "draft",
      updatedBy: userId,
    })
    .onConflictDoUpdate({
      target: [hrisJobProfiles.tenantId, hrisJobProfiles.jobCodeId],
      set: {
        jobFamily,
        summary,
        responsibilities,
        requirements,
        preferred,
        updatedBy: userId,
        updatedAt: new Date(),
      },
    })
    .returning();

  if (input.competencies !== undefined) {
    await setJobProfileCompetenciesInternal(tx, saved.id, input.competencies);
  }

  await recordAudit(tx, {
    action: "hris.job_profile.save",
    targetType: "hris_job_profile",
    targetId: saved.id,
    detail: {
      jobCode: jobCode.code,
      jobName: jobCode.name,
      jobFamily,
      responsibilitiesCount: responsibilities.length,
      requirementsCount: requirements.length,
    },
  });
  return saved;
}

async function setJobProfileCompetenciesInternal(
  tx: Tx,
  jobProfileId: string,
  items: Array<{
    competencyId: string;
    requiredLevel: number;
    required?: boolean;
    note?: string | null;
  }>,
) {
  if (items.length > 20) {
    throw new HrisJobsError(
      "INVALID_INPUT",
      "직무당 연결 역량은 최대 20개까지 설정할 수 있습니다.",
    );
  }
  const seen = new Set<string>();
  const normalized: Array<{
    competencyId: string;
    requiredLevel: number;
    required: boolean;
    note: string | null;
  }> = [];
  for (const item of items) {
    if (!UUID_RE.test(item.competencyId)) {
      throw new HrisJobsError("INVALID_INPUT", "역량 ID 형식이 올바르지 않습니다.");
    }
    if (seen.has(item.competencyId)) {
      throw new HrisJobsError("INVALID_INPUT", "동일한 역량을 중복 연결할 수 없습니다.");
    }
    seen.add(item.competencyId);
    if (!Number.isInteger(item.requiredLevel) || item.requiredLevel < 1 || item.requiredLevel > 5) {
      throw new HrisJobsError("INVALID_INPUT", "요구 숙련 수준은 1~5 정수여야 합니다.");
    }
    const note = item.note ? assertCleanText(item.note, "역량 비고", 1, 200) : null;
    normalized.push({
      competencyId: item.competencyId,
      requiredLevel: item.requiredLevel,
      required: item.required ?? true,
      note,
    });
  }

  if (normalized.length > 0) {
    const existing = await tx
      .select({ id: hrisCompetencies.id })
      .from(hrisCompetencies)
      .where(
        and(
          inArray(
            hrisCompetencies.id,
            normalized.map((n) => n.competencyId),
          ),
          eq(hrisCompetencies.active, true),
        ),
      );
    if (existing.length !== normalized.length) {
      throw new HrisJobsError("NOT_FOUND", "사용 중인 역량 사전 항목만 연결할 수 있습니다.");
    }
  }

  await tx
    .delete(hrisJobProfileCompetencies)
    .where(eq(hrisJobProfileCompetencies.jobProfileId, jobProfileId));

  if (normalized.length > 0) {
    await tx.insert(hrisJobProfileCompetencies).values(
      normalized.map((n) => ({
        jobProfileId,
        competencyId: n.competencyId,
        requiredLevel: n.requiredLevel,
        required: n.required,
        note: n.note,
      })),
    );
  }
}

export async function setJobProfileStatus(tx: Tx, jobProfileId: string, status: JobProfileStatus) {
  await requireHrAll(tx, "직무기술서 상태를 변경");
  if (!UUID_RE.test(jobProfileId)) {
    throw new HrisJobsError("INVALID_INPUT", "직무기술서 ID 형식이 올바르지 않습니다.");
  }
  if (status !== "draft" && status !== "published" && status !== "archived") {
    throw new HrisJobsError("INVALID_INPUT", "지원하지 않는 직무기술서 상태입니다.");
  }
  const actor = await currentActor(tx);
  const [updated] = await tx
    .update(hrisJobProfiles)
    .set({
      status,
      publishedAt: status === "published" ? new Date() : undefined,
      updatedBy: actor?.kind === "user" ? actor.userId : null,
      updatedAt: new Date(),
    })
    .where(eq(hrisJobProfiles.id, jobProfileId))
    .returning();
  if (!updated) throw new HrisJobsError("NOT_FOUND", "직무기술서를 찾을 수 없습니다.");

  await recordAudit(tx, {
    action: "hris.job_profile.status",
    targetType: "hris_job_profile",
    targetId: updated.id,
    detail: { status },
  });
  return updated;
}

// 기본은 최근 200건만 읽는다. 편집하는 전사 HR(all)은 덮어쓰기를 막으려고 직무마다 저장된 내용을 모두 읽는다.
export async function listJobProfiles(tx: Tx, { all = false }: { all?: boolean } = {}) {
  await requireCanRead(tx);
  const query = tx
    .select({
      profile: hrisJobProfiles,
      jobCode: codes.code,
      jobName: codes.name,
    })
    .from(hrisJobProfiles)
    .innerJoin(codes, eq(codes.id, hrisJobProfiles.jobCodeId))
    .orderBy(desc(hrisJobProfiles.updatedAt));
  const profiles = await (all ? query : query.limit(200));

  if (profiles.length === 0) return [];
  const profileIds = profiles.map((p) => p.profile.id);
  const links = await tx
    .select({
      jobProfileId: hrisJobProfileCompetencies.jobProfileId,
      competencyId: hrisJobProfileCompetencies.competencyId,
      requiredLevel: hrisJobProfileCompetencies.requiredLevel,
      required: hrisJobProfileCompetencies.required,
      note: hrisJobProfileCompetencies.note,
      code: hrisCompetencies.code,
      name: hrisCompetencies.name,
      category: hrisCompetencies.category,
    })
    .from(hrisJobProfileCompetencies)
    .innerJoin(hrisCompetencies, eq(hrisCompetencies.id, hrisJobProfileCompetencies.competencyId))
    .where(inArray(hrisJobProfileCompetencies.jobProfileId, profileIds))
    .orderBy(desc(hrisJobProfileCompetencies.required), asc(hrisCompetencies.code));

  const linkMap = new Map<string, Array<(typeof links)[number]>>();
  for (const l of links) {
    const arr = linkMap.get(l.jobProfileId);
    if (arr) arr.push(l);
    else linkMap.set(l.jobProfileId, [l]);
  }

  return profiles.map((row) => ({
    ...row,
    competencies: linkMap.get(row.profile.id) ?? [],
  }));
}
