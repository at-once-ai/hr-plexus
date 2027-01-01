"use client";

import Link from "next/link";
import {
  type DragEvent,
  startTransition,
  useCallback,
  useEffect,
  useOptimistic,
  useRef,
  useState,
} from "react";
import { type FlowStage, isDecided, needsReason, type Stage } from "@/modules/ats/client";
import { WorkspaceDialog } from "../../../../workspace-ui";
import { moveApplicantsAction } from "../../actions";
import { NotifiedQuestion, UndoDialog, type UndoTarget } from "./move-parts";

type Card = {
  id: string;
  version: number;
  name: string;
  stage: Stage;
  received: string;
  unread: boolean;
  duplicated: boolean;
  emailConfirmed: boolean;
  waiting: number;
  submitted: number;
};
type Toast = { text: string; failed?: boolean; undo?: UndoTarget };
const REJECTED: FlowStage = { id: "rejected", name: "불합격" };

// 이 단계에서 지금 할 일
function cardState(a: Card, stage: FlowStage, last: Stage) {
  if (stage.round === undefined) {
    return a.stage === last ? { text: "결과 정할 차례", count: "", tone: "warning" } : null;
  }
  const all = a.waiting + a.submitted;
  if (all === 0) return { text: "면접관 없음", count: "", tone: "danger" };
  if (a.waiting > 0) {
    return { text: "평가 기다림", count: `${a.submitted}/${all}`, tone: "violet" };
  }
  return { text: "평가 모두 냄", count: `${all}/${all}`, tone: "success" };
}

