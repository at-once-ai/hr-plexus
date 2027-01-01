"use client";

import { type ReactNode, useCallback, useEffect, useState } from "react";
import { INTERVIEW } from "@/modules/ats/client";
import { WorkspaceDialog } from "../../workspace-ui";
import {
  type AtsState,
  assignInterviewersAction,
  changeInterviewerAction,
  confirmChangeAction,
  endAssignmentAction,
  staffAction,
} from "./actions";
import { Result, useAtsForm } from "./forms";
import { type Picked, StaffPicker } from "./staff-picker";

// 단추를 누르면 창이 뜨고, 처리한 뒤에는 창을 닫고 결과를 단추 옆에 남긴다.
function DialogButton({
  label,
  name,
  title,
  submit,
  action,
  className = "secondary",
  children,
}: {
  label: string;
  // 화면 낭독기가 읽을 이름. 같은 단추가 여럿일 때 쓴다.
  name?: string;
  title: string;
  submit: string;
  action: (prev: AtsState, data: FormData) => Promise<AtsState>;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const done = useCallback((text: string) => {
    setOpen(false);
    setMessage(text);
  }, []);
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={name}
        onClick={() => {
          setMessage("");
          setOpen(true);
        }}
      >
        {label}
      </button>
      <p role="status" className={message ? "notice" : "visually-hidden"}>
        {message}
      </p>
      {open ? (
        <DialogForm
          title={title}
          submit={submit}
          action={action}
          close={() => setOpen(false)}
          done={done}
        >
          {children}
        </DialogForm>
      ) : null}
    </>
  );
}

function DialogForm({
  title,
  submit,
  action,
  close,
  done,
  children,
}: {
  title: string;
  submit: string;
  action: (prev: AtsState, data: FormData) => Promise<AtsState>;
  close: () => void;
  done: (message: string) => void;
  children: ReactNode;
}) {
  const { state, pending, form } = useAtsForm(action);
  useEffect(() => {
    if (state.message) done(state.message);
  }, [state, done]);
  return (
    <WorkspaceDialog title={title} busy={pending} close={close}>
      <form {...form} className="form">
        {children}
        <Result state={state.error ? state : {}} />
        <div className="button-row">
          <button type="submit" disabled={pending}>
            {pending ? "처리 중…" : submit}
          </button>
          <button type="button" className="secondary" disabled={pending} onClick={close}>
            취소
          </button>
        </div>
      </form>
    </WorkspaceDialog>
  );
}

