"use client";

import { useEffect, useState } from "react";
import { INTERVIEW, type InterviewItem } from "@/modules/ats/client";
import { assignInterviewerAction, endAssignmentAction, interviewPlanAction } from "./actions";
import { Result, useAtsForm } from "./forms";

type Plan = {
  rounds: string[];
  // 면접관을 배정한 적이 있는 면접의 번호(1부터). 이름을 바꿀 수 없다.
  usedRounds: number[];
  items: InterviewItem[];
};

export function PlanForm({
  postingId,
  version,
  ...plan
}: Plan & { postingId: string; version: number }) {
  const { state, pending, form } = useAtsForm(interviewPlanAction);
  return (
    <form {...form} className="grid-form">
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="version" value={version} />
      {/* 저장하면 칸을 저장된 값으로 다시 그리고, 결과 안내는 남긴다. */}
      <PlanFields key={version} {...plan} />
      <Result state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "저장 중…" : "면접 기준 저장"}
      </button>
    </form>
  );
}

function PlanFields({ rounds, usedRounds, items }: Plan) {
  const [roundCount, setRoundCount] = useState(Math.max(1, rounds.length));
  const [itemCount, setItemCount] = useState(Math.max(3, items.length));
  return (
    <>
      <fieldset className="form grid-form">
        <legend>면접 이름</legend>
        <p className="field-help full">
          이 공고에 첫 평가가 나오면 면접을 더하거나 바꿀 수 없습니다. 필요한 면접을 미리 모두 적어
          주세요.
          {usedRounds.length > 0
            ? " 면접관을 배정한 적이 있는 면접은 지금도 이름과 순서를 바꿀 수 없습니다."
            : ""}
        </p>
        {Array.from({ length: roundCount }, (_, i) => i).map((i) => (
          <label key={`${i}-${usedRounds.includes(i + 1)}`}>
            {i + 1}번째 면접{i > 0 ? "(선택)" : ""}
            <input
              type="text"
              name={`round${i}`}
              maxLength={INTERVIEW.roundName}
              required={i === 0}
              readOnly={usedRounds.includes(i + 1)}
              defaultValue={rounds[i]}
              placeholder={i === 0 ? "예: 실무 면접" : "예: 임원 면접"}
            />
          </label>
        ))}
        {roundCount < INTERVIEW.rounds ? (
          <button type="button" className="secondary" onClick={() => setRoundCount(roundCount + 1)}>
            면접 더하기
          </button>
        ) : null}
      </fieldset>
      <fieldset className="form grid-form">
        <legend>평가 항목</legend>
        <p className="field-help full">
          면접관은 항목마다 1~5점과 근거를 적습니다. 모든 지원자를 같은 기준으로 보도록, 이 공고에
          첫 평가가 나오면 바꿀 수 없습니다.
          {usedRounds.length > 0
            ? " 항목을 바꾸면 지금 평가를 쓰고 있는 면접관은 바뀐 항목으로 다시 써야 합니다."
            : ""}
        </p>
        <div className="entry-list full">
          {Array.from({ length: itemCount }, (_, i) => i).map((i) => (
            <div key={i} className="entry">
              <label className="full">
                항목 {i + 1}
                {i > 0 ? "(선택)" : ""}
                <input
                  type="text"
                  name={`item${i}`}
                  maxLength={INTERVIEW.itemName}
                  required={i === 0}
                  defaultValue={items[i]?.name}
                  placeholder="예: 직무 이해"
                />
              </label>
              <label className="full">
                무엇을 보는지(선택)
                <input
                  type="text"
                  name={`guide${i}`}
                  maxLength={INTERVIEW.guide}
                  defaultValue={items[i]?.guide}
                  placeholder="예: 맡을 일을 자기 말로 설명하는지"
                />
              </label>
            </div>
          ))}
          {itemCount < INTERVIEW.items ? (
            <button type="button" className="secondary" onClick={() => setItemCount(itemCount + 1)}>
              항목 칸 더하기
            </button>
          ) : (
            <p className="field-help">평가 항목은 {INTERVIEW.items}개까지 만들 수 있습니다.</p>
          )}
        </div>
      </fieldset>
    </>
  );
}

// 지원자 번호가 없으면 공고의 면접 단계 지원자 모두에게 배정한다.
export function AssignForm({
  postingId,
  planVersion,
  applicationId,
  rounds,
}: {
  postingId: string;
  planVersion: number;
  applicationId?: string;
  rounds: string[];
}) {
  const { state, pending, form } = useAtsForm(assignInterviewerAction);
  const [person, setPerson] = useState("");
  // 배정한 뒤에는 다음 사람을 적을 수 있게 비운다.
  useEffect(() => {
    if (state.message) setPerson("");
  }, [state]);
  return (
    <form {...form} className="form grid-form">
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="planVersion" value={planVersion} />
      {applicationId ? <input type="hidden" name="applicationId" value={applicationId} /> : null}
      <label>
        면접
        <select name="round" required defaultValue={1}>
          {rounds.map((name, i) => (
            <option key={name} value={i + 1}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        면접관의 사번 또는 이름
        <input
          type="text"
          name="person"
          required
          maxLength={100}
          autoComplete="off"
          value={person}
          onChange={(e) => setPerson(e.target.value)}
        />
      </label>
      <p className="field-help full">
        재직 중이고 계정이 있는 직원만 됩니다. 지원서와 첨부를 보게 됩니다. 이메일·휴대폰 칸은
        감추지만, 첨부나 답변에 적힌 연락처는 그대로 보입니다.
      </p>
      <Result state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "배정하는 중…" : applicationId ? "면접관 배정" : "모두에게 배정"}
      </button>
    </form>
  );
}

export function EndForm({
  postingId,
  assignmentId,
  name,
}: {
  postingId: string;
  assignmentId: string;
  name: string;
}) {
  const { state, pending, form } = useAtsForm(endAssignmentAction);
  return (
    <form {...form}>
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="assignmentId" value={assignmentId} />
      <button
        type="submit"
        className="secondary"
        disabled={pending}
        aria-label={`${name} 배정 끝내기`}
      >
        {pending ? "끝내는 중…" : "배정 끝내기"}
      </button>
      <Result state={state} />
    </form>
  );
}
