"use client";

import { useActionState, useState, useTransition } from "react";
import { type AttendanceActionState, clockAction } from "./actions";

export function ClockPanel({
  canClockIn,
  canClockOut,
  openWorkDate,
  openClockInLabel,
  ipRestrictionEnabled,
  locationRestrictionEnabled,
}: {
  canClockIn: boolean;
  canClockOut: boolean;
  openWorkDate: string | null;
  openClockInLabel: string | null;
  ipRestrictionEnabled: boolean;
  locationRestrictionEnabled: boolean;
}) {
  const [state, dispatch, pending] = useActionState<AttendanceActionState, FormData>(
    clockAction,
    {},
  );
  const [geoPending, startGeo] = useTransition();
  const [geoLoading, setGeoLoading] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [breakMinutes, setBreakMinutes] = useState("0");

  function submitCheck(kind: "clock_in" | "clock_out") {
    setGeoError(null);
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
    <section className="panel">
      <h2>오늘 출퇴근 체크</h2>
      {openWorkDate && (
        <p className="muted">
          진행 중인 근무: <strong>{openWorkDate}</strong> ({openClockInLabel} 출근)
        </p>
      )}
      {(ipRestrictionEnabled || locationRestrictionEnabled) && (
        <p className="muted">
          체크 제한 적용 중:
          {ipRestrictionEnabled ? " 사내 IP 확인" : ""}
          {ipRestrictionEnabled && locationRestrictionEnabled ? " · " : ""}
          {locationRestrictionEnabled
            ? " 사업장 위치 반경 확인(사원 GPS 좌표 원문은 DB에 저장되지 않음)"
            : ""}
        </p>
      )}
      {state.ok && <p className="alert ok">{state.ok}</p>}
      {(geoError || state.error) && <p className="alert danger">{geoError ?? state.error}</p>}

      <div className="filters">
        {canClockOut && (
          <label>
            추가 휴게(분, 선택)
            <input
              type="number"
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
          className="btn"
          disabled={busy || !canClockIn}
          onClick={() => submitCheck("clock_in")}
        >
          {busy && canClockIn ? "기록 중..." : "출근 체크"}
        </button>
        <button
          type="button"
          className={canClockOut ? "btn" : "secondary"}
          disabled={busy || !canClockOut}
          onClick={() => submitCheck("clock_out")}
        >
          {busy && canClockOut ? "기록 중..." : "퇴근 체크"}
        </button>
      </div>
    </section>
  );
}
