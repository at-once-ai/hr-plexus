"use client";

import { useActionState } from "react";
import { LEAVE_UNIT_LABELS } from "@/modules/attendance/labels";
import { useFormAction } from "../../../form-tools";
import {
  adjustAnnualLeaveAction,
  cancelLeaveAction,
  createLeaveTypeAction,
  decideLeaveAction,
  type LeaveActionState,
  requestLeaveAction,
  seedDefaultLeaveTypesAction,
  syncAllAnnualLeaveAction,
  toggleLeaveTypeAction,
} from "./actions";

const INIT: LeaveActionState = { ok: false };

function useLeaveForm(
  action: (state: LeaveActionState, data: FormData) => Promise<LeaveActionState>,
) {
  return useFormAction<LeaveActionState>(action, INIT, (state) => state.ok);
}

export function LeaveRequestForm({
  leaveTypes,
  today,
}: {
  leaveTypes: Array<{
    id: string;
    code: string;
    name: string;
    isAnnual: boolean;
    allowHalfDay: boolean;
  }>;
  today: string;
}) {
  const { state, pending, form } = useLeaveForm(requestLeaveAction);
  if (leaveTypes.length === 0) {
    return <p className="muted">등록된 활성 휴가 유형이 없습니다. HR 담당자에게 문의해 주세요.</p>;
  }
  return (
    <form {...form} className="grid-form">
      <label>
        휴가 유형
        <select name="leaveTypeId" required defaultValue={leaveTypes[0]?.id ?? ""}>
          {leaveTypes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.code}){t.isAnnual ? " · 연차 차감" : ""}
            </option>
          ))}
        </select>
      </label>
      <label>
        단위
        <select name="unit" defaultValue="day">
          <option value="day">{LEAVE_UNIT_LABELS.day}</option>
          <option value="half_am">{LEAVE_UNIT_LABELS.half_am} (0.5일)</option>
          <option value="half_pm">{LEAVE_UNIT_LABELS.half_pm} (0.5일)</option>
        </select>
      </label>
      <label>
        시작일
        <input type="date" name="startDate" defaultValue={today} required />
      </label>
      <label>
        종료일(반차는 시작일과 같게)
        <input type="date" name="endDate" defaultValue={today} required />
      </label>
      <label className="full">
        사유
        <input
          type="text"
          name="reason"
          required
          maxLength={300}
          placeholder="휴가 사유를 입력하세요"
        />
      </label>
      <button type="submit" disabled={pending}>
        {pending ? "신청 중…" : "휴가 신청"}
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

export function CancelLeaveButton({ requestId }: { requestId: string }) {
  const { state, pending, form } = useLeaveForm(cancelLeaveAction);
  return (
    <form {...form} className="inline-row">
      <input type="hidden" name="requestId" value={requestId} />
      <button type="submit" className="secondary" disabled={pending}>
        {pending ? "취소 중…" : "취소"}
      </button>
      {state.error ? <span className="alert danger">{state.error}</span> : null}
    </form>
  );
}

export function DecideLeaveForm({ requestId }: { requestId: string }) {
  const { state, pending, form } = useLeaveForm(decideLeaveAction);
  return (
    <form {...form} className="inline-row">
      <input type="hidden" name="requestId" value={requestId} />
      <input
        type="text"
        name="note"
        maxLength={300}
        placeholder="의견(선택)"
        aria-label="처리 의견"
      />
      <button type="submit" name="decision" value="approved" disabled={pending}>
        승인
      </button>
      <button type="submit" name="decision" value="rejected" className="danger" disabled={pending}>
        반려
      </button>
      {state.error ? <span className="alert danger">{state.error}</span> : null}
      {state.message ? <span className="alert success">{state.message}</span> : null}
    </form>
  );
}

export function HrLeaveSyncButtons() {
  const [seedState, seedAction, seedPending] = useActionState(seedDefaultLeaveTypesAction, INIT);
  const [syncState, syncAction, syncPending] = useActionState(syncAllAnnualLeaveAction, INIT);
  return (
    <div className="inline-row">
      <form action={seedAction}>
        <button type="submit" className="secondary" disabled={seedPending}>
          {seedPending ? "초기화 중…" : "기본 휴가 유형 4종 준비"}
        </button>
        {seedState.error ? <p className="alert danger">{seedState.error}</p> : null}
        {seedState.message ? <p className="alert success">{seedState.message}</p> : null}
      </form>
      <form action={syncAction}>
        <button type="submit" disabled={syncPending}>
          {syncPending ? "동기화 중…" : "전사 연차 자동 부여 동기화"}
        </button>
        {syncState.error ? <p className="alert danger">{syncState.error}</p> : null}
        {syncState.message ? <p className="alert success">{syncState.message}</p> : null}
      </form>
    </div>
  );
}

export function CreateLeaveTypeForm() {
  const { state, pending, form } = useLeaveForm(createLeaveTypeAction);
  return (
    <form {...form} className="grid-form">
      <label>
        코드
        <input type="text" name="code" required maxLength={40} placeholder="예: REFRESH" />
      </label>
      <label>
        이름
        <input type="text" name="name" required maxLength={80} placeholder="예: 리프레시 휴가" />
      </label>
      <label>
        1회 최대 일수(선택)
        <input type="number" name="maxDaysPerRequest" min={1} max={365} placeholder="예: 10" />
      </label>
      <label className="consent">
        <input type="checkbox" name="isAnnual" /> 연차 잔여에서 차감
      </label>
      <label className="consent">
        <input type="checkbox" name="paid" defaultChecked /> 유급 휴가
      </label>
      <label className="consent">
        <input type="checkbox" name="allowHalfDay" defaultChecked /> 반차 허용
      </label>
      <button type="submit" disabled={pending}>
        {pending ? "등록 중…" : "휴가 유형 등록"}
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

export function ToggleLeaveTypeButton({
  leaveTypeId,
  active,
}: {
  leaveTypeId: string;
  active: boolean;
}) {
  const { state, pending, form } = useLeaveForm(toggleLeaveTypeAction);
  return (
    <form {...form} className="inline-row">
      <input type="hidden" name="leaveTypeId" value={leaveTypeId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <button type="submit" className="secondary" disabled={pending}>
        {active ? "중지" : "재개"}
      </button>
      {state.error ? <span className="alert danger">{state.error}</span> : null}
    </form>
  );
}

export function AdjustAnnualLeaveForm({
  employees,
  today,
  yearEnd,
}: {
  employees: Array<{ id: string; empNo: string; name: string }>;
  today: string;
  yearEnd: string;
}) {
  const { state, pending, form } = useLeaveForm(adjustAnnualLeaveAction);
  if (employees.length === 0) return null;
  return (
    <form {...form} className="grid-form">
      <label>
        대상 사원
        <select name="employeeId" required>
          {employees.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name} ({e.empNo})
            </option>
          ))}
        </select>
      </label>
      <label>
        조정 일수(0.5일 단위, 빼려면 음수)
        <input
          type="number"
          name="days"
          step={0.5}
          min={-365}
          max={365}
          required
          defaultValue={1}
        />
      </label>
      <label>
        효력 시작일
        <input type="date" name="effectiveFrom" required defaultValue={today} />
      </label>
      <label>
        소멸일
        <input type="date" name="expiresOn" required defaultValue={yearEnd} />
      </label>
      <label className="full">
        조정 사유
        <input
          type="text"
          name="note"
          required
          maxLength={200}
          placeholder="포상·이월·오류 정정 등"
        />
      </label>
      <button type="submit" disabled={pending}>
        {pending ? "반영 중…" : "연차 수동 조정"}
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
