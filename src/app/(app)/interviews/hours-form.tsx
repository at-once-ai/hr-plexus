"use client";

import { Fragment, useState } from "react";
import { addMinutes, dayLabel, SCHEDULE } from "@/modules/ats/client";
import { Result, useAtsForm } from "../ats/forms";
import { saveHoursAction } from "./actions";

const TIMES = Array.from({ length: (SCHEDULE.to - SCHEDULE.from) * 2 }, (_, i) =>
  addMinutes(`2000-01-01T${String(SCHEDULE.from).padStart(2, "0")}:00`, i * 30).slice(11),
);

// 요일 이름을 누르면 그날을 한꺼번에 켜고 끈다. 칸은 체크 상자라 키보드로도 고른다.
export function HoursForm({
  week,
  now,
  saved,
  locked,
}: {
  week: string;
  now: string;
  saved: string[];
  locked: { at: string; kind: "booked" | "proposed" }[];
}) {
  const { state, pending, form } = useAtsForm(saveHoursAction);
  const [on, setOn] = useState(() => new Set(saved));
  const held = new Map(locked.map((x) => [x.at, x.kind]));
  const days = Array.from({ length: 7 }, (_, i) =>
    addMinutes(`${week}T00:00`, i * 1440).slice(0, 10),
  );
  const fixed = (at: string) => at <= now || held.has(at);
  const set = (list: string[], value: boolean) => {
    const next = new Set(on);
    for (const at of list) {
      if (fixed(at)) continue;
      if (value) next.add(at);
      else next.delete(at);
    }
    setOn(next);
  };
  return (
    <form {...form} className="hours-form">
      <input type="hidden" name="week" value={week} />
      {[...on].map((at) => (
        <input key={at} type="hidden" name="hour" value={at} />
      ))}
      <div className="table-wrap">
        <table className="hours">
          <thead>
            <tr>
              <th scope="col">시간</th>
              {days.map((day) => {
                const cells = TIMES.map((t) => `${day}T${t}`).filter((at) => !fixed(at));
                const work = cells.filter(
                  (at) => at.slice(11) >= "09:00" && at.slice(11) < "18:00",
                );
                const all = work.length > 0 && work.every((at) => on.has(at));
                return (
                  <th key={day} scope="col">
                    <button
                      type="button"
                      className="secondary small"
                      disabled={work.length === 0}
                      aria-label={`${dayLabel(day)} 9시부터 18시까지 ${all ? "모두 빼기" : "모두 고르기"}`}
                      onClick={() => set(all ? cells : work, !all)}
                    >
                      {dayLabel(day)}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {TIMES.map((t) => (
              <tr key={t}>
                <th scope="row">{t}</th>
                {days.map((day) => {
                  const at = `${day}T${t}`;
                  const kind = held.get(at);
                  return (
                    <td key={day} className={kind ? `held ${kind}` : undefined}>
                      <label>
                        <input
                          type="checkbox"
                          checked={on.has(at)}
                          disabled={fixed(at)}
                          onChange={(e) => set([at], e.target.checked)}
                        />
                        <span className="visually-hidden">
                          {dayLabel(day)} {t}
                        </span>
                        {kind ? (
                          <Fragment>
                            <span className="held-label">
                              {kind === "booked" ? "면접" : "제안"}
                            </span>
                          </Fragment>
                        ) : null}
                      </label>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="field-help">
        한 칸은 30분입니다. 요일을 누르면 9시부터 18시까지 한꺼번에 고릅니다. &quot;면접&quot;은
        정해진 시간, &quot;제안&quot;은 지원자가 고르는 중인 시간이라 뺄 수 없습니다.
      </p>
      <div className="button-row">
        <button type="submit" disabled={pending}>
          {pending ? "저장하는 중…" : "이 주 시간 저장"}
        </button>
      </div>
      <Result state={state} />
    </form>
  );
}
