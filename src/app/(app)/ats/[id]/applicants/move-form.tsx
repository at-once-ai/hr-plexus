"use client";

import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  FIXED_STAGES,
  type FlowStage,
  isDecided,
  MOVE_MAX,
  needsReason,
  type Stage,
} from "@/modules/ats/client";
import { moveApplicantsAction } from "../../actions";
import { Result, useAtsForm } from "../../forms";
import { NotifiedQuestion } from "./move-parts";

// waiting: 아직 평가를 내지 않은 면접관 수
type Target = { id: string; version: number; stage: Stage; waiting: number };

// 목록에서는 표를 감싸 여러 명을, 지원서 화면에서는 한 명을 옮긴다.
// 지원서 화면은 단추로 단계를 고른 뒤, 알릴 것을 보고 한 번 더 눌러야 옮겨진다.
// 보이는 사람을 모두 옮겨 목록이 비어도 결과 안내는 남는다.
export function MoveForm({
  postingId,
  flow,
  targets,
  children,
}: {
  postingId: string;
  flow: FlowStage[];
  targets: Target[];
  children?: ReactNode;
}) {
  const many = children !== undefined;
  const { state, pending, form } = useAtsForm(moveApplicantsAction);
  const [stage, setStage] = useState("");
  const [notified, setNotified] = useState("");
  const [open, setOpen] = useState(many);
  // 단추 묶음과 고르는 칸이 서로 바뀔 때 키보드 자리를 이어 준다.
  const warning = useId();
  const select = useRef<HTMLSelectElement>(null);
  const other = useRef<HTMLButtonElement>(null);
  const was = useRef(open);
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    (open ? select.current : other.current)?.focus();
  }, [open]);
  // 옮긴 뒤에는 다시 고르게 한다.
  useEffect(() => {
    if (!state.message) return;
    setStage("");
    setNotified("");
    setOpen(many);
  }, [state, many]);
  const pick = (checked: boolean) => {
    for (const box of form.ref.current?.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"][name="applicant"]',
    ) ?? []) {
      box.checked = checked;
    }
  };
  const reason = stage !== "" && targets.some((x) => needsReason(flow, x.stage, stage));
  // 면접 단계를 벗어나면 면접관 배정이 끝난다(V5). 평가를 못 받게 되므로 옮기기 전에 알린다.
  const unfinished = targets.filter((x) => x.waiting > 0);
  const losing = stage !== "" && unfinished.length > 0;
  // 이미 정한 결과를 바꿀 때는 알렸는지 묻는다(S4).
  const decided = stage !== "" && targets.some((x) => isDecided(x.stage));
  const now = targets[0]?.stage;
  const next = flow[flow.findIndex((s) => s.id === now) + 1];
  const forward = now !== undefined && !isDecided(now) && next !== undefined;
  const choose = (to: Stage | "") => {
    setStage(to);
    setOpen(true);
  };
  return (
    <form {...form} className={many ? "form" : "form stage-move"}>
      <input type="hidden" name="postingId" value={postingId} />
      {many && targets.length > 1 ? (
        <p>
          <button type="button" className="secondary" onClick={() => pick(true)}>
            이 쪽 모두 고르기
          </button>{" "}
          <button type="button" className="secondary" onClick={() => pick(false)}>
            고르기 풀기
          </button>
        </p>
      ) : null}
      {many
        ? children
        : targets.map((x) => (
            <input key={x.id} type="hidden" name="applicant" value={`${x.id}:${x.version}`} />
          ))}
      {open ? null : (
        <div className="button-row">
          {forward ? (
            <button type="button" onClick={() => choose(next.id)}>
              {next.id === "passed" ? "합격으로 표시" : `다음 단계로: ${next.name}`}
            </button>
          ) : null}
          <button ref={other} type="button" className="secondary" onClick={() => choose("")}>
            다른 단계
          </button>
          {now === "rejected" ? null : (
            <button type="button" className="secondary reject" onClick={() => choose("rejected")}>
              불합격
            </button>
          )}
        </div>
      )}
      {open && targets.length > 0 ? (
        <>
          <label>
            {many ? "고른 지원자를 옮길 단계" : "옮길 단계"}
            <select
              ref={select}
              name="stage"
              required
              value={stage}
              aria-describedby={losing ? warning : undefined}
              onChange={(e) => setStage(e.target.value)}
            >
              <option value="">선택</option>
              {[...flow, { id: "rejected", name: FIXED_STAGES.rejected }]
                .filter((s) => many || s.id !== now)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
            <span className="field-help">
              {many ? `한 번에 ${MOVE_MAX}명까지 옮깁니다. ` : ""}합격은 마지막 단계(
              {flow[flow.length - 2]?.name})에서만 표시할 수 있습니다. 단계를 옮겨도 지원자에게
              알리지 않습니다.
            </span>
          </label>
          {decided ? (
            <NotifiedQuestion
              legend={
                many
                  ? "결과를 정한 지원자에게 안내가 나갔나요?"
                  : "지원자에게 결과 안내가 나갔나요?"
              }
              value={notified}
              onChange={setNotified}
              required={!many}
            />
          ) : null}
          {reason ? (
            <label>
              이유{many ? "(되돌리거나 결과를 바꾸는 지원자가 있을 때)" : ""}
              <textarea name="reason" rows={2} maxLength={500} required={!many} />
              <span className="field-help">단계 이력에 남고 이 조직을 맡은 HR만 봅니다.</span>
            </label>
          ) : null}
          {losing ? (
            <p id={warning} className="alert warning" role="status">
              {many
                ? `이 쪽에 평가 전인 면접관이 있는 지원자가 ${unfinished.length}명 있습니다. 옮기면 면접관 배정이 끝나 평가를 받을 수 없습니다.`
                : `아직 평가를 내지 않은 면접관이 ${unfinished[0].waiting}명 있습니다. 옮기면 배정이 끝나 평가를 받을 수 없습니다.`}
            </p>
          ) : null}
          <div className="button-row">
            <button type="submit" disabled={pending}>
              {pending ? "옮기는 중…" : "단계 옮기기"}
            </button>
            {many ? null : (
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => {
                  setOpen(false);
                  setNotified("");
                }}
              >
                취소
              </button>
            )}
          </div>
        </>
      ) : null}
      <Result state={state} />
    </form>
  );
}
