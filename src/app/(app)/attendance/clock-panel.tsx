"use client";

import { unstable_rethrow } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import {
  CHECK_PLACE_LABELS,
  type CheckPlace,
  LOCATION_NOTICE,
  type PlaceRule,
} from "@/modules/attendance/labels";
import { type ClockActionState, clockAction } from "./actions";

type ClockState = {
  employedToday: boolean;
  canClockIn: boolean;
  canClockOut: boolean;
  today: string;
  openWorkDate: string | null;
  openClockInAt: Date | null;
  openPlace: CheckPlace | null;
  missedWorkDate: string | null;
  place: { rule: PlaceRule; network: boolean; location: boolean } | null;
};

type Kind = "clock_in" | "clock_out";
type Extra = { coords?: { lat: number; lng: number }; consent?: string; reason?: string };

const PLACES = Object.keys(CHECK_PLACE_LABELS) as CheckPlace[];

function currentPosition() {
  return new Promise<{ lat: number; lng: number } | null>((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    // 권한 창에 답하지 않으면 브라우저가 끝내 주지 않으므로 직접 15초에 끊는다.
    const limit = setTimeout(() => resolve(null), 15_000);
    const done = (value: { lat: number; lng: number } | null) => {
      clearTimeout(limit);
      resolve(value);
    };
    navigator.geolocation.getCurrentPosition(
      (pos) => done({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => done(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 },
    );
  });
}

export function ClockPanel({
  state: clock,
  openClockInLabel,
  children,
}: {
  state: ClockState;
  openClockInLabel: string | null;
  children?: ReactNode;
}) {
  const { canClockIn, canClockOut, openWorkDate } = clock;
  const kind: Kind = canClockOut ? "clock_out" : "clock_in";
  const word = canClockOut ? "퇴근" : "출근";
  const rule = clock.place?.rule ?? "remote";
  const overnight = canClockOut && openWorkDate !== clock.today;
  const [busy, start] = useTransition();
  const [result, setResult] = useState<ClockActionState>({});
  const [breakMinutes, setBreakMinutes] = useState("0");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [picked, setPlace] = useState<CheckPlace | null>(null);
  // 퇴근 때는 출근한 곳을 먼저 골라 둔다.
  const place = picked ?? clock.openPlace;
  const [reason, setReason] = useState("");
  // 휴대폰에서 동의·사유 단추가 화면 밖에 있지 않게 새 질문으로 옮겨 준다.
  const ask = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!result.step) return;
    ask.current?.scrollIntoView({ block: "center" });
    ask.current?.focus({ preventScroll: true });
  }, [result]);

  function press() {
    if (rule === "hybrid" && !place) {
      setResult({ error: "일하는 곳을 먼저 골라 주세요." });
      return;
    }
    setResult({});
    // 출근 직후 같은 자리를 또 누르거나, 어제 퇴근을 잊은 채 습관대로 누르는 실수를 한 번 막는다.
    if (!canClockOut) return submit();
    const minutes = clock.openClockInAt
      ? (Date.now() - new Date(clock.openClockInAt).getTime()) / 60_000
      : 0;
    if (overnight) {
      setConfirming(`${openWorkDate} 근무의 퇴근을 지금 시각으로 기록합니다.`);
    } else if (minutes < 10) {
      setConfirming("출근한 지 10분이 지나지 않았습니다. 퇴근을 기록할까요?");
    } else submit();
  }

  // 위치 없이 먼저 보내고, 서버가 필요하다고 답할 때만 현재 위치를 한 번 확인한다.
  function submit(extra: Extra = {}) {
    setConfirming(null);
    const send = (more: Extra) => {
      const fd = new FormData();
      fd.set("kind", kind);
      fd.set("source", window.innerWidth <= 768 ? "mobile" : "web");
      if (kind === "clock_out") fd.set("manualBreakMinutes", breakMinutes || "0");
      if (rule === "hybrid" && place) fd.set("place", place);
      if (more.reason) fd.set("reason", more.reason);
      if (more.consent) fd.set("consent", more.consent);
      if (more.coords) {
        fd.set("lat", String(more.coords.lat));
        fd.set("lng", String(more.coords.lng));
      }
      return clockAction(fd);
    };
    start(async () => {
      try {
        let next = await send(extra);
        if (next.step === "location") {
          const coords = await currentPosition();
          next = coords
            ? await send({ coords })
            : {
                step: "reason",
                message:
                  "현재 위치를 확인하지 못했습니다. 브라우저의 위치 권한을 허용하고 다시 누르거나, 사유를 적어 기록해 주세요.",
              };
        }
        setResult(next);
        if (next.ok) {
          setReason("");
          setPlace(null);
        }
      } catch (error) {
        unstable_rethrow(error);
        setResult({
          error:
            "연결이 끊겨 결과를 받지 못했습니다. 새로 고쳐 기록됐는지 확인한 뒤 다시 눌러 주세요.",
        });
      }
    });
  }

  const waiting = confirming !== null || result.step !== undefined;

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
            ) : openWorkDate ? (
              <>
                <span className="badge warning">퇴근 없음</span> {openWorkDate} 기록은 HR 수정이나
                정정으로 바뀌었습니다. 퇴근 시각은 <a href="/attendance/corrections">정정 요청</a>
                으로 보내 주세요.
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
            {rule === "hybrid" && (
              <fieldset className="clock-place" disabled={busy || waiting}>
                <legend>일하는 곳</legend>
                <div className="options">
                  {PLACES.map((value) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name="clock-place"
                        value={value}
                        checked={place === value}
                        onChange={() => setPlace(value)}
                      />
                      {CHECK_PLACE_LABELS[value]}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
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
              disabled={busy || waiting}
              onClick={press}
            >
              {busy ? "기록 중…" : `${word} 체크`}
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
            <button type="button" disabled={busy} onClick={() => submit()}>
              퇴근 기록
            </button>
            <button type="button" className="secondary" onClick={() => setConfirming(null)}>
              취소
            </button>
          </div>
        </div>
      )}
      {result.step === "consent" && (
        <div className="alert" role="alert" ref={ask} tabIndex={-1}>
          <p>
            <strong>{result.message}</strong>
          </p>
          <ul>
            {LOCATION_NOTICE.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <div className="inline-row">
            <button type="button" disabled={busy} onClick={() => submit({ consent: "agreed" })}>
              동의하고 위치 확인
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => submit({ consent: "declined" })}
            >
              동의하지 않고 사유 적기
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setResult({})}
            >
              취소
            </button>
          </div>
        </div>
      )}
      {result.step === "reason" && (
        <form
          className="form alert"
          onSubmit={(event) => {
            event.preventDefault();
            if (reason.trim().length < 2) {
              setResult({ step: "reason", message: "사유를 두 글자 이상 적어 주세요." });
              return;
            }
            submit({ reason });
          }}
        >
          <div role="alert" ref={ask} tabIndex={-1}>
            {result.message}
          </div>
          <label>
            사유
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              minLength={2}
              maxLength={300}
              placeholder="예: 거래처로 바로 출근"
              required
            />
          </label>
          <div className="inline-row">
            <button type="submit" disabled={busy}>
              사유와 함께 {word} 기록
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setResult({})}
            >
              취소
            </button>
          </div>
        </form>
      )}
      {clock.missedWorkDate && (
        <p className="alert">
          {clock.missedWorkDate} 퇴근 기록이 없습니다.{" "}
          <a href="/attendance/corrections">정정 요청 보내기</a>
        </p>
      )}
      {(canClockIn || canClockOut) && rule !== "remote" && (
        <p className="field-help">
          {rule === "office"
            ? "사업장에서 체크하는 근무입니다. "
            : "사무실을 고르면 사업장인지 확인합니다. "}
          확인되지 않으면 사유를 적어 기록하고 승인받습니다.
        </p>
      )}
      {result.ok && (
        <p className="alert success" role="status">
          {result.ok}
        </p>
      )}
      {result.error && (
        <p className="alert danger" role="alert">
          {result.error}
        </p>
      )}
      {children}
    </section>
  );
}
