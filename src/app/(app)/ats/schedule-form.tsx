"use client";

import { useEffect, useState } from "react";
import type { scheduleDesk } from "@/modules/ats";
import {
  addMinutes,
  clashing,
  dayLabel,
  freeStarts,
  SCHEDULE,
  timeLabel,
} from "@/modules/ats/client";
import { proposeTimesAction } from "./actions";
import { Result, useAtsForm } from "./forms";

type Desk = NonNullable<Awaited<ReturnType<typeof scheduleDesk>>>;

export function ScheduleForm({ postingId, desk }: { postingId: string; desk: Desk }) {
  const { state, pending, form } = useAtsForm(proposeTimesAction);
  const [picked, setPicked] = useState(() => new Set<string>());
  const [minutes, setMinutes] = useState(60);
  const [starts, setStarts] = useState<string[]>([]);
  const [from, setFrom] = useState(desk.now.slice(0, 10));
  const [to, setTo] = useState(addMinutes(desk.now, 14 * 1440).slice(0, 10));
  const [manual, setManual] = useState("");
  const [place, setPlace] = useState("");
  const [message, setMessage] = useState("");
  const [days, setDays] = useState(3);
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    if (!state.sent) return;
    setPicked(new Set());
    setStarts([]);
    setChecked(false);
  }, [state]);

  const chosen = desk.people.filter((p) => picked.has(p.id));
  // 고른 지원자의 면접관 모두가 비어야 한다.
  const staff = [...new Set(chosen.flatMap((p) => p.staff))];
  const nobody = chosen.filter((p) => p.staff.length === 0);
  const names = new Map(desk.staff.map((s) => [s.id, s.name]));
  const except = chosen.map((p) => p.id);
  const free = freeStarts(staff, desk.hours, desk.busy, minutes, except).filter(
    (s) => s > desk.now,
  );
  const away = staff.filter((id) => !desk.staff.find((s) => s.id === id)?.available);
  const silent = staff.filter((id) => !away.includes(id) && !desk.hours.some((h) => h.user === id));
  const shown = free.filter((s) => s.slice(0, 10) >= from && s.slice(0, 10) <= to);
  const freeDays = [...new Set(shown.map((s) => s.slice(0, 10)))];
  const clashes = starts.filter((s) => clashing(s, minutes, staff, desk.busy, except).length > 0);
  const warnings = starts.flatMap((s) => {
    if (clashes.includes(s)) {
      const who = clashing(s, minutes, staff, desk.busy, except)
        .filter(Boolean)
        .map((id) => names.get(id));
      return [
        `${timeLabel(s)}: ${who.length > 0 ? `${who.join(", ")} 면접관의 다른 면접과` : "이 면접의 다른 지원자가 정한 시간과"} 겹칩니다. 빼야 보낼 수 있습니다.`,
      ];
    }
    return free.includes(s)
      ? []
      : [`${timeLabel(s)}: 모든 면접관이 가능하다고 표시한 시간이 아닙니다.`];
  });
  const booked = chosen.filter((p) => p.schedule?.at);
  const waiting = chosen.filter((p) => p.schedule?.status === "proposed");
  const unconfirmed = chosen.filter((p) => !p.confirmed).length;
  const full = starts.length >= SCHEDULE.slots;
  // 무엇을 바꾸든 다시 확인하게 한다.
  const change = (fn: () => void) => {
    fn();
    setChecked(false);
  };
  const toggle = (s: string) =>
    change(() =>
      setStarts((now) => (now.includes(s) ? now.filter((x) => x !== s) : [...now, s].sort())),
    );
  return (
    <form {...form} className="form">
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="round" value={desk.round} />
      {starts.map((s) => (
        <input key={s} type="hidden" name="start" value={s} />
      ))}
      {starts
        .filter((s) => !free.includes(s))
        .map((s) => (
          <input key={s} type="hidden" name="outside" value={s} />
        ))}
      <fieldset className="form">
        <legend>
          1. 지원자 {chosen.length}명 (한 번에 {SCHEDULE.people}명까지)
        </legend>
        {desk.people.map((p) => (
          <label key={p.id} className="consent">
            <input
              type="checkbox"
              name="target"
              value={`${p.id}:${p.version}:${p.seen}:${p.schedule ? (p.schedule.status === "late" ? "proposed" : p.schedule.status) : ""}`}
              checked={picked.has(p.id)}
              onChange={(e) =>
                change(() => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(p.id);
                  else next.delete(p.id);
                  setPicked(next);
                })
              }
            />{" "}
            <span>
              {p.name}{" "}
              <span className="muted">
                {p.staff.length > 0
                  ? `면접관 ${p.staff.map((id) => names.get(id)).join(", ")}`
                  : "면접관 없음"}
              </span>{" "}
              {p.confirmed ? null : <span className="badge warning">이메일 미확인</span>}
            </span>
          </label>
        ))}
      </fieldset>
      <label>
        2. 걸리는 시간
        <select
          name="minutes"
          value={minutes}
          onChange={(e) => change(() => setMinutes(Number(e.target.value)))}
        >
          {SCHEDULE.minutes.map((m) => (
            <option key={m} value={m}>
              {m}분
            </option>
          ))}
        </select>
      </label>
      <fieldset className="form">
        <legend>
          3. 제안할 시간 {starts.length}개 ({SCHEDULE.slots}개까지)
        </legend>
        {chosen.length === 0 ? (
          <p className="field-help">지원자를 고르면 면접관이 모두 비는 시간이 보입니다.</p>
        ) : (
          <>
            {nobody.length > 0 ? (
              <p className="alert warning">
                {nobody.map((p) => p.name).join(", ")} 지원자에게 면접관이 없습니다. 면접 준비에서
                먼저 배정해 주세요.
              </p>
            ) : null}
            {away.length > 0 ? (
              <p className="alert warning">
                {away.map((id) => names.get(id)).join(", ")} 면접관은 지금 면접을 볼 수
                없습니다(휴직 등). 면접 준비에서 다른 사람으로 바꿔 주세요.
              </p>
            ) : null}
            <div className="inline-row">
              <label>
                찾을 기간
                <input
                  type="date"
                  required
                  min={desk.now.slice(0, 10)}
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </label>
              <label>
                마지막 날
                <input
                  type="date"
                  required
                  min={from}
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </label>
            </div>
            {silent.length > 0 ? (
              <p className="alert warning">
                {silent.map((id) => names.get(id)).join(", ")} 면접관이 가능한 시간을 표시하지
                않았습니다. 면접관에게 물어보고 아래에서 시간을 직접 넣어 주세요.
              </p>
            ) : shown.length === 0 && staff.length > 0 && away.length === 0 ? (
              <p className="alert warning">
                이 기간에 면접관이 모두 비는 {minutes}분이 없습니다. 기간을 늘려 보세요. 아래에서
                시간을 직접 넣을 수 있습니다.
              </p>
            ) : null}
            {freeDays.map((day) => (
              <div key={day} className="slot-day">
                <strong>{dayLabel(day)}</strong>
                <div className="slot-list">
                  {shown
                    .filter((s) => s.startsWith(day))
                    .map((s) => (
                      <label key={s} className="slot">
                        <input
                          type="checkbox"
                          checked={starts.includes(s)}
                          disabled={full && !starts.includes(s)}
                          onChange={() => toggle(s)}
                        />
                        <span>
                          {s.slice(11)}~{addMinutes(s, minutes).slice(11)}
                        </span>
                      </label>
                    ))}
                </div>
              </div>
            ))}
            <div className="inline-row">
              <label>
                시간 직접 넣기
                <input
                  type="datetime-local"
                  step={300}
                  min={desk.now}
                  value={manual}
                  onChange={(e) => setManual(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="secondary"
                disabled={!manual || full || starts.includes(manual) || manual <= desk.now}
                onClick={() => {
                  toggle(manual);
                  setManual("");
                }}
              >
                더하기
              </button>
            </div>
            {starts.length > 0 ? (
              <ul className="picked-times" aria-label="제안할 시간">
                {starts.map((s) => (
                  <li key={s}>
                    {timeLabel(s, minutes)}{" "}
                    <button
                      type="button"
                      className="secondary small"
                      aria-label={`${timeLabel(s)} 빼기`}
                      onClick={() => toggle(s)}
                    >
                      빼기
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {warnings.length > 0 ? (
              <ul className="alert warning" role="status">
                {warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            ) : null}
            {chosen.length > starts.length && starts.length > 0 ? (
              <p className="alert warning" role="status">
                지원자는 {chosen.length}명인데 시간은 {starts.length}개입니다. 먼저 고른 사람이
                차지하므로 시간이 모자랄 수 있습니다.
              </p>
            ) : null}
          </>
        )}
      </fieldset>
      <label>
        4. 장소나 화상 주소
        <input
          type="text"
          name="place"
          required
          maxLength={SCHEDULE.place}
          placeholder="예: 본사 3층 회의실 A"
          value={place}
          onChange={(e) => setPlace(e.target.value)}
        />
      </label>
      <label>
        안내 글(선택)
        <textarea
          name="message"
          rows={3}
          maxLength={SCHEDULE.message}
          placeholder="예: 신분증을 가져와 주세요. 주차는 지하 1층에 할 수 있습니다."
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>
      <label>
        답할 기한
        <select name="replyDays" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {SCHEDULE.replyDays.map((d) => (
            <option key={d} value={d}>
              {d}일
            </option>
          ))}
        </select>
      </label>
      {booked.length > 0 ? (
        <p className="alert danger" role="status">
          {booked.map((p) => `${p.name}(${p.schedule?.at})`).join(", ")}의 정해진 시간이 바로
          취소됩니다. 지원자는 새로 골라야 합니다.
        </p>
      ) : null}
      {waiting.length > 0 ? (
        <p className="alert warning" role="status">
          {waiting.map((p) => p.name).join(", ")}에게 앞서 보낸 링크는 더 쓸 수 없게 됩니다.
        </p>
      ) : null}
      {unconfirmed > 0 ? (
        <label className="consent">
          <input type="checkbox" name="unconfirmed" required /> 이메일을 확인하지 않은 지원자{" "}
          {unconfirmed}명에게 그래도 보내기. 주소가 틀리면 다른 사람이 받을 수 있습니다.
        </label>
      ) : null}
      <label className="consent">
        <input
          type="checkbox"
          required
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
        />{" "}
        지원자와 시간, 장소를 확인했습니다.
      </label>
      <div className="button-row">
        <button
          type="submit"
          disabled={
            pending ||
            chosen.length === 0 ||
            clashes.length > 0 ||
            chosen.length > SCHEDULE.people ||
            starts.length === 0
          }
        >
          {pending ? "보내는 중…" : `${chosen.length}명에게 시간 ${starts.length}개 보내기`}
        </button>
      </div>
      <Result state={state} />
      {state.links && state.links.length > 0 ? (
        <div className="panel">
          <h3>시험용 지원자 링크</h3>
          <p className="field-help">실제 메일을 켜면 이 링크는 지원자의 메일에만 들어갑니다.</p>
          <ul className="summary">
            {state.links.map((x) => (
              <li key={x.path}>
                <a href={x.path} target="_blank" rel="noreferrer">
                  {x.name} 님이 받을 화면(새 창)
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </form>
  );
}
