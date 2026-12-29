"use client";

import { correctionAction } from "../actions";
import { useAttendanceForm } from "../use-form";

export function CorrectionRequestForm({ defaultDate }: { defaultDate: string }) {
  const { state, pending, form } = useAttendanceForm(correctionAction);
  return (
    <form {...form} className="grid-form">
      <input type="hidden" name="op" value="request" />
      <label>
        근무일
        <input type="date" name="workDate" defaultValue={defaultDate} required />
      </label>
      <label>
        출근 시각
        <input type="time" name="clockInTime" defaultValue="09:00" required />
      </label>
      <label>
        퇴근 시각(선택)
        <input type="time" name="clockOutTime" defaultValue="18:00" />
      </label>
      <label>
        추가 휴게(분)
        <input type="number" name="breakMinutes" min={0} max={480} defaultValue={0} />
      </label>
      <label className="consent">
        <input type="checkbox" name="clockOutNextDay" /> 퇴근이 다음 날입니다(야간·교대)
      </label>
      <label className="full">
        정정 사유
        <input
          type="text"
          name="reason"
          maxLength={300}
          placeholder="예: 외근 복귀 후 퇴근 체크 누락"
          required
        />
      </label>
      {state.ok && (
        <p className="alert success" role="status">
          {state.ok}
        </p>
      )}
      {state.error && (
        <p className="alert danger" role="alert">
          {state.error}
        </p>
      )}
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "요청 중..." : "정정 요청 제출"}
      </button>
    </form>
  );
}

export function CancelCorrectionButton({ requestId }: { requestId: string }) {
  const { state, pending, form } = useAttendanceForm(correctionAction);
  return (
    <form {...form}>
      <input type="hidden" name="op" value="cancel" />
      <input type="hidden" name="requestId" value={requestId} />
      <button type="submit" className="secondary small" disabled={pending}>
        {pending ? "취소 중..." : "요청 취소"}
      </button>
      {state.error && (
        <p className="alert danger" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}

export function DecideCorrectionForm({ requestId }: { requestId: string }) {
  const { state, pending, form } = useAttendanceForm(correctionAction);
  return (
    <form {...form} className="inline-row">
      <input type="hidden" name="requestId" value={requestId} />
      <input
        type="text"
        name="note"
        maxLength={300}
        placeholder="처리 메모 (반려 시 필수)"
        aria-label="처리 메모"
      />
      <button type="submit" name="op" value="approve" className="btn small" disabled={pending}>
        승인
      </button>
      <button type="submit" name="op" value="reject" className="danger small" disabled={pending}>
        반려
      </button>
      {state.error && (
        <p className="alert danger" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}

export function DecidePlaceCheckForm({ checkId }: { checkId: string }) {
  const { state, pending, form } = useAttendanceForm(correctionAction);
  return (
    <form {...form} className="inline-row">
      <input type="hidden" name="checkId" value={checkId} />
      <input
        type="text"
        name="note"
        maxLength={300}
        placeholder="처리 메모 (반려 시 필수)"
        aria-label="처리 메모"
      />
      <button
        type="submit"
        name="op"
        value="place_approve"
        className="btn small"
        disabled={pending}
      >
        승인
      </button>
      <button
        type="submit"
        name="op"
        value="place_reject"
        className="danger small"
        disabled={pending}
      >
        반려
      </button>
      {state.error && (
        <p className="alert danger" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}

export function HrManualEditForm({
  employees,
  defaultDate,
}: {
  employees: Array<{ id: string; empNo: string; name: string }>;
  defaultDate: string;
}) {
  const { state, pending, form } = useAttendanceForm(correctionAction);
  return (
    <form {...form} className="grid-form">
      <input type="hidden" name="op" value="hr_edit" />
      <label>
        대상 사원
        <select name="employeeId" required>
          <option value="">사원 선택</option>
          {employees.map((e) => (
            <option key={e.id} value={e.id}>
              {e.empNo} {e.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        근무일
        <input type="date" name="workDate" defaultValue={defaultDate} required />
      </label>
      <label>
        출근 시각
        <input type="time" name="clockInTime" defaultValue="09:00" required />
      </label>
      <label>
        퇴근 시각(선택)
        <input type="time" name="clockOutTime" defaultValue="18:00" />
      </label>
      <label>
        추가 휴게(분)
        <input type="number" name="breakMinutes" min={0} max={480} defaultValue={0} />
      </label>
      <label className="consent">
        <input type="checkbox" name="clockOutNextDay" /> 퇴근이 다음 날입니다(야간·교대)
      </label>
      <label className="full">
        수정 사유(감사 기록에 남습니다)
        <input
          type="text"
          name="reason"
          maxLength={300}
          placeholder="예: 출장 증빙 확인 반영"
          required
        />
      </label>
      {state.ok && (
        <p className="alert success" role="status">
          {state.ok}
        </p>
      )}
      {state.error && (
        <p className="alert danger" role="alert">
          {state.error}
        </p>
      )}
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "저장 중..." : "근태 기록 수정 저장"}
      </button>
    </form>
  );
}
