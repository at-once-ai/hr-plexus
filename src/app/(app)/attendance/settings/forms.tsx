"use client";

import { useState } from "react";
import type { AttendanceSettingsDto } from "@/modules/attendance";
import {
  formatMinuteOfDay,
  PLACE_RULE_LABELS,
  WEEKDAY_LABELS,
  WORK_TYPE_KIND_LABELS,
} from "@/modules/attendance/labels";
import { settingsAction } from "../actions";
import { useAttendanceForm } from "../use-form";
import { LocationFields } from "./location-fields";

export function CreateWorkTypeForm() {
  const { state, pending, form } = useAttendanceForm(settingsAction);
  const [kind, setKind] = useState<"fixed" | "staggered" | "flexible" | "shift">("fixed");

  return (
    <form {...form} onReset={() => setKind("fixed")} className="grid-form">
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
      <fieldset>
        <legend>소정근로요일</legend>
        <div className="options">
          {WEEKDAY_LABELS.map((label, idx) => (
            <label key={label}>
              <input
                type="checkbox"
                name="workDays"
                value={idx}
                defaultChecked={idx >= 1 && idx <= 5}
              />
              {label}
            </label>
          ))}
        </div>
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
          <input type="checkbox" name="endNextDay" /> 퇴근이 다음 날입니다(야간 교대)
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
  const { state, pending, form } = useAttendanceForm(settingsAction);
  return (
    <form {...form}>
      <input type="hidden" name="op" value="toggle_work_type" />
      <input type="hidden" name="workTypeId" value={workTypeId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <button type="submit" className="secondary small" disabled={pending}>
        {active ? "사용 중지" : "다시 사용"}
      </button>
      {state.error && (
        <p className="alert danger" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}

export function AssignWorkTypeForm({
  employees,
  workTypes,
  defaultDate,
}: {
  employees: Array<{ id: string; empNo: string; name: string }>;
  workTypes: Array<{
    id: string;
    code: string;
    name: string;
    kind: string;
    startMinute: number;
    flexStartMin: number | null;
    flexStartMax: number | null;
  }>;
  defaultDate: string;
}) {
  const { state, pending, form } = useAttendanceForm(settingsAction);
  const [workTypeId, setWorkTypeId] = useState("");
  const staggered = workTypes.find((wt) => wt.id === workTypeId && wt.kind === "staggered");
  return (
    <form {...form} onReset={() => setWorkTypeId("")} className="grid-form">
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
        <select
          name="workTypeId"
          value={workTypeId}
          onChange={(e) => setWorkTypeId(e.target.value)}
          required
        >
          <option value="">근무 유형 선택</option>
          {workTypes.map((wt) => (
            <option key={wt.id} value={wt.id}>
              {wt.code} — {wt.name}
            </option>
          ))}
        </select>
      </label>
      {staggered && (
        <label>
          이 사원의 출근 시각
          <input
            key={staggered.id}
            type="time"
            name="startTime"
            min={formatMinuteOfDay(staggered.flexStartMin ?? 0)}
            max={formatMinuteOfDay(staggered.flexStartMax ?? 1439)}
            defaultValue={formatMinuteOfDay(staggered.startMinute)}
            aria-describedby="staggered-help"
            required
          />
        </label>
      )}
      <label>
        적용 시작일
        <input type="date" name="effectiveFrom" defaultValue={defaultDate} required />
      </label>
      <label>
        배정 메모(선택)
        <input type="text" name="note" maxLength={200} placeholder="예: 2027년 1월 교대조 편성" />
      </label>
      {staggered && (
        <p className="field-help full" id="staggered-help">
          출근 시각은 {formatMinuteOfDay(staggered.flexStartMin ?? 0)}~
          {formatMinuteOfDay(staggered.flexStartMax ?? 1439)} 사이로 정합니다. 지각·조퇴의 기준이
          됩니다.
        </p>
      )}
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
        {pending ? "배정 중..." : "근무 유형 배정"}
      </button>
    </form>
  );
}

export function AssignPlaceRuleForm({
  employees,
  defaultDate,
}: {
  employees: Array<{ id: string; empNo: string; name: string }>;
  defaultDate: string;
}) {
  const { state, pending, form } = useAttendanceForm(settingsAction);
  return (
    <form {...form} className="grid-form">
      <input type="hidden" name="op" value="assign_place_rule" />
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
        체크 장소 규칙
        <select name="rule" required>
          <option value="">규칙 선택</option>
          {(["office", "hybrid", "remote"] as const).map((rule) => (
            <option key={rule} value={rule}>
              {PLACE_RULE_LABELS[rule]}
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
        <input type="text" name="note" maxLength={200} placeholder="예: 주 2일 재택" />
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
        {pending ? "배정 중..." : "장소 규칙 배정"}
      </button>
    </form>
  );
}

export function AttendanceSettingsForm({
  settings,
  locationAvailable,
}: {
  settings: AttendanceSettingsDto;
  locationAvailable: boolean;
}) {
  const { state, pending, form } = useAttendanceForm(settingsAction, { reset: false });
  return (
    <form {...form} className="grid-form">
      <input type="hidden" name="op" value="update_settings" />
      <label>
        주 52시간 계산 시작 요일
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
      <label>
        회사 기본 체크 장소 규칙
        <select name="defaultPlaceRule" defaultValue={settings.defaultPlaceRule}>
          <option value="remote">원격(장소 확인 없음)</option>
          <option value="office">출근 전용(사업장 확인)</option>
          <option value="hybrid">혼합(사무실·재택·외근 선택)</option>
        </select>
      </label>
      <p className="field-help full">
        출근 전용·혼합 규칙은 아래 방법으로 사업장을 확인합니다. 둘 다 켜면 하나만 맞아도 됩니다.
      </p>
      <fieldset className="form">
        <legend>사업장 확인 1: 사내 네트워크</legend>
        <label>
          <input
            type="checkbox"
            name="ipRestrictionEnabled"
            defaultChecked={settings.ipRestrictionEnabled}
          />
          등록한 사내 네트워크이면 사업장으로 확인
        </label>
        <label>
          허용 네트워크 주소
          <textarea
            name="allowedCidrs"
            rows={3}
            defaultValue={settings.allowedCidrs.join("\n")}
            placeholder="예: 203.0.113.0/24"
            aria-describedby="cidr-help"
          />
        </label>
        <p className="field-help" id="cidr-help">
          한 줄에 하나씩, 최대 30개까지 적습니다. 서버의 신뢰 프록시 설정이 끝난 뒤에 켜세요.
        </p>
      </fieldset>
      <fieldset className="form">
        <legend>사업장 확인 2: 사업장 반경</legend>
        {!locationAvailable && (
          <p className="alert">
            이 서비스는 아직 위치 확인을 제공하지 않습니다. 사내 네트워크 확인을 사용해 주세요.
          </p>
        )}
        <label>
          <input
            type="checkbox"
            name="locationRestrictionEnabled"
            defaultChecked={locationAvailable && settings.locationRestrictionEnabled}
            disabled={!locationAvailable}
          />
          등록한 사업장 반경 안이면 사업장으로 확인
        </label>
        <p className="field-help">
          동의한 직원만 위치를 확인합니다. 좌표는 저장하지 않고 반경 안인지 여부와 사업장 이름만
          기록합니다. 켜기 전에 직원에게 알리고 노사협의가 필요한지 확인하세요.
        </p>
        <LocationFields initial={settings.allowedLocations} />
      </fieldset>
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
        {pending ? "저장 중..." : "회사 근태 설정 저장"}
      </button>
    </form>
  );
}
