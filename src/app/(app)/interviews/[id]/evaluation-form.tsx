"use client";

import { INTERVIEW, type InterviewItem, SCORES } from "@/modules/ats/client";
import { Result, useAtsForm } from "../../ats/forms";
import { submitEvaluationAction } from "../actions";

export function EvaluationForm({
  id,
  itemsVersion,
  items,
}: {
  id: string;
  itemsVersion: number;
  items: InterviewItem[];
}) {
  const { state, pending, form } = useAtsForm(submitEvaluationAction);
  return (
    <form {...form} className="form">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="itemsVersion" value={itemsVersion} />
      {items.map((item, i) => (
        <fieldset key={item.name} className="form">
          <legend>{item.name}</legend>
          {item.guide ? <p className="field-help">{item.guide}</p> : null}
          <label>
            점수(1점 낮음 ~ 5점 높음)
            <select name={`score${i}`} required defaultValue="">
              <option value="" disabled>
                선택
              </option>
              {SCORES.map((n) => (
                <option key={n} value={n}>
                  {n}점
                </option>
              ))}
            </select>
          </label>
          <label>
            근거
            <textarea
              name={`note${i}`}
              rows={3}
              required
              maxLength={INTERVIEW.note}
              placeholder="지원자가 실제로 한 말이나 보여 준 내용을 적어 주세요"
            />
          </label>
        </fieldset>
      ))}
      <label>
        전체 의견(선택)
        <textarea name="comment" rows={3} maxLength={INTERVIEW.comment} />
        <span className="field-help">
          나이, 성별, 가족, 출신 지역처럼 직무와 관계없는 내용은 적지 마세요.
        </span>
      </label>
      <label className="consent">
        <input type="checkbox" name="confirmed" required /> 낸 뒤에는 고칠 수 없음을 확인했습니다.
      </label>
      <Result state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "내는 중…" : "평가 내기"}
      </button>
    </form>
  );
}
