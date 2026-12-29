"use client";

import { type ReactNode, useEffect, useState } from "react";
import { MOVE_MAX, needsReason, STAGES, type Stage } from "@/modules/ats/client";
import { moveApplicantsAction } from "../../actions";
import { Result, useAtsForm } from "../../forms";

// waiting: 아직 평가를 내지 않은 면접관 수
type Target = { id: string; version: number; stage: Stage; waiting: number };

// 목록에서는 표를 감싸 여러 명을, 지원서 화면에서는 한 명을 옮긴다.
// 보이는 사람을 모두 옮겨 목록이 비어도 결과 안내는 남는다.
export function MoveForm({
  postingId,
  targets,
  children,
}: {
  postingId: string;
  targets: Target[];
  children?: ReactNode;
}) {
  const { state, pending, form } = useAtsForm(moveApplicantsAction);
  const [stage, setStage] = useState("");
  // 옮긴 뒤에는 다시 고르게 한다.
  useEffect(() => {
    if (state.message) setStage("");
  }, [state]);
  const many = children !== undefined;
  const pick = (checked: boolean) => {
    for (const box of form.ref.current?.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"][name="applicant"]',
    ) ?? []) {
      box.checked = checked;
    }
  };
  const reason = stage !== "" && targets.some((x) => needsReason(x.stage, stage as Stage));
  // 면접 단계를 벗어나면 면접관 배정이 끝난다(V5). 평가를 못 받게 되므로 옮기기 전에 알린다.
  const unfinished = targets.filter((x) => x.waiting > 0);
  const losing = stage !== "" && stage !== "interview" && unfinished.length > 0;
  return (
    <form {...form} className="form">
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
      {targets.length > 0 ? (
        <>
          <label>
            {many ? "고른 지원자를 옮길 단계" : "옮길 단계"}
            <select name="stage" required value={stage} onChange={(e) => setStage(e.target.value)}>
              <option value="">선택</option>
              {(Object.keys(STAGES) as Stage[])
                .filter((key) => many || key !== targets[0]?.stage)
                .map((key) => (
                  <option key={key} value={key}>
                    {STAGES[key]}
                  </option>
                ))}
            </select>
            <span className="field-help">
              {many ? `한 번에 ${MOVE_MAX}명까지 옮깁니다. ` : ""}합격은 최종 단계에서만 표시할 수
              있습니다. 단계를 옮겨도 지원자에게 알리지 않습니다.
            </span>
          </label>
          {reason ? (
            <label>
              이유{many ? "(되돌리거나 결과를 바꾸는 지원자가 있을 때)" : ""}
              <textarea name="reason" rows={2} maxLength={500} required={!many} />
              <span className="field-help">단계 이력에 남고 이 조직을 맡은 HR만 봅니다.</span>
            </label>
          ) : null}
          {losing ? (
            <p className="alert warning" role="status">
              {many
                ? `이 쪽에 평가 전인 면접관이 있는 지원자가 ${unfinished.length}명 있습니다. 옮기면 면접관 배정이 끝나 평가를 받을 수 없습니다.`
                : `아직 평가를 내지 않은 면접관이 ${unfinished[0].waiting}명 있습니다. 옮기면 배정이 끝나 평가를 받을 수 없습니다.`}
            </p>
          ) : null}
          <button type="submit" disabled={pending}>
            {pending ? "옮기는 중…" : "단계 옮기기"}
          </button>
        </>
      ) : null}
      <Result state={state} />
    </form>
  );
}
