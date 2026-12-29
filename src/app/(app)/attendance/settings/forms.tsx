"use client";

import { useActionState, useState } from "react";
import type { AttendanceSettingsDto } from "@/modules/attendance";
import { WEEKDAY_LABELS, WORK_TYPE_KIND_LABELS } from "@/modules/attendance/labels";
import { type AttendanceActionState, settingsAction } from "../actions";

export function CreateWorkTypeForm() {
  const [state, action, pending] = useActionState<AttendanceActionState, FormData>(
    settingsAction,
    {},
  );
  const [kind, setKind] = useState<"fixed" | "staggered" | "flexible" | "shift">("fixed");

  return (
    <form action={action} className="grid-form">
      <input type="hidden" name="op" value="create_work_type" />
      <label>
        코드(영문·숫자)
        <input type="text" name="code" placeholder="예: FIXED-9TO6" maxLength={40} required />
      </label>
      <label>
        근무 유형 이름
        <input
          type="text"
          name="name"
          placeholder="예: 일반 고정근무(09~18)"
          maxLength={80}
          required
        />
      </label>
      <label>
        유형 종류
        <select name="kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          {(["fixed", "staggered", "flexible", "shift"] as const).map((k) => (
            <option key={k} value={k}>
              {WORK_TYPE_KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="consent">
        <legend>소정근로요일</legend>
        {WEEKDAY_LABELS.map((label, idx) => (
          <label key={label}>
            <input
              type="checkbox"
              name="workDays"
              value={idx}
              defaultChecked={idx >= 1 && idx <= 5}
            />{" "}
            {label}
          </label>
        ))}
      </fieldset>
      <label>
        기준 출근 시각
        <input type="time" name="startTime" defaultValue="09:00" required />
      </label>
      <label>
        기준 퇴근 시각
        <input type="time" name="endTime" defaultValue="18:00" required />
      </label>
      {kind === "shift" && (
        <label className="consent">
          <input type="checkbox" name="endNextDay" /> 익일 종료(야간 교대 자정 넘김)
        </label>
      )}
      {kind === "staggered" && (
        <>
          <label>
            시차 출근 가능 시작
            <input type="time" name="flexStartMin" defaultValue="08:00" required />
          </label>
          <label>
            시차 출근 가능 마감
            <input type="time" name="flexStartMax" defaultValue="10:00" required />
          </label>
        </>
      )}
      {kind === "flexible" && (
        <>
          <label>
            코어타임 시작(선택)
            <input type="time" name="coreStartTime" defaultValue="10:00" />
          </label>
          <label>
            코어타임 종료(선택)
            <input type="time" name="coreEndTime" defaultValue="15:00" />
          </label>
          <label>
            정산 기간(주, 1~4)
            <input type="number" name="settlementWeeks" min={1} max={4} defaultValue={4} />
          </label>
        </>
      )}
      <label className="consent">
        <input type="checkbox" name="autoBreakStatutory" defaultChecked /> 근로기준법 제54조 기본
        휴게 자동 적용(4시간 30분 · 8시간 60분)
      </label>
      <label>
        최소 고정 휴게(분)
        <input type="number" name="fixedBreakMinutes" min={0} max={480} defaultValue={0} />
      </label>
      {state.ok && <p className="alert ok">{state.ok}</p>}
      {state.error && <p className="alert danger">{state.error}</p>}
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "등록 중..." : "근무 유형 등록"}
      </button>
    </form>
  );
}

export function ToggleWorkTypeButton({
  workTypeId,
  active,
}: {
  workTypeId: string;
  active: boolean;
}) {
  const [state, action, pending] = useActionState<AttendanceActionState, FormData>(
    settingsAction,
    {},
  );
  return (
    <form action={action}>
      <input type="hidden" name="op" value="toggle_work_type" />
      <input type="hidden" name="workTypeId" value={workTypeId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <button type="submit" className="secondary small" disabled={pending}>
        {active ? "사용 중지" : "다시 사용"}
      </button>
      {state.error && <p className="alert danger">{state.error}</p>}
    </form>
  );
}

export function AssignWorkTypeForm({
  employees,
  workTypes,
  defaultDate,
}: {
  employees: Array<{ id: string; empNo: string; name: string }>;
  workTypes: Array<{ id: string; code: string; name: string }>;
  defaultDate: string;
}) {
  const [state, action, pending] = useActionState<AttendanceActionState, FormData>(
    settingsAction,
    {},
  );
  return (
    <form action={action} className="grid-form">
      <input type="hidden" name="op" value="assign_work_type" />
      <label>
        사원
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
        근무 유형
        <select name="workTypeId" required>
          <option value="">근무 유형 선택</option>
          {workTypes.map((wt) => (
            <option key={wt.id} value={wt.id}>
              {wt.code} — {wt.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        적용 시작일
        <input type="date" name="effectiveFrom" defaultValue={defaultDate} required />
      </label>
      <label>
        배정 메모(선택)
        <input type="text" name="note" maxLength={200} placeholder="예: 2027년 1월 교대조 편성" />
      </label>
      {state.ok && <p className="alert ok">{state.ok}</p>}
      {state.error && <p className="alert danger">{state.error}</p>}
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "배정 중..." : "근무 유형 배정"}
      </button>
    </form>
  );
}

export function AttendanceSettingsForm({ settings }: { settings: AttendanceSettingsDto }) {
  const [state, action, pending] = useActionState<AttendanceActionState, FormData>(
    settingsAction,
    {},
  );
  return (
    <form action={action} className="grid-form">
      <input type="hidden" name="op" value="update_settings" />
      <label>
        주 52시간 기준 시작 요일
        <select name="weekStartDay" defaultValue={String(settings.weekStartDay)}>
          {WEEKDAY_LABELS.map((label, idx) => (
            <option key={label} value={idx}>
              {label}요일
            </option>
          ))}
        </select>
      </label>
      <label>
        연차 산정 기준
        <select name="annualLeaveBasis" defaultValue={settings.annualLeaveBasis}>
          <option value="hire_date">입사일 기준(기본)</option>
          <option value="fiscal_year">회계연도 기준(1월 1일)</option>
        </select>
      </label>
      <label className="consent">
        <input
          type="checkbox"
          name="ipRestrictionEnabled"
          defaultChecked={settings.ipRestrictionEnabled}
        />{" "}
        사내 IP 대역 체크 제한 사용(신뢰 프록시 헤더 검증 필요)
      </label>
      <label>
        허용 IP / CIDR 목록(줄바꿈 또는 쉼표 구분, 최대 30개)
        <textarea
          name="allowedCidrs"
          rows={3}
          defaultValue={settings.allowedCidrs.join("\n")}
          placeholder="예: 203.0.113.0/24"
        />
      </label>
      <label className="consent">
        <input
          type="checkbox"
          name="locationRestrictionEnabled"
          defaultChecked={settings.locationRestrictionEnabled}
        />{" "}
        사업장 위치 반경 제한 사용(사원 GPS 원문은 저장하지 않고 반경 일치 여부만 기록)
      </label>
      <label>
        허용 사업장 위치 JSON 배열(최대 20개)
        <textarea
          name="allowedLocationsJson"
          rows={4}
          defaultValue={JSON.stringify(settings.allowedLocations, null, 2)}
          placeholder='[{"name":"본사","lat":37.5012,"lng":127.0396,"radiusMeters":200}]'
        />
      </label>
      {state.ok && <p className="alert ok">{state.ok}</p>}
      {state.error && <p className="alert danger">{state.error}</p>}
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "저장 중..." : "회사 근태 설정 저장"}
      </button>
    </form>
  );
}
