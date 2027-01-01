"use client";

import Link from "next/link";
import { useState } from "react";
import {
  CAREER_KINDS,
  CAREER_MAX,
  type Criteria,
  DEGREES,
  EMPLOYMENT_TYPES,
  FIELD_USES,
  FORM_FIELD_KEYS,
  FORM_FIELDS,
  INTRO_MAX,
  MAX_QUESTIONS,
  type PostingContent,
  RETENTION,
  SECTION_KEYS,
  SECTIONS,
  TAGLINE_MAX,
} from "@/modules/ats/client";
import { useFormAction } from "../../form-tools";
import { WorkspaceDialog } from "../../workspace-ui";
import {
  type AtsState,
  careerAction,
  deleteDraftAction,
  movePostingAction,
  retentionAction,
  savePostingAction,
} from "./actions";

const INIT: AtsState = {};
export const useAtsForm = (action: (prev: AtsState, data: FormData) => Promise<AtsState>) =>
  useFormAction(action, INIT, (s) => Boolean(s.message), { reset: false });

export function Result({ state }: { state: AtsState }) {
  if (state.error) {
    return (
      <p className="alert danger" role="alert">
        {state.error}
      </p>
    );
  }
  return state.message ? (
    <p className="alert success" role="status">
      {state.message}
    </p>
  ) : null;
}

type Options = {
  orgs: { id: string; name: string; depth: number }[];
  jobs: { id: string; code: string; name: string }[];
};

// 경력·학력 조건(L1, L2). 정하지 않은 조건은 공고에 보이지 않는다.
function CriteriaFields({ criteria }: { criteria: Criteria }) {
  const [career, setCareer] = useState<string>(criteria.career ?? "");
  const [min, setMin] = useState(String(criteria.min ?? ""));
  const [max, setMax] = useState(String(criteria.max ?? ""));
  const [degree, setDegree] = useState<string>(criteria.degree ?? "");
  const years = Array.from({ length: CAREER_MAX }, (_, i) => i + 1);
  return (
    <fieldset className="form grid-form">
      <legend>지원 조건</legend>
      <p className="field-help full">
        공고 윗부분에 보입니다. 조건에 못 미쳐도 지원은 받고, 지원서 화면에서 조건과 답을 나란히
        보여 드립니다. 지원자의 연차와 학위를 받으려면 아래 지원서 항목에서 경력과 학력을 켜 주세요.
      </p>
      <label>
        경력 조건
        <select
          name="criteriaCareer"
          value={career}
          onChange={(event) => setCareer(event.target.value)}
        >
          <option value="">정하지 않음(공고에 안 보임)</option>
          {Object.entries(CAREER_KINDS).map(([value, label]) => (
            <option key={value} value={value}>
              {value === "any" ? "경력 무관" : label}
            </option>
          ))}
        </select>
      </label>
      {career === "experienced" ? (
        <>
          <label>
            최소 연차
            <select
              name="criteriaMin"
              required
              value={min}
              onChange={(event) => setMin(event.target.value)}
            >
              <option value="">선택해 주세요</option>
              {years.map((n) => (
                <option key={n} value={n}>
                  {n}년
                </option>
              ))}
            </select>
          </label>
          <label>
            최대 연차(선택)
            <select name="criteriaMax" value={max} onChange={(event) => setMax(event.target.value)}>
              <option value="">제한 없음</option>
              {years
                // 최소를 올려 맞지 않게 된 값도 남겨, 말없이 "제한 없음"으로 바뀌지 않게 한다.
                .filter((n) => n >= Number(min) || String(n) === max)
                .map((n) => (
                  <option key={n} value={n}>
                    {n}년
                  </option>
                ))}
            </select>
          </label>
        </>
      ) : null}
      <label>
        학력 조건
        <select
          name="criteriaDegree"
          value={degree}
          onChange={(event) => setDegree(event.target.value)}
        >
          <option value="">정하지 않음(공고에 안 보임)</option>
          <option value="any">학력 무관</option>
          {Object.entries(DEGREES).map(([value, label]) => (
            <option key={value} value={value}>
              {value === "doctor" ? label : `${label} 이상`}
            </option>
          ))}
        </select>
      </label>
      {degree && degree !== "any" ? (
        <label className="consent">
          <input type="checkbox" name="criteriaExpected" defaultChecked={criteria.expected} /> 졸업
          예정도 지원 가능
        </label>
      ) : null}
    </fieldset>
  );
}

