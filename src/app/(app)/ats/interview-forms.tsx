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
  interviews,
  people,
}: {
  postingId: string;
  planVersion: number;
  applicationId?: string;
  // count: 지금 그 면접에 있는 지원자 수
  interviews: { round: number; name: string; count?: number }[];
  people?: { id: string; round: number; label: string }[];
}) {
  const { state, pending, form } = useAtsForm(assignInterviewerAction);
  const [person, setPerson] = useState("");
  // 현황표의 "배정하기"가 주소의 who로 대상을 알려 준다.
  const who = useSearchParams().get("who") ?? "";
  const [picked, setPicked] = useState(who);
  // 지원자가 지금 있는 면접에만 배정한다. 지원자를 고르면 면접도 맞춘다.
  const [chosen, setChosen] = useState(
    () => people?.find((x) => x.id === who)?.round ?? interviews[0].round,
  );
  const round = interviews.some((x) => x.round === chosen) ? chosen : interviews[0].round;
  const here = people?.filter((x) => x.round === round);
  useEffect(() => {
    if (!who) return;
    setPicked(who);
    const found = people?.find((x) => x.id === who);
    if (found) setChosen(found.round);
  }, [who, people]);
  // 고른 사람이 그사이 목록에서 빠지면 다시 고르게 한다. "모두"로 넘어가면 안 된다.
  const target = picked === "all" || here?.some((x) => x.id === picked) ? picked : "";
  // 배정한 뒤에는 다음 사람을 적을 수 있게 비운다.
  useEffect(() => {
    if (state.message) setPerson("");
  }, [state]);
  return (
    <form {...form} className="form grid-form">
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="planVersion" value={planVersion} />
      {applicationId ? <input type="hidden" name="applicationId" value={applicationId} /> : null}
      {interviews.length > 1 ? (
        <label>
          면접
          <select
            name="round"
            required
            value={round}
            onChange={(e) => {
              setChosen(Number(e.target.value));
              setPicked("");
            }}
          >
            {interviews.map((x) => (
              <option key={x.round} value={x.round}>
                {x.name}({x.count ?? 0}명)
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="round" value={round} />
      )}
      {here ? (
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
            <option value="all">
              이 면접의 지원자 모두({interviews.find((x) => x.round === round)?.count ?? 0}명)
            </option>
            {here.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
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
