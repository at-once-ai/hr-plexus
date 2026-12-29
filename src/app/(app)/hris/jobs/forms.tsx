"use client";

import { useActionState } from "react";
import { COMPETENCY_CATEGORY_LABELS, PROFICIENCY_LEVEL_LABELS } from "@/modules/hris/jobs-labels";
import {
  createCompetencyAction,
  type JobsActionState,
  saveJobProfileAction,
  setJobProfileStatusAction,
  toggleCompetencyAction,
} from "./actions";

const INIT: JobsActionState = { ok: false };

export function CreateCompetencyForm() {
  const [state, action, pending] = useActionState(createCompetencyAction, INIT);
  return (
    <form action={action} className="grid-form">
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
      {state.error ? <p className="alert danger">{state.error}</p> : null}
      {state.message ? <p className="alert success">{state.message}</p> : null}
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
  const [state, action, pending] = useActionState(toggleCompetencyAction, INIT);
  return (
    <form action={action} className="inline-row">
      <input type="hidden" name="competencyId" value={competencyId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <button type="submit" className="secondary" disabled={pending}>
        {active ? "중지" : "재개"}
      </button>
      {state.error ? <span className="alert danger">{state.error}</span> : null}
    </form>
  );
}

export function SaveJobProfileForm({
  jobCodes,
  competencies,
}: {
  jobCodes: Array<{ id: string; code: string; name: string }>;
  competencies: Array<{ id: string; code: string; name: string }>;
}) {
  const [state, action, pending] = useActionState(saveJobProfileAction, INIT);
  if (jobCodes.length === 0) {
    return (
      <p className="muted">
        먼저 인사 기본 &gt; 코드 관리에서 직무 코드(kind=job)를 등록한 뒤 직무기술서를 작성해
        주세요.
      </p>
    );
  }
  return (
    <form action={action} className="grid-form">
      <label>
        Core HR 직무 코드
        <select name="jobCodeId" required>
          {jobCodes.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name} ({j.code})
            </option>
          ))}
        </select>
      </label>
      <label>
        직군
        <input type="text" name="jobFamily" required maxLength={80} placeholder="예: 엔지니어링" />
      </label>
      <label>
        직무 요약
        <textarea
          name="summary"
          required
          maxLength={500}
          rows={2}
          placeholder="직무의 핵심 목적을 1~2문장으로 적어 주세요"
        />
      </label>
      <label>
        주요 역할·책임 (줄바꿈으로 구분)
        <textarea name="responsibilities" rows={4} placeholder="예: 핵심 도메인 API 설계 및 운영" />
      </label>
      <label>
        필수 자격요건 (줄바꿈으로 구분)
        <textarea name="requirements" rows={3} placeholder="예: TypeScript 및 RDB 실무 3년 이상" />
      </label>
      <label>
        우대사항 (줄바꿈으로 구분)
        <textarea name="preferred" rows={3} placeholder="예: 멀티테넌트 SaaS 운영 경험" />
      </label>
      {competencies.length > 0 ? (
        <>
          {[1, 2, 3].map((slot) => (
            <div key={slot} className="row">
              <label>
                연결 역량 {slot}
                <select name={`compId${slot}`} defaultValue="">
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
                <select name={`compLevel${slot}`} defaultValue="3">
                  {[1, 2, 3, 4, 5].map((lv) => (
                    <option key={lv} value={lv}>
                      {PROFICIENCY_LEVEL_LABELS[lv]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ))}
        </>
      ) : null}
      <button type="submit" disabled={pending}>
        {pending ? "저장 중…" : "직무기술서 저장"}
      </button>
      {state.error ? <p className="alert danger">{state.error}</p> : null}
      {state.message ? <p className="alert success">{state.message}</p> : null}
    </form>
  );
}

export function JobProfileStatusButtons({
  jobProfileId,
  status,
}: {
  jobProfileId: string;
  status: "draft" | "published" | "archived";
}) {
  const [state, action, pending] = useActionState(setJobProfileStatusAction, INIT);
  return (
    <form action={action} className="inline-row">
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
