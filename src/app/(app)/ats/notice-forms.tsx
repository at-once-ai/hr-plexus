"use client";

import { useEffect, useState } from "react";
import {
  fillNotice,
  isResultNotice,
  NOTICE,
  NOTICE_KINDS,
  NOTICE_WORDS,
  type NoticeKind,
} from "@/modules/ats/client";
import { directNoticeAction, noticeTemplateAction, sendNoticesAction } from "./actions";
import { Result, useAtsForm } from "./forms";

type Person = {
  id: string;
  version: number;
  name: string;
  stage: string;
  confirmed: boolean;
  state: "ready" | "told" | "sending" | "retry" | "unknown";
  can: boolean;
  seen: string;
  last: string | null;
};
const STATE = {
  ready: null,
  told: "알림",
  sending: "보내는 중",
  retry: "보내지 못함",
  unknown: "결과를 모름(이미 받았을 수 있음)",
} as const;

const BADGE = {
  ready: "badge",
  told: "badge",
  sending: "badge",
  retry: "badge danger",
  unknown: "badge warning",
} as const;

const WORDS = `${NOTICE_WORDS.join(", ")}는 보낼 때 지원자마다 바꿔 넣습니다.`;

function NoticeFields({
  subject,
  body,
  onSubject,
  onBody,
}: {
  subject: string;
  body: string;
  onSubject: (value: string) => void;
  onBody: (value: string) => void;
}) {
  return (
    <>
      <label>
        제목
        <input
          type="text"
          name="subject"
          required
          maxLength={NOTICE.subject}
          value={subject}
          onChange={(e) => onSubject(e.target.value)}
        />
      </label>
      <label>
        내용
        <textarea
          name="body"
          rows={11}
          required
          maxLength={NOTICE.body}
          value={body}
          onChange={(e) => onBody(e.target.value)}
        />
        <span className="field-help">{WORDS}</span>
      </label>
    </>
  );
}

export function NoticeForm({
  postingId,
  kind,
  company,
  title,
  template,
  people,
  hidden,
}: {
  hidden: number;
  postingId: string;
  kind: NoticeKind;
  company: string;
  title: string;
  template: { subject: string; body: string };
  people: Person[];
}) {
  const { state, pending, form } = useAtsForm(sendNoticesAction);
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.body);
  // 아직 알리지 않은 사람을 미리 고른다. 이메일을 확인하지 않은 사람은 직접 고르게 한다.
  const [picked, setPicked] = useState(
    () =>
      new Set(
        people
          .filter((p) => p.confirmed && (p.state === "ready" || p.state === "retry"))
          .slice(0, NOTICE.people)
          .map((p) => p.id),
      ),
  );
  const [checked, setChecked] = useState(false);
  // 보낸 뒤에는 모두 비운다. 단추를 한 번 더 눌러 같은 사람에게 또 나가지 않게 한다.
  useEffect(() => {
    if (!state.sent) return;
    setPicked(new Set());
    setChecked(false);
  }, [state]);
  // 보낸 뒤 화면이 새로 바뀌면 더 보낼 수 없는 사람은 빠진다.
  const chosen = people.filter((p) => p.can && picked.has(p.id));
  const first = chosen[0];
  const unconfirmed = chosen.filter((p) => !p.confirmed).length;
  const words = { name: first?.name ?? "", posting: title, company };
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  return (
    <form {...form} className="form">
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="kind" value={kind} />
      <fieldset className="form">
        <legend>
          받는 사람 {chosen.length}명 (한 번에 {NOTICE.people}명까지)
        </legend>
        {people.map((p) => (
          <label key={p.id} className="consent">
            <input
              type="checkbox"
              name="applicant"
              value={`${p.id}:${p.version}`}
              disabled={!p.can}
              checked={p.can && picked.has(p.id)}
              onChange={(e) => toggle(p.id, e.target.checked)}
            />{" "}
            <span>
              {p.name} <span className="muted">{p.stage}</span>{" "}
              {p.confirmed ? null : <span className="badge warning">이메일 미확인</span>}{" "}
              {STATE[p.state] ? (
                <span className={BADGE[p.state]}>
                  {STATE[p.state]}
                  {p.last ? ` ${p.last}` : ""}
                </span>
              ) : null}
            </span>
          </label>
        ))}
        {hidden > 0 ? (
          <p className="field-help">
            {hidden}명이 더 있습니다. 먼저 보이는 사람에게 보내면 다음 사람이 보입니다.
          </p>
        ) : null}
      </fieldset>
      {chosen.map((p) => (
        <input key={p.id} type="hidden" name="seen" value={`${p.id}:${p.seen}`} />
      ))}
      <NoticeFields subject={subject} body={body} onSubject={setSubject} onBody={setBody} />
      {first ? (
        <div className="panel">
          <h3>{first.name} 님이 받을 모습</h3>
          <p>
            <strong>
              [{company}] {fillNotice(subject, words)}
            </strong>
          </p>
          <p className="helpdesk-text">{fillNotice(body, words)}</p>
        </div>
      ) : null}
      {unconfirmed > 0 ? (
        <label className="consent">
          <input type="checkbox" name="unconfirmed" required /> 이메일을 확인하지 않은 지원자{" "}
          {unconfirmed}명에게 그래도 보내기. 주소가 틀리면 다른 사람이 받을 수 있습니다.
        </label>
      ) : null}
      {first ? (
        <label className="consent">
          <input
            type="checkbox"
            required
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
          />{" "}
          받는 사람과 글을 확인했습니다.{" "}
          {isResultNotice(kind)
            ? "보낸 메일은 되돌릴 수 없고, 알린 결과는 바꿀 수 없습니다."
            : "보낸 메일은 되돌릴 수 없습니다."}
        </label>
      ) : null}
      <div className="button-row">
        <button
          type="submit"
          disabled={pending || chosen.length === 0 || chosen.length > NOTICE.people}
        >
          {pending ? "보내는 중…" : `${chosen.length}명에게 보내기`}
        </button>
      </div>
      {chosen.length > NOTICE.people ? (
        <p className="alert warning" role="status">
          한 번에 {NOTICE.people}명까지 보낼 수 있습니다. 나눠서 보내 주세요.
        </p>
      ) : null}
      <Result state={state} />
    </form>
  );
}

