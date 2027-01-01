"use client";

import { useCallback, useEffect, useState } from "react";
import { WorkspaceDialog } from "../../../../workspace-ui";
import { undoMoveAction } from "../../actions";
import { Result, useAtsForm } from "../../forms";

// 앱은 전화나 문자로 알린 것을 알 수 없어 HR에게 묻는다(S4).
export function NotifiedQuestion({
  legend,
  value,
  onChange,
  required = true,
}: {
  legend: string;
  // 여러 명을 옮길 때는 고른 사람에 따라 달라 서버가 확인한다.
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <fieldset className="form ask">
      <legend>{legend}</legend>
      <p className="field-help">
        앱은 전화나 문자, 다른 메일로 알린 것을 알 수 없습니다. 직접 알렸는지 확인해 주세요. 안내
        메일 탭에서 알린 결과는 바꿀 수 없습니다.
      </p>
      {[
        ["no", "아니요, 알리지 않았습니다"],
        ["yes", "네, 알렸습니다"],
      ].map(([key, label]) => (
        <label key={key} className="consent">
          <input
            type="radio"
            name="notified"
            value={key}
            required={required}
            checked={value === key}
            onChange={() => onChange(key)}
          />{" "}
          {label}
        </label>
      ))}
    </fieldset>
  );
}

export type UndoTarget = {
  id: string;
  version: number;
  name: string;
  // 지금 단계가 합격이나 불합격인지
  decided: boolean;
  // 옮긴 뒤 평가가 나왔는지. 모르면 서버가 확인한다.
  evaluated?: boolean;
};

export function UndoDialog({
  postingId,
  target,
  close,
  done,
}: {
  postingId: string;
  target: UndoTarget;
  close: () => void;
  done: (message: string) => void;
}) {
  const { state, pending, form } = useAtsForm(undoMoveAction);
  const [notified, setNotified] = useState("");
  useEffect(() => {
    if (state.message) done(state.message);
  }, [state, done]);
  const told = notified === "yes";
  const blocked = told && target.decided;
  // 평가가 나온 것을 서버가 알려 주면 이유 칸을 연다.
  const reason = !blocked && (told || target.evaluated || Boolean(state.error));
  return (
    <WorkspaceDialog title={`${target.name}님의 이동 되돌리기`} busy={pending} close={close}>
      <form {...form} className="form">
        <input type="hidden" name="postingId" value={postingId} />
        <input type="hidden" name="applicant" value={target.id} />
        <input type="hidden" name="version" value={target.version} />
        <NotifiedQuestion
          legend="지원자와 면접관에게 안내가 나갔나요?"
          value={notified}
          onChange={setNotified}
        />
        {blocked ? (
          <p className="alert warning" role="status">
            이미 알린 합격·불합격은 되돌릴 수 없습니다.
          </p>
        ) : null}
        {told && !blocked ? (
          <p className="alert warning" role="status">
            되돌린 뒤 지원자와 면접관에게 바뀐 내용을 다시 알려 주세요.
          </p>
        ) : null}
        {reason ? (
          <label>
            되돌리는 이유
            <textarea
              name="reason"
              rows={2}
              maxLength={500}
              required={told || target.evaluated === true}
            />
            <span className="field-help">
              {target.evaluated ? "옮긴 뒤 평가가 나와 이유를 남깁니다. " : ""}단계 이력에 남고 이
              조직을 맡은 HR만 봅니다.
            </span>
          </label>
        ) : null}
        <p className="field-help">
          이 이동으로 끝난 면접관 배정도 함께 되살립니다. 지금 재직 중이 아닌 사람과, 이미 다른
          평가가 나온 면접에서 아직 평가하지 않은 HR 담당자는 되살리지 않습니다.
        </p>
        <Result state={state.error ? state : {}} />
        <div className="button-row">
          <button type="submit" disabled={pending || blocked}>
            {pending ? "되돌리는 중…" : "되돌리기"}
          </button>
          <button type="button" className="secondary" disabled={pending} onClick={close}>
            취소
          </button>
        </div>
      </form>
    </WorkspaceDialog>
  );
}

// 지원자 상세 화면의 되돌리기. 옮긴 직후의 알림이 사라진 뒤에도 쓴다.
export function UndoButton({
  postingId,
  target,
  to,
}: {
  postingId: string;
  // 되돌릴 수 없으면 비어 있다. 되돌린 뒤의 안내는 남긴다.
  target: UndoTarget | null;
  to: string;
}) {
  // 되돌리면 화면이 갱신돼 target이 비므로, 누를 때의 값을 잡아 두고 창을 그린다.
  const [opened, setOpened] = useState<UndoTarget | null>(null);
  const [message, setMessage] = useState("");
  const done = useCallback((text: string) => {
    setOpened(null);
    setMessage(text);
  }, []);
  return (
    <>
      {target ? (
        <button
          type="button"
          className="secondary small undo-move"
          onClick={() => setOpened(target)}
        >
          마지막 이동 되돌리기(“{to}”로)
        </button>
      ) : null}
      <p role="status" className={message && !target ? "notice" : "visually-hidden"}>
        {target ? "" : message}
      </p>
      {opened ? (
        <UndoDialog
          postingId={postingId}
          target={opened}
          close={() => setOpened(null)}
          done={done}
        />
      ) : null}
    </>
  );
}