// 이 포지션(공고)의 면접 하나에 면접관을 정한다(N8, M1).
export function StaffButton({
  postingId,
  title,
  interview,
  others,
}: {
  postingId: string;
  title: string;
  interview: { round: number; name: string; count: number; staff: Picked[] };
  // 같은 포지션의 다른 면접
  others: { round: number; name: string }[];
}) {
  const ids = interview.staff.map((x) => x.id);
  return (
    <DialogButton
      label={ids.length > 0 ? "면접관 바꾸기" : "면접관 정하기"}
      name={`${interview.name} ${ids.length > 0 ? "면접관 바꾸기" : "면접관 정하기"}`}
      title={`${title} · ${interview.name} 면접관`}
      submit="이 포지션의 면접관으로 저장"
      action={staffAction}
    >
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="round" value={interview.round} />
      {ids.map((id) => (
        <input key={id} type="hidden" name="before" value={id} />
      ))}
      <StaffPicker initial={interview.staff} max={INTERVIEW.staff} />
      {others.length > 0 ? (
        <fieldset className="form">
          <legend>이 포지션의 다른 면접도 똑같이 정하기(선택)</legend>
          {others.map((x) => (
            <label key={x.round} className="consent">
              <input type="checkbox" name="alsoRound" value={x.round} /> {x.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      <p className="notice">
        앞으로 이 면접으로 오는 지원자부터 자동으로 배정됩니다.
        {interview.count > 0 ? ` 지금 있는 ${interview.count}명의 면접관은 바뀌지 않습니다.` : ""}{" "}
        다른 포지션에는 영향이 없습니다.
      </p>
    </DialogButton>
  );
}

// 이미 그 면접에 있는 지원자에게 배정한다. HR이 이름을 직접 고르고, "모두"는 두지 않는다(M1).
export function AssignButton({
  postingId,
  round,
  people,
  staff = [],
  assigned = [],
  one,
}: {
  postingId: string;
  round: number;
  people: { id: string; label: string }[];
  // 이 포지션에 정해 둔 면접관을 미리 골라 둔다
  staff?: Picked[];
  // 이미 배정된 사람
  assigned?: string[];
  // 지원자 상세에서 쓸 때의 지원자
  one?: string;
}) {
  return (
    <DialogButton
      label={one ? "면접관 더하기" : "지금 있는 지원자에게 배정"}
      title={one ? "이 지원자의 면접관 더하기" : "지금 있는 지원자에게 배정"}
      submit="면접관 배정"
      action={assignInterviewersAction}
    >
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="round" value={round} />
      {one ? (
        <input type="hidden" name="applicationId" value={one} />
      ) : (
        <fieldset className="form pick-people">
          <legend>지원자를 직접 고르세요</legend>
          {people.map((x) => (
            <label key={x.id} className="consent">
              <input type="checkbox" name="applicationId" value={x.id} /> {x.label}
            </label>
          ))}
        </fieldset>
      )}
      <StaffPicker initial={staff} hide={assigned} max={INTERVIEW.staff} />
      <p className="field-help">
        고른 면접관은 지원서와 첨부를 바로 볼 수 있습니다. 이메일·휴대폰 칸은 감추지만, 첨부나
        답변에 적힌 연락처는 그대로 보입니다. 이미 배정된 면접관은 그대로 있습니다.
      </p>
    </DialogButton>
  );
}

// 맡은 HR이 지원자 한 명의 면접관을 다른 직원으로 바꾼다(N15).
export function ReplaceButton({
  assignmentId,
  name,
  assigned,
}: {
  assignmentId: string;
  name: string;
  assigned: string[];
}) {
  return (
    <DialogButton
      label="다른 사람으로"
      name={`${name} 면접관을 다른 사람으로 바꾸기`}
      title={`${name} 면접관 바꾸기`}
      submit="이 지원자의 면접관 바꾸기"
      className="secondary small"
      action={changeInterviewerAction}
    >
      <input type="hidden" name="assignmentId" value={assignmentId} />
      <input type="hidden" name="kind" value="replace" />
      <StaffPicker hide={assigned} max={1} />
      <ReasonField />
      <p className="notice">이 지원자 한 명만 바뀝니다. 다른 지원자의 면접관은 그대로입니다.</p>
    </DialogButton>
  );
}

const ReasonField = () => (
  <label>
    이유
    <textarea name="reason" rows={2} maxLength={500} required placeholder="예: 그날 출장" />
    <span className="field-help">이 포지션을 맡은 HR만 봅니다.</span>
  </label>
);

// 배정된 면접관이 일정이 맞지 않을 때(M4). 대신할 사람이 없으면 빠지고, 혼자면 HR에게 일정 조율을 부탁한다.
export function HandOverButton({
  assignmentId,
  others,
  asked,
}: {
  assignmentId: string;
  // 함께 배정된 다른 면접관 수
  others: number;
  asked: boolean;
}) {
  const [kind, setKind] = useState("replace");
  const options = [
    { key: "replace", label: "다른 직원에게 넘기기" },
    others > 0
      ? { key: "leave", label: `대신할 사람이 없어 빠지기(남는 면접관 ${others}명)` }
      : { key: "schedule", label: "대신할 사람이 없어 HR에게 일정 조율 부탁하기" },
  ];
  const leaves = kind !== "schedule";
  return (
    <DialogButton
      label="일정이 맞지 않아요"
      title="이 지원자의 면접관 바꾸기"
      submit={
        kind === "replace"
          ? "이 직원에게 넘기기"
          : kind === "leave"
            ? "이번 면접에서 빠지기"
            : "HR에게 부탁하기"
      }
      action={changeInterviewerAction}
    >
      <input type="hidden" name="assignmentId" value={assignmentId} />
      <input type="hidden" name="mine" value="on" />
      <fieldset className="form">
        <legend>어떻게 할까요?</legend>
        {options.map((x) => (
          <label key={x.key} className="consent">
            <input
              type="radio"
              name="kind"
              value={x.key}
              checked={kind === x.key}
              onChange={() => setKind(x.key)}
            />{" "}
            {x.label}
          </label>
        ))}
      </fieldset>
      {kind === "replace" ? <StaffPicker max={1} /> : null}
      {kind === "schedule" && asked ? (
        <p className="alert warning">이미 HR에게 일정 조율을 부탁했습니다.</p>
      ) : null}
      <ReasonField />
      <p className="notice">
        이 지원자 한 명에게만 적용됩니다.
        {leaves
          ? " 바꾸면 이 지원자의 지원서를 바로 볼 수 없습니다."
          : " 면접관은 그대로 맡고 있고, HR이 확인합니다."}
      </p>
    </DialogButton>
  );
}

// 배정만 끝낸다. 쓰던 평가가 있거나 마지막 면접관일 수 있어 한 번 더 묻는다.
export function EndButton({
  postingId,
  assignmentId,
  name,
  last,
  submitted,
}: {
  postingId: string;
  assignmentId: string;
  name: string;
  // 이 면접에 남은 유일한 면접관인지
  last: boolean;
  submitted: boolean;
}) {
  return (
    <DialogButton
      label="배정 끝내기"
      name={`${name} 배정 끝내기`}
      title={`${name} 면접관의 배정을 끝낼까요?`}
      submit="배정 끝내기"
      className="secondary small"
      action={endAssignmentAction}
    >
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="assignmentId" value={assignmentId} />
      {last ? (
        <p className="alert warning">
          이 면접의 마지막 면접관입니다. 끝내면 이 지원자를 평가할 사람이 없습니다.
        </p>
      ) : null}
      <p>
        끝내면 이 면접관은 지원서를 바로 볼 수 없습니다.{" "}
        {submitted ? "낸 평가는 그대로 남습니다." : "평가를 쓰던 중이면 이어서 내지 못합니다."}
      </p>
    </DialogButton>
  );
}

// id가 없으면 itemsVersion까지 바뀐 평가 항목을 확인한다.
export function ConfirmChangeForm({
  postingId,
  id,
  itemsVersion,
  label,
}: {
  postingId: string;
  id?: string;
  itemsVersion?: number;
  label: string;
}) {
  const { state, pending, form } = useAtsForm(confirmChangeAction);
  return (
    <form {...form}>
      <input type="hidden" name="postingId" value={postingId} />
      {id ? <input type="hidden" name="id" value={id} /> : null}
      {itemsVersion ? <input type="hidden" name="itemsVersion" value={itemsVersion} /> : null}
      <button type="submit" className="secondary small" disabled={pending} aria-label={label}>
        {pending ? "처리 중…" : "확인했습니다"}
      </button>
      <Result state={state.error ? state : {}} />
    </form>
  );
}
