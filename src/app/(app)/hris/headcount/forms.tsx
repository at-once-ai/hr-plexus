"use client";

import {
  createContext,
  type FormEvent,
  type ReactNode,
  startTransition,
  useActionState,
  useContext,
  useState,
} from "react";
import {
  cancelPlanAction,
  createPlanAction,
  type HeadcountActionState,
  updatePlanAction,
} from "./actions";

const INIT: HeadcountActionState = {};

// 수정·취소하면 그 줄이 새로 그려지거나 사라지므로 결과는 표 바깥에서 알린다.
const Notify = createContext<(message: string) => void>(() => {});

export function HeadcountNotice({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState("");
  return (
    <Notify.Provider value={setMessage}>
      <div role="status">{message ? <p className="alert success">{message}</p> : null}</div>
      {children}
    </Notify.Provider>
  );
}

function useNoticeAction(
  action: (prev: HeadcountActionState, data: FormData) => Promise<HeadcountActionState>,
) {
  const notify = useContext(Notify);
  return useActionState(async (prev: HeadcountActionState, data: FormData) => {
    notify("");
    const next = await action(prev, data);
    if (next.message) notify(next.message);
    return next.error ? next : INIT;
  }, INIT);
}

// 오류가 나도 입력한 값이 지워지지 않도록 직접 보낸다.
function keepInput(action: (data: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  };
}

function Result({ state }: { state: HeadcountActionState }) {
  return state.error ? (
    <p className="alert danger" role="alert">
      {state.error}
    </p>
  ) : null;
}

function PlanFields({
  plan,
}: {
  plan?: { startDate: string; endDate: string; planned: number; note: string | null };
}) {
  return (
    <>
      <label className="field">
        시작일
        <input type="date" name="startDate" required defaultValue={plan?.startDate} />
      </label>
      <label className="field">
        종료일
        <input type="date" name="endDate" required defaultValue={plan?.endDate} />
      </label>
      <label className="field">
        계획 인원(명)
        <input
          type="number"
          name="planned"
          required
          min={0}
          max={100000}
          step={1}
          inputMode="numeric"
          defaultValue={plan?.planned}
        />
      </label>
      <label className="field">
        메모(선택)
        <input
          type="text"
          name="note"
          maxLength={200}
          defaultValue={plan?.note ?? ""}
          placeholder="예: 신규 고객사 대응"
        />
      </label>
    </>
  );
}

export function CreatePlanForm({
  orgs,
  jobs,
}: {
  orgs: { id: string; name: string; depth: number }[];
  jobs: { id: string; code: string; name: string }[];
}) {
  const [state, action, pending] = useNoticeAction(createPlanAction);
  return (
    <form action={action} onSubmit={keepInput(action)} className="form grid-form">
      <label className="field">
        조직
        <select name="orgId" required defaultValue="">
          <option value="" disabled>
            조직을 선택하세요
          </option>
          {orgs.map((o) => (
            <option key={o.id} value={o.id}>
              {"\u00a0\u00a0".repeat(o.depth)}
              {o.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        직무(선택)
        <select name="jobCodeId" defaultValue="">
          <option value="">조직 전체</option>
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name} ({j.code})
            </option>
          ))}
        </select>
      </label>
      <PlanFields />
      <button type="submit" disabled={pending}>
        {pending ? "등록 중…" : "정원 등록"}
      </button>
      <Result state={state} />
    </form>
  );
}

export function PlanManage({
  label,
  plan,
}: {
  label: string;
  plan: {
    id: string;
    version: number;
    startDate: string;
    endDate: string;
    planned: number;
    note: string | null;
  };
}) {
  const [updated, update, updating] = useNoticeAction(updatePlanAction);
  const [cancelled, cancel, cancelling] = useNoticeAction(cancelPlanAction);
  return (
    <details>
      <summary aria-label={`${label} 정원 수정 또는 취소`}>수정·취소</summary>
      <form action={update} onSubmit={keepInput(update)} className="form grid-form">
        <input type="hidden" name="planId" value={plan.id} />
        <input type="hidden" name="version" value={plan.version} />
        <PlanFields plan={plan} />
        <button type="submit" disabled={updating || cancelling}>
          {updating ? "저장 중…" : "수정 저장"}
        </button>
        <Result state={updated} />
      </form>
      <form action={cancel}>
        <input type="hidden" name="planId" value={plan.id} />
        <input type="hidden" name="version" value={plan.version} />
        <label className="consent">
          <input type="checkbox" required /> 취소하면 목록과 계산에서 빠지고 되돌릴 수 없음을
          확인했습니다.
        </label>
        <button type="submit" className="danger" disabled={updating || cancelling}>
          {cancelling ? "취소하는 중…" : "이 계획 취소"}
        </button>
        <Result state={cancelled} />
      </form>
    </details>
  );
}