export function PostingForm({
  posting,
  orgId,
  jobCodeId,
  planId,
  content,
  options,
  shared,
}: {
  // 고칠 때만 있다
  posting?: { id: string; version: number; published: boolean };
  orgId: string;
  jobCodeId: string | null;
  planId?: string | null;
  content: PostingContent;
  // 게시한 공고는 조직·직무를 바꿀 수 없어 없다
  options: Options | null;
  // 게시한 공고의 회사 소개·복지가 지금 채용 설정과 다를 때만 있다
  shared?: { brandVersion: number };
}) {
  const { state, pending, form } = useAtsForm(savePostingAction);
  const [count, setCount] = useState(Math.max(1, content.form.questions.length));
  return (
    <form {...form} className="grid-form">
      {posting ? (
        <>
          <input type="hidden" name="id" value={posting.id} />
          <input type="hidden" name="version" value={posting.version} />
        </>
      ) : null}
      {planId ? <input type="hidden" name="planId" value={planId} /> : null}

      <fieldset className="form grid-form">
        <legend>기본 정보</legend>
        <label className="full">
          공고 제목
          <input
            type="text"
            name="title"
            required
            maxLength={100}
            defaultValue={content.title}
            placeholder="예: 백엔드 개발자"
          />
        </label>
        <label className="full">
          한 줄 소개(선택)
          <input
            type="text"
            name="tagline"
            maxLength={TAGLINE_MAX}
            defaultValue={content.tagline}
            placeholder="예: 고객의 문제를 가장 먼저 듣고, 해결책을 함께 만드는 자리입니다"
          />
        </label>
        {options ? (
          <>
            <label>
              조직
              <select name="orgId" required defaultValue={orgId}>
                <option value="" disabled>
                  조직을 선택하세요
                </option>
                {options.orgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {"\u00a0\u00a0".repeat(o.depth)}
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              직무(선택)
              <select name="jobCodeId" defaultValue={jobCodeId ?? ""}>
                <option value="">직무를 정하지 않음</option>
                {options.jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name} ({j.code})
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : null}
        <label>
          고용 형태
          <select name="employmentType" required defaultValue={content.employmentType}>
            {Object.entries(EMPLOYMENT_TYPES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          모집 인원(명)
          <input
            type="number"
            name="headcount"
            required
            min={1}
            max={1000}
            step={1}
            inputMode="numeric"
            defaultValue={content.headcount}
          />
        </label>
        <label>
          접수 마감일(비우면 채용할 때까지)
          <input type="date" name="closesOn" defaultValue={content.closesOn ?? ""} />
        </label>
        <label>
          근무지
          <input
            type="text"
            name="workLocation"
            maxLength={200}
            defaultValue={content.workLocation}
            placeholder="예: 서울 강남구 본사"
          />
        </label>
      </fieldset>

      <fieldset className="form grid-form">
        <legend>공고 내용</legend>
        <label>
          직무 소개
          <textarea name="summary" rows={3} maxLength={1000} defaultValue={content.summary} />
        </label>
        <label>
          주요 업무
          <textarea
            name="responsibilities"
            rows={5}
            defaultValue={content.responsibilities.join("\n")}
            placeholder="한 줄에 하나씩 적습니다"
          />
        </label>
        <label>
          자격요건
          <textarea
            name="requirements"
            rows={4}
            defaultValue={content.requirements.join("\n")}
            placeholder="한 줄에 하나씩, 이 일을 하는 데 꼭 필요한 것만 적습니다"
          />
        </label>
        <label>
          우대사항
          <textarea
            name="preferred"
            rows={3}
            defaultValue={content.preferred.join("\n")}
            placeholder="한 줄에 하나씩 적습니다"
          />
        </label>
        <label>
          근로조건
          <textarea
            name="conditions"
            rows={4}
            maxLength={2000}
            defaultValue={content.conditions}
            placeholder="임금, 근무 시간, 계약 기간, 수습 여부를 적습니다"
          />
          <span className="field-help">
            채용한 뒤 여기 적은 조건보다 불리하게 바꿀 수 없으니 사실대로 적어 주세요.
          </span>
        </label>
        <label>
          전형 안내(선택)
          <textarea
            name="process"
            rows={3}
            maxLength={1000}
            defaultValue={content.process}
            placeholder="예: 결과는 단계마다 메일로 알려 드립니다"
          />
          <span className="field-help">
            전형 절차는 "전형 단계"에서 정한 이름과 순서가 자동으로 보입니다. 여기에는 덧붙일 말만
            적어 주세요.
          </span>
        </label>
      </fieldset>

      <fieldset className="form grid-form">
        <legend>넣고 빼는 칸</legend>
        <p className="field-help full">
          체크한 칸만 지원자에게 보입니다. 내용이 없는 칸은 체크해도 보이지 않습니다. 회사 소개와
          복지는 <Link href="/ats/settings">채용 설정</Link>에 적은 내용을, 사진은 저장한 뒤 "공고
          꾸미기"에서 넣습니다.
        </p>
        <div className="section-picks full">
          {SECTION_KEYS.map((key) => (
            <label key={key} className="consent">
              <input
                type="checkbox"
                name={`section_${key}`}
                defaultChecked={content.sections.includes(key)}
              />{" "}
              {SECTIONS[key]}
            </label>
          ))}
        </div>
        <label>
          채용부서 소개(선택)
          <textarea
            name="teamIntro"
            rows={4}
            maxLength={INTRO_MAX}
            defaultValue={content.teamIntro}
            placeholder="예: 영업 3명, 기술 지원 2명이 함께 일합니다"
          />
        </label>
        <label>
          근무환경(선택)
          <textarea
            name="spaceIntro"
            rows={4}
            maxLength={INTRO_MAX}
            defaultValue={content.spaceIntro}
            placeholder="예: 지하철역에서 걸어서 5분이고, 집중해서 일하는 방이 따로 있습니다"
          />
        </label>
        {shared ? (
          <label className="consent full">
            <input type="checkbox" name="sharedRefresh" /> 회사 소개와 복지를 지금 채용 설정의
            내용으로 바꿉니다. 게시한 뒤 채용 설정이 바뀌었습니다.
            <input type="hidden" name="brandVersion" value={shared.brandVersion} />
          </label>
        ) : null}
      </fieldset>

      <CriteriaFields criteria={content.criteria} />

      <fieldset className="form grid-form">
        <legend>지원서 항목</legend>
        <p className="field-help full">
          이름, 이메일, 휴대폰은 항상 받습니다. 나머지는 꼭 필요한 것만 고르세요.
        </p>
        {FORM_FIELD_KEYS.map((key) => (
          <label key={key}>
            {FORM_FIELDS[key]}
            <select name={key} defaultValue={content.form[key]}>
              {Object.entries(FIELD_USES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ))}
        <div className="entry-list full">
          {Array.from({ length: count }, (_, i) => i).map((i) => {
            const question = content.form.questions[i];
            return (
              <div key={i} className="entry">
                <label className="full">
                  질문 {i + 1}(선택)
                  <input
                    type="text"
                    name={`question${i}`}
                    maxLength={200}
                    defaultValue={question?.label}
                    placeholder="예: 가장 어려웠던 장애 대응 경험을 알려 주세요"
                  />
                </label>
                <label className="consent">
                  <input
                    type="checkbox"
                    name={`questionLong${i}`}
                    defaultChecked={question?.long ?? true}
                  />{" "}
                  긴 답을 받음
                </label>
                <label className="consent">
                  <input
                    type="checkbox"
                    name={`questionRequired${i}`}
                    defaultChecked={question?.required ?? false}
                  />{" "}
                  꼭 답해야 함
                </label>
              </div>
            );
          })}
          {count < MAX_QUESTIONS ? (
            <button type="button" className="secondary" onClick={() => setCount(count + 1)}>
              질문 칸 더하기
            </button>
          ) : (
            <p className="field-help">질문은 {MAX_QUESTIONS}개까지 만들 수 있습니다.</p>
          )}
        </div>
        <p className="field-help full">
          사진, 주민등록번호, 나이, 성별, 키·몸무게, 출신 지역, 혼인 여부, 재산, 가족은 물을 수
          없습니다. 자주 쓰는 표현은 저장을 막지만 모두 찾지는 못하니 다른 말로도 묻지 마세요.
        </p>
      </fieldset>

      {posting?.published ? (
        <fieldset className="form grid-form">
          <legend>게시한 공고의 변경</legend>
          <label className="full">
            바꾼 이유
            <input type="text" name="reason" required maxLength={200} />
            <span className="field-help">
              변경 이력에 남고 HR 담당자와 경영진이 볼 수 있습니다.
            </span>
          </label>
          <label className="consent">
            <input type="checkbox" name="fairChange" required /> 지원자에게 불리하게 바꾸지
            않았거나, 바꿀 정당한 사유가 있습니다.
          </label>
        </fieldset>
      ) : null}
      <Result state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "저장 중…" : posting?.published ? "변경 저장" : "저장하고 미리 보기"}
      </button>
    </form>
  );
}

const STEP_TEXT = {
  publish: {
    button: "공고 게시",
    confirm:
      "공고 내용, 지원서 항목, 회사 소개, 복지, 보관 기간을 확인했습니다. 게시한 뒤에는 지울 수 없습니다.",
  },
  close: {
    button: "접수 마감",
    confirm: "마감하면 내용을 고치거나 다시 게시할 수 없음을 확인했습니다.",
  },
  end: { button: "공고 종료", confirm: "채용이 끝났음을 확인했습니다. 되돌릴 수 없습니다." },
} as const;

type Target = { id: string; version: number };

export function StepForm({
  id,
  version,
  step,
  retentionDays,
  brandVersion,
}: Target & { step: keyof typeof STEP_TEXT; retentionDays: number; brandVersion: number }) {
  const { state, pending, form } = useAtsForm(movePostingAction);
  const { button, confirm } = STEP_TEXT[step];
  const [asking, setAsking] = useState(false);
  return (
    <form {...form} className="form">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="step" value={step} />
      <input type="hidden" name="retentionDays" value={retentionDays} />
      <input type="hidden" name="brandVersion" value={brandVersion} />
      <label className="consent">
        <input type="checkbox" name="confirmed" required /> {confirm}
      </label>
      {step === "close" ? (
        <>
          <button
            type="submit"
            onClick={(event) => {
              // 확인 칸에서 Enter를 눌러도 이 단추를 거치므로 안내가 먼저 나온다.
              event.preventDefault();
              if (event.currentTarget.form?.reportValidity()) setAsking(true);
            }}
          >
            {button}
          </button>
          {asking ? (
            <WorkspaceDialog
              title="잡포털 공고도 마감했나요?"
              busy={pending}
              close={() => setAsking(false)}
            >
              <p>
                사람인, 잡코리아 같은 곳에 이 공고를 올렸다면 그쪽 공고는 자동으로 마감되지
                않습니다. 직접 마감해 주세요.
              </p>
              <p className="muted">
                여기서 마감하면 잡포털에 붙인 사진이 보이지 않고, 지원 단추를 눌러도 지원할 수
                없습니다.
              </p>
              <Result state={state} />
              <div className="button-row">
                <button type="submit" disabled={pending}>
                  {pending ? "처리 중…" : "확인했고, 마감합니다"}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={pending}
                  onClick={() => setAsking(false)}
                >
                  돌아가기
                </button>
              </div>
            </WorkspaceDialog>
          ) : null}
        </>
      ) : (
        <>
          <Result state={state} />
          <button type="submit" disabled={pending}>
            {pending ? "처리 중…" : button}
          </button>
        </>
      )}
    </form>
  );
}

export function DeleteDraftForm({ id, version }: Target) {
  const { state, pending, form } = useAtsForm(deleteDraftAction);
  return (
    <details>
      <summary>작성 중인 공고 지우기</summary>
      <form {...form} className="form">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <label className="consent">
          <input type="checkbox" name="confirmed" required /> 지우면 되돌릴 수 없음을 확인했습니다.
        </label>
        <Result state={state} />
        <button type="submit" className="danger" disabled={pending}>
          {pending ? "지우는 중…" : "공고 지우기"}
        </button>
      </form>
    </details>
  );
}

export function RetentionForm({ days, version }: { days: number; version: number }) {
  const { state, pending, form } = useAtsForm(retentionAction);
  return (
    <form {...form} className="form">
      <input type="hidden" name="version" value={version} />
      <label>
        보관 기간(일)
        <input
          type="number"
          name="days"
          required
          min={RETENTION.min}
          max={RETENTION.max}
          step={1}
          inputMode="numeric"
          defaultValue={days}
        />
        <span className="field-help">
          회사 내부 규칙에 맞춰 {RETENTION.min}일~3년(1,095일)에서 정합니다. 1년은 365일, 2년은
          730일입니다. 처음 값은 {RETENTION.default}일입니다.
        </span>
        <span className="field-help">
          지원자는 지원할 때 이 기간에 동의합니다. 길게 정할 때는 내부 규칙 같은 근거를 갖춰 주세요.
        </span>
      </label>
      <Result state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "저장 중…" : "보관 기간 저장"}
      </button>
    </form>
  );
}

export function CareerForm({
  slug,
  open,
  version,
}: {
  slug: string;
  open: boolean;
  version: number;
}) {
  const { state, pending, form } = useAtsForm(careerAction);
  const [value, setValue] = useState(slug);
  const [on, setOn] = useState(open);
  return (
    <form {...form} className="form">
      <input type="hidden" name="version" value={version} />
      <label>
        주소
        <input
          name="slug"
          required
          minLength={3}
          maxLength={40}
          autoComplete="off"
          spellCheck={false}
          placeholder="예: my-company"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <span className="field-help">
          영문 소문자, 숫자, 붙임표(-)로 3~40자. 채용 페이지는 /careers/{value.trim() || "주소"}
          입니다.
        </span>
      </label>
      <label className="consent">
        <input type="checkbox" name="open" checked={on} onChange={(e) => setOn(e.target.checked)} />{" "}
        채용 페이지 열기
      </label>
      {open && (!on || value.trim() !== slug) ? (
        <label className="consent">
          <input type="checkbox" name="confirmed" required /> 이미 알린 주소와 지원자가 받은 확인
          링크를 쓸 수 없게 됨을 확인했습니다.
        </label>
      ) : null}
      <Result state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "저장 중…" : "채용 페이지 저장"}
      </button>
    </form>
  );
}
