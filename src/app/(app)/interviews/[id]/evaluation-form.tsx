"use client";

import { useState } from "react";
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
  // 점수와 근거를 모두 적은 항목 수
  const [filled, setFilled] = useState(0);
  const count = (element: HTMLFormElement) => {
    const data = new FormData(element);
    setFilled(
      items.filter((_, i) => data.get(`score${i}`) && String(data.get(`note${i}`)).trim()).length,
    );
  };
  return (
    <form {...form} className="form" onChange={(e) => count(e.currentTarget)}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="itemsVersion" value={itemsVersion} />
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
          <div
            className="score"
            role="radiogroup"
            aria-label={`${item.name} 점수`}
            aria-describedby={item.guide ? `guide${i} score-help${i}` : `score-help${i}`}
          >
            {SCORES.map((n) => (
              <label key={n}>
                <input type="radio" name={`score${i}`} value={n} required />
                {n}점
              </label>
            ))}
          </div>
          <p className="field-help" id={`score-help${i}`}>
            1점 낮음 ~ 5점 높음
          </p>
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
      <p className="muted" role="status">
        {items.length}개 항목 가운데 {filled}개 작성
      </p>
      <Result state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "내는 중…" : "평가 내기"}
      </button>
    </form>
  );
}
