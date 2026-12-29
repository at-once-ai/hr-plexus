"use client";

import { useState } from "react";
import { COMPETENCY_CATEGORY_LABELS, PROFICIENCY_LEVEL_LABELS } from "@/modules/hris/jobs-labels";
import { useFormAction } from "../../../form-tools";
import {
  createCompetencyAction,
  type JobsActionState,
  saveJobProfileAction,
  setJobProfileStatusAction,
  toggleCompetencyAction,
} from "./actions";

const INIT: JobsActionState = { ok: false };

function useJobsForm(
  action: (state: JobsActionState, data: FormData) => Promise<JobsActionState>,
  options?: { reset?: boolean },
) {
  return useFormAction<JobsActionState>(action, INIT, (state) => state.ok, options);
}

export function CreateCompetencyForm() {
  const { state, pending, form } = useJobsForm(createCompetencyAction);
  return (
    <form {...form} className="grid-form">
      <label>
        역량 코드
        <input type="text" name="code" required maxLength={40} placeholder="예: PROB-SOLVE" />
      </label>
      <label>
        역량 이름
        <input type="text" name="name" required maxLength={80} placeholder="예: 문제 해결" />
      </label>
      <label>
        구분
        <select name="category" defaultValue="job">
          <option value="core">{COMPETENCY_CATEGORY_LABELS.core}</option>
          <option value="leadership">{COMPETENCY_CATEGORY_LABELS.leadership}</option>
          <option value="job">{COMPETENCY_CATEGORY_LABELS.job}</option>
        </select>
      </label>
      <label>
        역량 설명
        <textarea
          name="description"
          required
          maxLength={1000}
          rows={3}
          placeholder="이 역량이 의미하는 행동과 기준을 적어 주세요"
        />
      </label>
      <button type="submit" disabled={pending}>
        {pending ? "등록 중…" : "역량 등록"}
      </button>
      {state.error ? (
        <p className="alert danger" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.message ? (
        <p className="alert success" role="status">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

export function ToggleCompetencyButton({
  competencyId,
  active,
}: {
  competencyId: string;
  active: boolean;
}) {
  const { state, pending, form } = useJobsForm(toggleCompetencyAction);
  return (
    <form {...form} className="inline-row">
      <input type="hidden" name="competencyId" value={competencyId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <button type="submit" className="secondary" disabled={pending}>
        {active ? "중지" : "재개"}
      </button>
      {state.error ? <span className="alert danger">{state.error}</span> : null}
    </form>
  );
}

export type SavedProfile = {
  jobCodeId: string;
  jobFamily: string;
  summary: string;
  responsibilities: string[];
  requirements: string[];
  preferred: string[];
  competencies: Array<{ competencyId: string; requiredLevel: number }>;
};

type Competency = { id: string; code: string; name: string };

export function SaveJobProfileForm({
  jobCodes,
  competencies,
  saved,
}: {
  jobCodes: Array<{ id: string; code: string; name: string }>;
  competencies: Competency[];
  saved: SavedProfile[];
}) {
  const { state, pending, form } = useJobsForm(saveJobProfileAction, { reset: false });
  const [jobId, setJobId] = useState("");
  if (jobCodes.length === 0) {
    return (
      <p className="muted">
        먼저 <a href="/hr/codes">인사 기본 &gt; 코드표</a>에서 직무를 등록한 뒤 직무기술서를 작성해
        주세요.
      </p>
    );
  }
  const current = saved.find((item) => item.jobCodeId === jobId);
  return (
    <form {...form} className="grid-form">
      <label>
        직무
        <select
          name="jobCodeId"
          required
          value={jobId}
          onChange={(event) => setJobId(event.target.value)}
        >
          <option value="" disabled>
            직무를 선택하세요
          </option>
          {jobCodes.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name} ({j.code}){saved.some((item) => item.jobCodeId === j.id) ? " · 작성됨" : ""}
            </option>
          ))}
        </select>
      </label>
      {jobId ? (
        <ProfileFields key={jobId} profile={current} competencies={competencies} />
      ) : (
        <p className="muted full">직무를 고르면 작성 칸이 열립니다.</p>
      )}
      {state.error ? (
        <p className="alert danger" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.message ? (
        <p className="alert success" role="status">
          {state.message}
        </p>
      ) : null}
      <button type="submit" disabled={pending || !jobId}>
        {pending ? "저장 중…" : "직무기술서 저장"}
      </button>
    </form>
  );
}

function ProfileFields({
  profile,
  competencies,
}: {
  profile?: SavedProfile;
  competencies: Competency[];
}) {
  const linkedKey = (profile?.competencies ?? [])
    .map(
      (i) =>
        `${i.competencyId}:${i.requiredLevel}:${competencies.some((c) => c.id === i.competencyId)}`,
    )
    .join();
  return (
    <>
      <label>
        직군
        <input
          type="text"
          name="jobFamily"
          required
          maxLength={80}
          defaultValue={profile?.jobFamily}
          placeholder="예: 엔지니어링"
        />
      </label>
      {profile ? (
        <p className="field-help full">저장된 내용을 불러왔습니다. 고칠 부분만 바꿔 저장하세요.</p>
      ) : null}
      <label>
        직무 요약
        <textarea
          name="summary"
          required
          maxLength={500}
          rows={2}
          defaultValue={profile?.summary}
          placeholder="직무의 핵심 목적을 1~2문장으로 적어 주세요"
        />
      </label>
      <label>
        주요 역할·책임
        <textarea
          name="responsibilities"
          rows={5}
          defaultValue={profile?.responsibilities.join("\n")}
          placeholder="한 줄에 하나씩 적습니다. 예: 핵심 도메인 API 설계 및 운영"
        />
      </label>
      <label>
        필수 자격요건
        <textarea
          name="requirements"
          rows={4}
          defaultValue={profile?.requirements.join("\n")}
          placeholder="한 줄에 하나씩 적습니다. 예: TypeScript 및 RDB 실무 3년 이상"
        />
      </label>
      <label>
        우대사항
        <textarea
          name="preferred"
          rows={3}
          defaultValue={profile?.preferred.join("\n")}
          placeholder="한 줄에 하나씩 적습니다. 예: 멀티테넌트 SaaS 운영 경험"
        />
      </label>
      {competencies.length > 0 ? (
        // 중지·재개로 연결 상태가 바뀌면 역량 칸만 다시 그려 연결이 조용히 빠지지 않게 한다.
        <CompetencyFields key={linkedKey} profile={profile} competencies={competencies} />
      ) : null}
    </>
  );
}

function CompetencyFields({
  profile,
  competencies,
}: {
  profile?: SavedProfile;
  competencies: Competency[];
}) {
  // 중지된 역량은 다시 연결할 수 없어 목록에서 빼고, 빠진다는 사실을 알린다.
  const linked = (profile?.competencies ?? []).filter((item) =>
    competencies.some((c) => c.id === item.competencyId),
  );
  const stopped = (profile?.competencies.length ?? 0) - linked.length;
  const [slots, setSlots] = useState(Math.max(3, linked.length));
  return (
    <fieldset>
      <legend>필요 역량(선택)</legend>
      <input type="hidden" name="compSlots" value={slots} />
      <div className="entry-list">
        {Array.from({ length: slots }, (_, index) => index + 1).map((slot) => (
          <div key={slot} className="entry">
            <label>
              역량 {slot}
              <select name={`compId${slot}`} defaultValue={linked[slot - 1]?.competencyId ?? ""}>
                <option value="">선택 안 함</option>
                {competencies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </select>
            </label>
            <label>
              요구 수준 {slot}
              <select
                name={`compLevel${slot}`}
                defaultValue={String(linked[slot - 1]?.requiredLevel ?? 3)}
              >
                {[1, 2, 3, 4, 5].map((lv) => (
                  <option key={lv} value={lv}>
                    {PROFICIENCY_LEVEL_LABELS[lv]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ))}
        <button
          type="button"
          className="secondary"
          disabled={slots >= 20}
          onClick={() => setSlots((now) => now + 1)}
        >
          역량 칸 추가
        </button>
        {stopped > 0 ? (
          <p className="field-help">사용 중지된 역량 {stopped}개는 저장하면 연결에서 빠집니다.</p>
        ) : null}
      </div>
    </fieldset>
  );
}

export function JobProfileStatusButtons({
  jobProfileId,
  status,
}: {
  jobProfileId: string;
  status: "draft" | "published" | "archived";
}) {
  const { state, pending, form } = useJobsForm(setJobProfileStatusAction);
  return (
    <form {...form} className="inline-row">
      <input type="hidden" name="jobProfileId" value={jobProfileId} />
      {status !== "published" ? (
        <button type="submit" name="status" value="published" disabled={pending}>
          게시
        </button>
      ) : null}
      {status !== "archived" ? (
        <button
          type="submit"
          name="status"
          value="archived"
          className="secondary"
          disabled={pending}
        >
          보관
        </button>
      ) : null}
      {state.error ? <span className="alert danger">{state.error}</span> : null}
    </form>
  );
}
