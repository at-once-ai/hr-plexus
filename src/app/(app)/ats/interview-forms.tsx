"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { assignInterviewerAction, endAssignmentAction } from "./actions";
import { Result, useAtsForm } from "./forms";

// 지원서 화면은 applicationId로 한 명을, 면접 준비 화면은 people에서 고르거나 모두에게 배정한다.
export function AssignForm({
  postingId,
  planVersion,
  applicationId,
  rounds,
  people,
  total,
}: {
  postingId: string;
  planVersion: number;
  applicationId?: string;
  rounds: string[];
  people?: { id: string; label: string }[];
  total?: number;
}) {
  const { state, pending, form } = useAtsForm(assignInterviewerAction);
  const [person, setPerson] = useState("");
  // 현황표의 "배정하기"가 주소의 who로 대상을 알려 준다.
  const who = useSearchParams().get("who") ?? "";
  const [picked, setPicked] = useState(who);
  useEffect(() => {
    if (who) setPicked(who);
  }, [who]);
  // 고른 사람이 그사이 목록에서 빠지면 다시 고르게 한다. "모두"로 넘어가면 안 된다.
  const target = picked === "all" || people?.some((x) => x.id === picked) ? picked : "";
  // 배정한 뒤에는 다음 사람을 적을 수 있게 비운다.
  useEffect(() => {
    if (state.message) setPerson("");
  }, [state]);
  return (
    <form {...form} className="form grid-form">
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="planVersion" value={planVersion} />
      {applicationId ? <input type="hidden" name="applicationId" value={applicationId} /> : null}
      {people ? (
        <label>
          지원자
          <select
            name="applicationId"
            required
            value={target}
            onChange={(e) => {
              setPicked(e.target.value);
              // 같은 줄의 "배정하기"를 다시 눌러도 대상이 맞춰지게 주소를 비운다.
              window.history.replaceState(null, "", window.location.pathname);
            }}
          >
            <option value="">지원자를 고르세요</option>
            <option value="all">면접 단계 모두({total}명)</option>
            {people.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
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
        {pending ? "배정하는 중…" : target === "all" ? "모두에게 배정" : "면접관 배정"}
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
