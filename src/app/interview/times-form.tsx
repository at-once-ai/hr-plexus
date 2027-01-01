"use client";

import { useCallback, useEffect, useState } from "react";
import { addMinutes, dayLabel, SCHEDULE, timeLabel } from "@/modules/ats/client";
import { postJson, useTask } from "../(app)/client-task";

type View = {
  company: string;
  title: string;
  round: string;
  minutes: number;
  timezone: string;
  status: "proposed" | "booked" | "asked" | "late";
  replyBy: string;
  at: string | null;
  past: boolean;
  slots: string[];
  place: string;
  message: string;
  delivered?: boolean;
};
const LOST = "결과를 확인하지 못했습니다. 메일의 링크를 다시 열어 확인해 주세요.";

export function TimesForm() {
  const { busy, run, notice } = useTask();
  const [token, setToken] = useState<string | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [start, setStart] = useState("");
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState("");
  const load = useCallback(
    (value: string) =>
      run(async () => setView(await postJson<View>("/api/careers/times", { token: value }, LOST))),
    [run],
  );
  useEffect(() => {
    const read = () => {
      const found = new URLSearchParams(window.location.hash.slice(1)).get("token");
      // 개발 모드에서 두 번 실행돼도 이미 읽은 값을 빈 값으로 덮지 않는다.
      if (!found) return setToken((now) => now ?? "");
      setToken(found);
      setView(null);
      // 주소창과 방문 기록에 링크 값이 남지 않게 한다.
      window.history.replaceState(null, "", window.location.pathname);
      void load(found);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [load]);
  if (token === null) return null;
  if (!token) return <p role="status">메일로 받은 링크를 다시 열어 주세요.</p>;
  if (!view) return notice || <p role="status">불러오는 중입니다.</p>;

  const days = [...new Set(view.slots.map((s) => s.slice(0, 10)))];
  const canAsk = view.status !== "asked" && !view.past;
  const book = () =>
    void run(async () => {
      try {
        setView(await postJson<View>("/api/careers/book", { token, start }, LOST));
        setAsking(false);
      } catch (error) {
        // 그사이 다른 사람이 고른 시간을 목록에서 뺀다.
        setStart("");
        setView(await postJson<View>("/api/careers/times", { token }, LOST));
        throw error;
      }
    });
  return (
    <>
      <p>
        <strong>{view.company}</strong>
        <br />
        {view.title} · {view.round}
      </p>
      {view.at ? (
        <div className="alert success" role="status">
          <strong>{timeLabel(view.at, view.minutes)}</strong>
          <br />
          {view.past ? "지난 면접입니다." : "이 시간으로 정해졌습니다."}
          {view.delivered === false
            ? " 확인 메일은 보내지 못했습니다. 시간과 장소를 적어 두세요."
            : ""}
        </div>
      ) : null}
      {view.status === "asked" ? (
        <p className="alert info" role="status">
          다른 시간을 부탁했습니다. 담당자가 확인하고 새 메일을 보내 드립니다.
          {view.at ? " 그 전까지는 위 시간이 그대로입니다." : ""}
        </p>
      ) : null}
      {view.status === "late" ? (
        <p className="alert warning">
          답할 기한({timeLabel(view.replyBy)})이 지났습니다. 아래에서 다른 시간을 부탁해 주세요.
        </p>
      ) : null}
      <dl className="facts">
        <dt>장소</dt>
        <dd>{view.place}</dd>
        <dt>걸리는 시간</dt>
        <dd>{view.minutes}분</dd>
      </dl>
      {view.message ? <p className="helpdesk-text">{view.message}</p> : null}
      {view.status === "proposed" ? (
        view.slots.length === 0 ? (
          <p className="alert warning">
            고를 수 있는 시간이 남아 있지 않습니다. 아래에서 다른 시간을 부탁해 주세요.
          </p>
        ) : (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              book();
            }}
          >
            <p className="muted">
              {timeLabel(view.replyBy)}까지 골라 주세요. 시간은 {view.timezone} 기준입니다.
            </p>
            {days.map((day) => (
              <fieldset key={day} className="slot-day">
                <legend>{dayLabel(day)}</legend>
                <div className="slot-list">
                  {view.slots
                    .filter((s) => s.startsWith(day))
                    .map((s) => (
                      <label key={s} className="slot">
                        <input
                          type="radio"
                          name="start"
                          value={s}
                          required
                          checked={start === s}
                          onChange={() => setStart(s)}
                        />
                        <span>
                          {s.slice(11)}~{addMinutes(s, view.minutes).slice(11)}
                        </span>
                      </label>
                    ))}
                </div>
              </fieldset>
            ))}
            <div className="button-row">
              <button type="submit" disabled={busy || !start}>
                {start ? `${timeLabel(start)}로 정하기` : "시간을 골라 주세요"}
              </button>
            </div>
          </form>
        )
      ) : null}
      {notice}
      {canAsk && !asking ? (
        <p>
          <button type="button" className="secondary" onClick={() => setAsking(true)}>
            {view.at ? "시간을 바꿔야 해요" : "맞는 시간이 없어요"}
          </button>
        </p>
      ) : null}
      {canAsk && asking ? (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              setView(await postJson<View>("/api/careers/ask", { token, text }, LOST));
              setAsking(false);
              setText("");
            });
          }}
        >
          <label>
            가능한 날짜와 시간
            <textarea
              rows={3}
              required
              maxLength={SCHEDULE.ask}
              placeholder="예: 1월 12일 오후나 13일 오전이면 좋겠습니다"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <p className="field-help">
            {view.at
              ? "담당자가 새 시간을 보낼 때까지 지금 시간은 그대로입니다."
              : "보내면 위의 시간은 더 고를 수 없고, 담당자가 새 시간을 보내 드립니다."}
          </p>
          <div className="button-row">
            <button type="submit" disabled={busy}>
              담당자에게 부탁하기
            </button>{" "}
            <button type="button" className="secondary" onClick={() => setAsking(false)}>
              취소
            </button>
          </div>
        </form>
      ) : null}
    </>
  );
}
