"use client";

import { type ReactNode, useActionState, useState, useTransition } from "react";
import { type AttendanceActionState, clockAction } from "./actions";

type ClockState = {
  employedToday: boolean;
  canClockIn: boolean;
  canClockOut: boolean;
  today: string;
  openWorkDate: string | null;
  openClockInAt: Date | null;
  missedWorkDate: string | null;
  ipRestrictionEnabled: boolean;
  locationRestrictionEnabled: boolean;
};

export function ClockPanel({
  state: clock,
  openClockInLabel,
  children,
}: {
  state: ClockState;
  openClockInLabel: string | null;
  children?: ReactNode;
}) {
  const {
    canClockIn,
    canClockOut,
    openWorkDate,
    ipRestrictionEnabled,
    locationRestrictionEnabled,
  } = clock;
  const overnight = canClockOut && openWorkDate !== clock.today;
  const [state, dispatch, pending] = useActionState<AttendanceActionState, FormData>(
    clockAction,
    {},
  );
  const [geoPending, startGeo] = useTransition();
  const [geoLoading, setGeoLoading] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [breakMinutes, setBreakMinutes] = useState("0");
  const [confirming, setConfirming] = useState<string | null>(null);

  // 출근 직후 같은 자리를 또 누르거나, 어제 퇴근을 잊은 채 습관대로 누르는 실수를 한 번 막는다.
  function press() {
    if (!canClockOut) return submitCheck("clock_in");
    const minutes = clock.openClockInAt
      ? (Date.now() - new Date(clock.openClockInAt).getTime()) / 60_000
      : 0;
    if (overnight) {
      setConfirming(`${openWorkDate} 근무의 퇴근을 지금 시각으로 기록합니다.`);
    } else if (minutes < 10) {
      setConfirming("출근한 지 10분이 지나지 않았습니다. 퇴근을 기록할까요?");
    } else submitCheck("clock_out");
  }

  function submitCheck(kind: "clock_in" | "clock_out") {
    setGeoError(null);
    setConfirming(null);
    const buildAndSend = (coords: { lat: number; lng: number } | null) => {
      const fd = new FormData();
      fd.set("kind", kind);
      fd.set("source", window.innerWidth <= 768 ? "mobile" : "web");
      if (kind === "clock_out") fd.set("manualBreakMinutes", breakMinutes || "0");
      if (coords) {
        fd.set("lat", String(coords.lat));
        fd.set("lng", String(coords.lng));
      }
      startGeo(() => {
        dispatch(fd);
      });
    };

    if (!locationRestrictionEnabled) {
      buildAndSend(null);
      return;
    }

    if (!navigator.geolocation) {
      setGeoError("이 브라우저는 위치 확인을 지원하지 않습니다.");
      return;
    }
    setGeoLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeoLoading(false);
        buildAndSend({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      },
      () => {
        setGeoLoading(false);
        setGeoError(
          "위치 확인 권한이 필요합니다. 허용 후 다시 시도하세요(좌표 원문은 저장되지 않습니다).",
        );
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 },
    );
  }

  const busy = pending || geoPending || geoLoading;

  return (
    <section className="panel clock-panel" aria-labelledby="clock-title">
      <div className="clock-main">
        <div>
          <h2 id="clock-title">오늘 출퇴근</h2>
          <p className="clock-state">
            {canClockOut ? (
              <>
                <span className="badge success">근무 중</span> {openWorkDate} {openClockInLabel}{" "}
                출근
              </>
            ) : canClockIn ? (
              <>
                <span className="badge">출근 전</span> 아직 출근을 기록하지 않았습니다.
              </>
            ) : !clock.employedToday ? (
              <>
                <span className="badge">체크 대상 아님</span> 휴직 중이거나 재직 상태가 아니어서
                출퇴근을 기록하지 않습니다.
              </>
            ) : (
              <>
                <span className="badge info">기록 완료</span> 고칠 내용은{" "}
                <a href="/attendance/corrections">정정 요청</a>으로 보내 주세요.
              </>
            )}
          </p>
        </div>
        {(canClockIn || canClockOut) && (
          <div className="clock-actions">
            {canClockOut && (
              <label>
                추가 휴게(분)
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={480}
                  step={5}
                  value={breakMinutes}
                  onChange={(e) => setBreakMinutes(e.target.value)}
                />
              </label>
            )}
            <button
              type="button"
              className="btn clock-button"
              disabled={busy || (canClockOut && confirming !== null)}
              onClick={press}
            >
              {busy ? "기록 중…" : canClockOut ? "퇴근 체크" : "출근 체크"}
            </button>
          </div>
        )}
      </div>
      {confirming && canClockOut && (
        <div className="alert" role="alert">
          <p>
            {confirming}
            {overnight && (
              <>
                {" "}
                어제 퇴근 체크를 잊었다면 <a href="/attendance/corrections">정정 요청</a>으로 실제
                시각을 보내 주세요.
              </>
            )}
          </p>
          <div className="inline-row">
            <button type="button" disabled={busy} onClick={() => submitCheck("clock_out")}>
              퇴근 기록
            </button>
            <button type="button" className="secondary" onClick={() => setConfirming(null)}>
              취소
            </button>
          </div>
        </div>
      )}
      {clock.missedWorkDate && (
        <p className="alert">
          {clock.missedWorkDate} 퇴근 기록이 없습니다.{" "}
          <a href="/attendance/corrections">정정 요청 보내기</a>
        </p>
      )}
      {(canClockIn || canClockOut) && (ipRestrictionEnabled || locationRestrictionEnabled) && (
        <p className="field-help">
          {ipRestrictionEnabled && "사내 네트워크에서만 체크할 수 있습니다. "}
          {locationRestrictionEnabled &&
            "단추를 누르면 등록된 사업장 반경 안인지 확인하려고 현재 위치를 한 번 사용합니다. 좌표는 저장하지 않습니다."}
        </p>
      )}
      {state.ok && (
        <p className="alert success" role="status">
          {state.ok}
        </p>
      )}
      {(geoError || state.error) && (
        <p className="alert danger" role="alert">
          {geoError ?? state.error}
        </p>
      )}
      {children}
    </section>
  );
}
