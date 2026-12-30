"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ANCHOR_SCORES, INTERVIEW, SCORES, SUBMITTED } from "@/modules/ats/client";
import type { AtsState } from "../../ats/actions";
import { Result, useAtsForm } from "../../ats/forms";
import { openEvaluationAction, saveDraftAction, submitEvaluationAction } from "../actions";

type Opened = Awaited<ReturnType<typeof openEvaluationAction>>;
type Draft = Extract<Opened, { draft: unknown }>["draft"];
// unsent는 앞서 이 화면을 나갈 때 저장하지 못해 이어 쓸 글, lost는 양식에 되살리지 못한 글이다.
type Loaded =
  { draft: Draft; unsent: FormData | null; lost: string[]; error?: undefined } | { error: string };
const FAILED = { error: "쓰던 평가를 불러오지 못했습니다. 인터넷 연결을 확인해 주세요." };

export function EvaluationForm({ id }: { id: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt는 다시 불러오기 단추로만 바뀐다
  useEffect(() => {
    let stale = false;
    setLoaded(null);
    (async () => {
      // 앞 화면의 저장이 끝난 뒤에 읽어야 두 화면의 저장이 부딪히지 않는다.
      const before = savers.get(id);
      await before?.pause();
      const opened: Opened = await openEvaluationAction(id).catch(() => FAILED);
      if (stale || opened.error !== undefined) {
        before?.resume();
        if (!stale && opened.error !== undefined) setLoaded(opened);
        return;
      }
      const { draft } = opened;
      const left = before?.take() ?? null;
      const usable =
        left !== null &&
        left.saveable &&
        // 그사이 다른 기기에서 저장한 새 글을 덮지 않는다.
        left.version === draft.version &&
        !draft.changed &&
        left.data.get("itemsVersion") === String(draft.itemsVersion);
      setLoaded({
        draft: usable ? { ...draft, ...typed(left.data, draft.items.length) } : draft,
        unsent: usable ? left.data : null,
        lost: left && !usable ? texts(left.data) : [],
      });
    })();
    return () => {
      stale = true;
    };
  }, [id, attempt]);
  if (!loaded) {
    return (
      <p className="muted" role="status">
        평가표를 불러오는 중…
      </p>
    );
  }
  if (loaded.error !== undefined) {
    return (
      <>
        <p className="alert danger" role="alert">
          {loaded.error}
        </p>
        <button type="button" className="secondary" onClick={() => setAttempt((n) => n + 1)}>
          다시 불러오기
        </button>
      </>
    );
  }
  return <Fields id={id} {...loaded} />;
}

const typed = (data: FormData, count: number) => ({
  scores: Array.from({ length: count }, (_, i) => ({
    score: Number(data.get(`score${i}`)) || null,
    note: String(data.get(`note${i}`) ?? ""),
  })),
  comment: String(data.get("comment") ?? ""),
});

const texts = (data: FormData) => {
  const { scores, comment } = typed(data, INTERVIEW.items);
  return [...scores.map((x) => x.note), comment].filter((x) => x.trim());
};

// 고른 점수가 어떤 모습인지. 2점과 4점은 따로 적지 않는다.
function anchorText(anchors: string[] | undefined, score: number | null) {
  if (!anchors) return "1점 낮음 ~ 5점 높음";
  if (!score) return `1점 ${anchors[0] || "낮음"} ~ 5점 ${anchors[2] || "높음"}`;
  const at = ANCHOR_SCORES.findIndex((n) => n === score);
  return `${score}점 · ${at < 0 ? "앞뒤 기준의 사이" : anchors[at] || "기준을 적지 않음"}`;
}

function Fields({
  id,
  draft,
  unsent,
  lost,
}: {
  id: string;
  draft: Draft;
  unsent: FormData | null;
  lost: string[];
}) {
  const { items } = draft;
  const router = useRouter();
  const { status, saver } = useDraft(id, draft, unsent);
  // 연결이 끊겨 평가가 들어갔는지 모르는 상태
  const unsure = useRef(false);
  const finish = () => {
    saver.done();
    // 내는 사이 다른 화면으로 갔으면 다시 데려오지 않는다.
    if (saver.away()) return;
    router.replace(`/interviews/${encodeURIComponent(id)}?done=1`);
    // 제출 응답을 받지 못했으면 메뉴 건수가 옛 값이라 새로 받는다.
    if (unsure.current) router.refresh();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: 저장 결과가 바뀔 때만 본다
  useEffect(() => {
    if (unsure.current && status?.text === SUBMITTED) finish();
  }, [status]);
  const submit = async (prev: AtsState, data: FormData): Promise<AtsState> => {
    saver.hold();
    let next: AtsState;
    try {
      next = await submitEvaluationAction(prev, data);
    } catch {
      unsure.current = true;
      // 연결이 끊기면 오류 화면으로 넘어가지 않고 쓴 글을 남긴다.
      next = {
        error:
          "평가를 내지 못했습니다. 인터넷 연결을 확인한 뒤 다시 눌러 주세요. 쓴 내용은 이 화면에 남아 있습니다.",
      };
    }
    if (next.error !== undefined && !(unsure.current && next.error === SUBMITTED)) {
      void saver.send();
      return next;
    }
    finish();
    return { message: "평가를 냈습니다." };
  };
  const { state, pending, form } = useAtsForm(submit);
  const [values, setValues] = useState(draft.scores);
  const filled = values.filter((v) => v.score && v.note.trim()).length;
  return (
    <form
      {...form}
      className="form"
      onChange={(e) => {
        const data = new FormData(e.currentTarget);
        setValues(typed(data, items.length).scores);
        saver.changed(data);
      }}
    >
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="itemsVersion" value={draft.itemsVersion} />
      {draft.changed ? (
        <p className="alert warning" role="status">
          쓰는 사이 HR이 평가 항목을 바꿨습니다. 이름이 같은 항목의 근거는 옮겨 두었으니 점수를 다시
          골라 주세요.
        </p>
      ) : null}
      {lost.length > 0 ? (
        <div className="alert warning">
          <p>
            앞서 이 화면을 나갈 때 아래 글은 저장하지 못했습니다. 필요하면 지금 복사해 쓰세요.
            화면을 나가면 사라집니다.
          </p>
          <ul>
            {lost.map((x, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 바뀌지 않는 목록이고 글이 겹칠 수 있다
              <li key={i} className="helpdesk-text">
                {x}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {draft.left.length > 0 ? (
        <div className="notice">
          <p>아래 근거는 옮길 항목이 없습니다. 필요하면 복사해 쓰세요. 평가를 내면 지워집니다.</p>
          <ul>
            {draft.left.map((x, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 바뀌지 않는 목록이고 이름이 겹칠 수 있다
              <li key={i} className="helpdesk-text">
                <strong>{x.name}</strong> {x.note}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {items.map((item, i) => (
        <fieldset key={item.name} className="form">
          <legend>
            {i + 1}. {item.name}
          </legend>
          {item.guide ? (
            <p className="field-help" id={`guide${i}`}>
              {item.guide}
            </p>
          ) : null}
          {item.questions ? (
            <ul className="ask" aria-label="물을 질문">
              {item.questions.map((q) => (
                <li key={q}>{q}</li>
              ))}
            </ul>
          ) : null}
          <div
            className="score"
            role="radiogroup"
            aria-label={`${item.name} 점수`}
            aria-describedby={item.guide ? `guide${i} score-help${i}` : `score-help${i}`}
          >
            {SCORES.map((n) => (
              <label key={n}>
                <input
                  type="radio"
                  name={`score${i}`}
                  value={n}
                  required
                  defaultChecked={draft.scores[i]?.score === n}
                />
                {n}점
              </label>
            ))}
          </div>
          <p className="field-help" id={`score-help${i}`} aria-live="polite">
            {anchorText(item.anchors, values[i]?.score ?? null)}
          </p>
          <label>
            근거
            <textarea
              name={`note${i}`}
              rows={3}
              required
              maxLength={INTERVIEW.note}
              defaultValue={draft.scores[i]?.note}
              placeholder="지원자가 실제로 한 말이나 보여 준 내용을 적어 주세요"
            />
          </label>
        </fieldset>
      ))}
      <label>
        전체 의견(선택)
        <textarea
          name="comment"
          rows={3}
          maxLength={INTERVIEW.comment}
          defaultValue={draft.comment}
        />
        <span className="field-help">
          나이, 성별, 가족, 출신 지역처럼 직무와 관계없는 내용은 적지 마세요.
        </span>
      </label>
      <label className="consent">
        <input type="checkbox" name="confirmed" required /> 낸 뒤에는 고칠 수 없음을 확인했습니다.
      </label>
      <p className="muted">
        {items.length}개 항목 가운데 {filled}개 작성
      </p>
      {/* 제출 오류와 같은 안내를 두 번 보이지 않는다. */}
      {status && status.text !== state.error ? (
        <p className={status.error ? "alert warning" : "muted"} role="status">
          {status.text}
        </p>
      ) : null}
      <Result state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "내는 중…" : "평가 내기"}
      </button>
    </form>
  );
}

// 쓰기를 잠깐 멈추면 저장하고, 쉬지 않고 써도 LONGEST마다 저장한다.
const WAIT = 1500;
const LONGEST = 10_000;

type Status = { text: string; error?: boolean } | null;

type Saver = ReturnType<typeof createSaver>;
// 평가마다 하나. 화면을 나가도 못 보낸 글을 들고 있다가, 다시 열면 이어 준다.
const savers = new Map<string, Saver>();
const warnUnsaved = (event: BeforeUnloadEvent) => {
  if ([...savers.values()].some((saver) => saver.unsaved())) event.preventDefault();
};

// 임시 저장을 차례로 보낸다.
function createSaver(first: number, report: (status: Status) => void) {
  const writer = crypto.randomUUID();
  let version = first;
  let waiting: FormData | null = null;
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending: Promise<void> | null = null;
  // 다른 창에서 저장했거나 이미 냈으면 더 보내지 않는다.
  let closed = false;
  let finished = false;
  let paused = false;
  let gone = false;
  const later = (wait: number) => {
    clearTimeout(timer);
    if (paused || closed || finished) return;
    timer = setTimeout(() => {
      // 로그인이 끝나 로그인 화면에 있으면 보내지 않는다. 평가를 다시 열 때 잇는다.
      if (gone && window.location.pathname === "/login") return;
      void send();
    }, wait);
  };
  async function run() {
    while (waiting && !finished) {
      const data: FormData = waiting;
      waiting = null;
      data.set("version", String(version));
      data.set("writer", writer);
      let failed: string | undefined;
      try {
        const result = await saveDraftAction(data);
        if (result.error === undefined) version = result.version;
        else {
          failed = result.error;
          closed = result.stop;
        }
      } catch {
        failed =
          "임시 저장하지 못했습니다. 인터넷 연결과 로그인을 확인해 주세요. 잠시 뒤 다시 저장합니다.";
      }
      if (finished) return;
      if (failed !== undefined) {
        waiting ??= data;
        since = Date.now();
        report({ text: failed, error: true });
        later(LONGEST);
        return;
      }
      const at = new Date().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
      report({ text: `${at}에 임시 저장했습니다.` });
    }
  }
  async function send() {
    clearTimeout(timer);
    if (!sending && waiting && !closed && !finished) {
      sending = run().finally(() => {
        sending = null;
      });
    }
    await sending;
  }
  return {
    send,
    changed: (data: FormData) => {
      if (!waiting) since = Date.now();
      waiting = data;
      later(Math.max(0, Math.min(WAIT, since + LONGEST - Date.now())));
    },
    // 평가를 내는 동안 미룬다. 내지 못하면 send로 바로 저장한다.
    hold: () => clearTimeout(timer),
    done: () => {
      finished = true;
      clearTimeout(timer);
    },
    enter: () => {
      gone = false;
    },
    leave: () => {
      gone = true;
      void send();
    },
    away: () => gone,
    // 새 화면이 최신 내용을 읽는 동안 보내지 않는다.
    pause: async () => {
      paused = true;
      await send();
      clearTimeout(timer);
    },
    resume: () => {
      paused = false;
      if (waiting) later(LONGEST);
    },
    // 새 화면에 넘기고 끝낸다.
    take: () => {
      const left = waiting && !finished ? { data: waiting, version, saveable: !closed } : null;
      finished = true;
      clearTimeout(timer);
      return left;
    },
    // 저장할 수 없게 된 글은 이 화면에 있는 동안만 묻는다.
    unsaved: () => !finished && !(gone && closed) && (waiting !== null || sending !== null),
  };
}

function useDraft(id: string, { version, savedAt }: Draft, unsent: FormData | null) {
  const [status, setStatus] = useState<Status>(
    savedAt ? { text: `${savedAt}에 임시 저장한 내용입니다.` } : null,
  );
  const [saver] = useState(() => createSaver(version, setStatus));
  useEffect(() => {
    savers.set(id, saver);
    saver.enter();
    if (unsent) saver.changed(unsent);
    const hide = () => {
      if (document.visibilityState === "hidden") void saver.send();
    };
    document.addEventListener("visibilitychange", hide);
    // 같은 함수라 여러 번 불러도 한 번만 등록된다. 화면을 나간 뒤에도 못 보낸 글이 있으면 묻는다.
    window.addEventListener("beforeunload", warnUnsaved);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      saver.leave();
    };
  }, [id, saver, unsent]);
  return { status, saver };
}