// 지원자 보드(N5~N7). 마우스로 끌거나 카드의 ⋯로 옮긴다.
export function ApplicantBoard({
  postingId,
  flow,
  counts,
  cards,
  max,
}: {
  postingId: string;
  flow: FlowStage[];
  counts: Partial<Record<Stage, number>>;
  cards: Card[];
  max: number;
}) {
  const base = `/ats/${postingId}/applicants`;
  const last = flow[flow.length - 2].id;
  const nameOf = (id: Stage) => [...flow, REJECTED].find((s) => s.id === id)?.name ?? "";
  // 놓으면 먼저 옮겨 보이고, 서버가 거절하면 제자리로 돌아온다.
  const [shown, place] = useOptimistic(cards, (list, move: { id: string; to: Stage }) =>
    list.map((c) => (c.id === move.id ? { ...c, stage: move.to, waiting: 0, submitted: 0 } : c)),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<Stage | null>(null);
  const [menu, setMenu] = useState<Card | null>(null);
  const [ask, setAsk] = useState<{ card: Card; to: Stage } | null>(null);
  const [undo, setUndo] = useState<UndoTarget | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  // 옮긴 카드의 단추가 사라져 키보드 자리를 잃으면 결과 안내로 옮긴다.
  useEffect(() => {
    if (!toast) return;
    // 꺼진 단추의 초점은 화면을 그린 뒤에 풀리므로 조금 기다렸다가 본다.
    const timer = setTimeout(() => {
      const at = document.activeElement;
      if (!at || at === document.body || at.matches(":disabled")) bar.current?.focus();
    }, 50);
    return () => clearTimeout(timer);
  }, [toast]);

  const drag = shown.find((c) => c.id === dragged);
  const why = (card: Card, to: Stage) =>
    to === "passed" && card.stage !== last ? `합격은 "${nameOf(last)}"에서만 정합니다` : null;
  const send = (card: Card, to: Stage, data = new FormData()) => {
    data.set("postingId", postingId);
    data.set("applicant", `${card.id}:${card.version}`);
    data.set("stage", to);
    setAsk(null);
    setMenu(null);
    setToast(null);
    setBusy(card.id);
    startTransition(async () => {
      place({ id: card.id, to });
      let result: Awaited<ReturnType<typeof moveApplicantsAction>>;
      try {
        result = await moveApplicantsAction({}, data);
      } catch {
        result = {
          error: "연결이 끊겨 옮겼는지 확인하지 못했습니다. 새로 고쳐 확인해 주세요.",
        };
      }
      setBusy(null);
      setToast(
        result.error
          ? { text: `${card.name}님을 옮기지 못했습니다. ${result.error}`, failed: true }
          : {
              text: `${card.name}님을 "${nameOf(to)}"(으)로 옮겼습니다. 지원자에게는 알리지 않았습니다.${result.note ?? ""}`,
              undo: {
                id: card.id,
                version: card.version + 1,
                name: card.name,
                decided: isDecided(to),
              },
            },
      );
    });
  };
  const go = (card: Card, to: Stage) => {
    setMenu(null);
    if (card.stage === to || busy) return;
    const no = why(card, to);
    if (no)
      return setToast({ text: `${no}. 먼저 "${nameOf(last)}"(으)로 옮겨 주세요.`, failed: true });
    if (isDecided(to) || needsReason(flow, card.stage, to) || card.waiting > 0) {
      return setAsk({ card, to });
    }
    send(card, to);
  };
  const zone = (id: Stage) => ({
    "data-drop": drag && drag.stage !== id ? (why(drag, id) ? "no" : "yes") : undefined,
    "data-over": drag && over === id ? "" : undefined,
    onDragOver: (e: DragEvent) => {
      if (!drag) return;
      setOver(id);
      if (drag.stage !== id && !why(drag, id)) e.preventDefault();
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setOver(null);
      setDragged(null);
      if (drag) go(drag, id);
    },
  });
  // 보드에 보이지 않는 사람까지 센 인원에 방금 옮긴 것을 더하고 뺀다.
  const countOf = (id: Stage) =>
    (counts[id] ?? 0) +
    shown.filter((c) => c.stage === id).length -
    cards.filter((c) => c.stage === id).length;
  const undone = useCallback((text: string) => {
    setUndo(null);
    setToast({ text });
  }, []);
  const rejected = countOf("rejected");
  return (
    <>
      <div className="board" data-dragging={drag ? "" : undefined}>
        {flow.map((stage) => {
          const count = countOf(stage.id);
          const blocked = drag && over === stage.id ? why(drag, stage.id) : null;
          return (
            <section
              key={stage.id}
              className={stage.id === "passed" ? "goal" : undefined}
              aria-labelledby={`board-${stage.id}`}
              {...zone(stage.id)}
            >
              <h3 id={`board-${stage.id}`}>
                {stage.name} <span className="muted">{count}</span>
              </h3>
              {blocked ? <p className="drop-note">{blocked}</p> : null}
              {count === 0 ? <p className="muted">지원자가 없습니다</p> : null}
              <ul>
                {shown
                  .filter((a) => a.stage === stage.id)
                  .map((a) => {
                    const state = busy === a.id ? null : cardState(a, stage, last);
                    return (
                      <li
                        key={a.id}
                        draggable={!busy}
                        data-dragged={dragged === a.id ? "" : undefined}
                        aria-busy={busy === a.id}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", a.name);
                          setDragged(a.id);
                        }}
                        onDragEnd={() => {
                          setDragged(null);
                          setOver(null);
                        }}
                      >
                        <Link
                          href={`${base}/${a.id}?view=board&stage=${stage.id}`}
                          prefetch={false}
                          draggable={false}
                        >
                          <span className="card-top">
                            <strong>{a.name}</strong>
                          </span>{" "}
                          <span className="muted card-date">{a.received}</span>{" "}
                          <span className="strips">
                            {busy === a.id ? <span className="strip">옮기는 중…</span> : null}{" "}
                            {a.unread ? <span className="strip info">읽지 않음</span> : null}{" "}
                            {state ? (
                              <span className={`strip ${state.tone}`}>
                                {state.text} {state.count ? <span>{state.count}</span> : null}
                              </span>
                            ) : null}{" "}
                            {a.duplicated ? <span className="strip">중복 지원</span> : null}{" "}
                            {a.emailConfirmed ? null : <span className="strip">이메일 미확인</span>}
                          </span>
                        </Link>
                        <button
                          type="button"
                          className="card-menu"
                          aria-label={`${a.name}님 단계 옮기기`}
                          aria-haspopup="dialog"
                          disabled={busy !== null}
                          onClick={() => setMenu(a)}
                        >
                          <span aria-hidden="true">⋯</span>
                        </button>
                      </li>
                    );
                  })}
              </ul>
              {count > max ? (
                <Link href={`${base}?stage=${stage.id}`} prefetch={false}>
                  {count - max}명 더 보기
                </Link>
              ) : null}
            </section>
          );
        })}
      </div>
      <div className="reject-zone" {...zone("rejected")}>
        {drag ? (
          <strong>여기에 놓으면 불합격</strong>
        ) : rejected > 0 ? (
          <Link href={`${base}?stage=rejected`} prefetch={false}>
            불합격 {rejected}명 보기
          </Link>
        ) : (
          <span className="muted">불합격한 지원자가 없습니다</span>
        )}
      </div>
      <p className="field-help">
        카드를 끌어 단계를 옮깁니다. 휴대폰이나 키보드는 카드의 ⋯를 누릅니다. 여러 명은 목록에서
        골라 옮깁니다. 옮겨도 지원자에게 알리지 않습니다.
      </p>
      {menu ? (
        <WorkspaceDialog
          title={`${menu.name}님을 어디로 옮길까요?`}
          busy={false}
          close={() => setMenu(null)}
          sheet
        >
          <ul className="stage-menu">
            {[...flow, REJECTED].map((s) => {
              const no = why(menu, s.id);
              const here = menu.stage === s.id;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    className={s.id === "rejected" ? "secondary reject" : "secondary"}
                    disabled={here || no !== null}
                    onClick={() => go(menu, s.id)}
                  >
                    {s.name}
                    {here ? <span className="muted">지금 단계</span> : null}
                    {no ? <span className="muted">{no}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </WorkspaceDialog>
      ) : null}
      {ask ? (
        <AskDialog
          {...ask}
          name={nameOf(ask.to)}
          reason={needsReason(flow, ask.card.stage, ask.to)}
          close={() => setAsk(null)}
          send={(data) => send(ask.card, ask.to, data)}
        />
      ) : null}
      {undo ? (
        <UndoDialog postingId={postingId} target={undo} close={() => setUndo(null)} done={undone} />
      ) : null}
      {/* 저절로 사라지지 않는다. 읽는 데 시간이 걸려도 되돌릴 수 있다. */}
      <div className="toast-area" role="status">
        {toast ? (
          <div ref={bar} tabIndex={-1} className={toast.failed ? "toast failed" : "toast"}>
            <span>{toast.text}</span>
            {toast.undo ? (
              <button type="button" onClick={() => setUndo(toast.undo ?? null)}>
                되돌리기
              </button>
            ) : null}
            <button type="button" aria-label="안내 닫기" onClick={() => setToast(null)}>
              닫기
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}

// 결과를 정하거나, 앞 단계로 옮기거나, 평가 전인 면접관이 있을 때 한 번 더 확인한다.
function AskDialog({
  card,
  to,
  name,
  reason,
  close,
  send,
}: {
  card: Card;
  to: Stage;
  name: string;
  reason: boolean;
  close: () => void;
  send: (data: FormData) => void;
}) {
  const [notified, setNotified] = useState("");
  const decided = isDecided(card.stage);
  const blocked = decided && notified === "yes";
  return (
    <WorkspaceDialog
      title={`${card.name}님을 "${name}"(으)로 옮길까요?`}
      busy={false}
      close={close}
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          send(new FormData(e.currentTarget));
        }}
      >
        {isDecided(to) ? (
          <p>{name} 표시는 통보가 아니라 앱 안의 기록입니다. 지원서 보관 기간을 오늘부터 셉니다.</p>
        ) : null}
        {card.waiting > 0 ? (
          <p className="alert warning">
            아직 평가를 내지 않은 면접관이 {card.waiting}명 있습니다. 옮기면 배정이 끝나 평가를 받을
            수 없습니다.
          </p>
        ) : null}
        {decided ? (
          <NotifiedQuestion
            legend="지원자에게 결과 안내가 나갔나요?"
            value={notified}
            onChange={setNotified}
          />
        ) : null}
        {blocked ? (
          <p className="alert warning" role="status">
            이미 알린 합격·불합격은 바꿀 수 없습니다.
          </p>
        ) : reason ? (
          <label>
            이유
            <textarea name="reason" rows={2} maxLength={500} required />
            <span className="field-help">단계 이력에 남고 이 조직을 맡은 HR만 봅니다.</span>
          </label>
        ) : null}
        <div className="button-row">
          <button type="submit" disabled={blocked}>
            {isDecided(to) ? `${name}으로 정하기` : "옮기기"}
          </button>
          <button type="button" className="secondary" onClick={close}>
            취소
          </button>
        </div>
      </form>
    </WorkspaceDialog>
  );
}
