"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { withSession } from "@/modules/auth";
import {
  type CompetencyCategory,
  createCompetency,
  HrisJobsError,
  type JobProfileStatus,
  saveJobProfile,
  setJobProfileStatus,
  toggleCompetency,
} from "@/modules/hris";
import { requireSession } from "../../../session";

export type JobsActionState = { ok: boolean; message?: string; error?: string };

function mapError(error: unknown): JobsActionState {
  if (error instanceof HrisJobsError) return { ok: false, error: error.message };
  return { ok: false, error: "요청 처리 중 오류가 발생했습니다. 입력값과 권한을 확인해 주세요." };
}

function splitLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export async function createCompetencyAction(
  _prev: JobsActionState,
  formData: FormData,
): Promise<JobsActionState> {
  const session = await requireSession();
  try {
    const code = String(formData.get("code") ?? "");
    const name = String(formData.get("name") ?? "");
    const rawCat = String(formData.get("category") ?? "").trim();
    if (rawCat !== "core" && rawCat !== "leadership" && rawCat !== "job") {
      throw new HrisJobsError("INVALID_INPUT", "역량 구분을 올바르게 선택해 주세요.");
    }
    const category: CompetencyCategory = rawCat;
    const description = String(formData.get("description") ?? "");

    await withSession(getDb(), session, (tx) =>
      createCompetency(tx, { code, name, category, description }),
    );
    revalidatePath("/hris/jobs");
    return { ok: true, message: "역량 사전에 등록했습니다." };
  } catch (error) {
    return mapError(error);
  }
}

export async function toggleCompetencyAction(
  _prev: JobsActionState,
  formData: FormData,
): Promise<JobsActionState> {
  const session = await requireSession();
  try {
    const competencyId = String(formData.get("competencyId") ?? "").trim();
    const active = String(formData.get("active") ?? "") === "true";
    await withSession(getDb(), session, (tx) => toggleCompetency(tx, competencyId, active));
    revalidatePath("/hris/jobs");
    return {
      ok: true,
      message: active ? "역량을 사용 중으로 전환했습니다." : "역량을 중지했습니다.",
    };
  } catch (error) {
    return mapError(error);
  }
}

export async function saveJobProfileAction(
  _prev: JobsActionState,
  formData: FormData,
): Promise<JobsActionState> {
  const session = await requireSession();
  try {
    const jobCodeId = String(formData.get("jobCodeId") ?? "").trim();
    const jobFamily = String(formData.get("jobFamily") ?? "");
    const summary = String(formData.get("summary") ?? "");
    const responsibilities = splitLines(String(formData.get("responsibilities") ?? ""));
    const requirements = splitLines(String(formData.get("requirements") ?? ""));
    const preferred = splitLines(String(formData.get("preferred") ?? ""));

    // 선택 연결 역량(최대 3개 슬롯)
    const competencies: Array<{ competencyId: string; requiredLevel: number; required: boolean }> =
      [];
    for (let i = 1; i <= 3; i++) {
      const compId = String(formData.get(`compId${i}`) ?? "").trim();
      const level = Number(formData.get(`compLevel${i}`) ?? "3");
      if (compId) {
        competencies.push({ competencyId: compId, requiredLevel: level, required: true });
      }
    }

    await withSession(getDb(), session, (tx) =>
      saveJobProfile(tx, {
        jobCodeId,
        jobFamily,
        summary,
        responsibilities,
        requirements,
        preferred,
        competencies: competencies.length > 0 ? competencies : undefined,
      }),
    );
    revalidatePath("/hris/jobs");
    return { ok: true, message: "직무기술서를 저장했습니다." };
  } catch (error) {
    return mapError(error);
  }
}

export async function setJobProfileStatusAction(
  _prev: JobsActionState,
  formData: FormData,
): Promise<JobsActionState> {
  const session = await requireSession();
  try {
    const jobProfileId = String(formData.get("jobProfileId") ?? "").trim();
    const rawStatus = String(formData.get("status") ?? "").trim();
    if (rawStatus !== "draft" && rawStatus !== "published" && rawStatus !== "archived") {
      throw new HrisJobsError("INVALID_INPUT", "직무기술서 상태값이 올바르지 않습니다.");
    }
    const status: JobProfileStatus = rawStatus;
    await withSession(getDb(), session, (tx) => setJobProfileStatus(tx, jobProfileId, status));
    revalidatePath("/hris/jobs");
    return { ok: true, message: "직무기술서 상태를 변경했습니다." };
  } catch (error) {
    return mapError(error);
  }
}