// 메일이 닿지 않아 전화 등으로 알린 지원자를 한 명씩 남긴다.
export function DirectNoticeForm({
  postingId,
  kind,
  people,
  hidden,
}: {
  hidden: number;
  postingId: string;
  kind: NoticeKind;
  people: Person[];
}) {
  const { state, pending, form } = useAtsForm(directNoticeAction);
  const [who, setWho] = useState("");
  const [memo, setMemo] = useState("");
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    if (!state.sent) return;
    setWho("");
    setMemo("");
    setChecked(false);
  }, [state]);
  const left = people.filter((p) => p.can);
  const busy = people.filter((p) => p.state === "sending").length;
  const value = (p: Person) => `${p.id}:${p.version}:${p.seen}`;
  return (
    <form {...form} className="form">
      <input type="hidden" name="postingId" value={postingId} />
      <input type="hidden" name="kind" value={kind} />
      {left.length === 0 ? (
        <p className="empty">
          {busy > 0
            ? `${busy}명에게 메일을 보내는 중입니다. 잠시 뒤 새로 고쳐 확인해 주세요.`
            : "모두에게 결과를 알렸습니다."}
        </p>
      ) : (
        <>
          <label>
            지원자
            <select
              name="applicant"
              required
              value={who}
              onChange={(e) => {
                setWho(e.target.value);
                // 다른 사람에게 적은 방법과 확인 표시가 넘어가지 않게 한다.
                setMemo("");
                setChecked(false);
              }}
            >
              <option value="">선택해 주세요</option>
              {left.map((p) => (
                <option key={p.id} value={value(p)}>
                  {p.name}
                  {STATE[p.state] ? ` (${STATE[p.state]})` : ""}
                </option>
              ))}
            </select>
            {hidden > 0 ? (
              <span className="field-help">
                {hidden}명이 더 있습니다. 보이는 사람을 먼저 처리하면 다음 사람이 보입니다.
              </span>
            ) : null}
          </label>
          <label>
            언제 어떻게 알렸나요?
            <textarea
              name="memo"
              rows={3}
              required
              maxLength={NOTICE.memo}
              placeholder="예: 1월 4일 오전 10시에 전화로 알림"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
            />
          </label>
          <label className="consent">
            <input
              type="checkbox"
              required
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />{" "}
            {left.find((p) => value(p) === who)?.name ?? "선택한 지원자"} 님에게{" "}
            {kind === "passed" ? "합격" : "불합격"}을 직접 알렸습니다. 기록하면 지우거나 결과를 바꿀
            수 없습니다.
          </label>
          <div className="button-row">
            <button type="submit" className="secondary" disabled={pending}>
              {pending ? "기록하는 중…" : "직접 알렸음으로 기록"}
            </button>
          </div>
        </>
      )}
      <Result state={state} />
    </form>
  );
}

export function NoticeTemplateForm({
  kind,
  subject: savedSubject,
  body: savedBody,
  version,
}: {
  kind: NoticeKind;
  subject: string;
  body: string;
  version: number;
}) {
  const { state, pending, form } = useAtsForm(noticeTemplateAction);
  const [subject, setSubject] = useState(savedSubject);
  const [body, setBody] = useState(savedBody);
  return (
    <details>
      <summary>
        {NOTICE_KINDS[kind]} <span className="muted">{version === 0 ? "기본 글" : "고친 글"}</span>
      </summary>
      <form {...form} className="form">
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="version" value={version} />
        <NoticeFields subject={subject} body={body} onSubject={setSubject} onBody={setBody} />
        <div className="button-row">
          <button type="submit" disabled={pending}>
            {pending ? "저장하는 중…" : `${NOTICE_KINDS[kind]} 글 저장`}
          </button>
        </div>
        <Result state={state} />
      </form>
    </details>
  );
}
