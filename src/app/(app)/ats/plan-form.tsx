"use client";

import { useEffect, useState } from "react";
import { ANCHOR_SCORES, INTERVIEW, type Interview, type InterviewItem } from "@/modules/ats/client";
import { WorkspaceDialog } from "../../workspace-ui";
import {
  type AtsState,
  deleteTemplateAction,
  interviewPlanAction,
  saveTemplateAction,
} from "./actions";
import { Result, useAtsForm } from "./forms";

type Plan = { interviews: Interview[]; items: InterviewItem[] };

export function PlanForm({
  postingId,
  version,
  fromTemplate,
  saved,
  ...plan
}: Plan & {
  postingId: string;
  version: number;
  fromTemplate?: string;
  // 서식을 저장하고 돌아온 화면이면 보일 안내
  saved?: string;
}) {
  const { state, pending, form } = useAtsForm(interviewPlanAction);
  // 처음 정할 때와 서식을 불러왔을 때만 펼쳐 둔다. 저장한 뒤에도 접지 않아야 결과 안내가 보인다.
  const [open, setOpen] = useState(version === 0 || Boolean(fromTemplate || saved));
  // 새로 고쳤을 때 저장 안내가 다시 나오지 않게 한다.
  useEffect(() => {
    if (saved) window.history.replaceState(null, "", window.location.pathname);
  }, [saved]);
  // 닫은 확인 창. 다시 저장하면 새 결과라 창이 다시 뜬다.
  const [closed, setClosed] = useState<AtsState | null>(null);
  const ask = closed === state ? undefined : state.ask;
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{version === 0 ? "평가 항목 정하기" : "평가 항목 고치기"}</summary>
      <form {...form} id="plan-form" className="grid-form">
        <input type="hidden" name="postingId" value={postingId} />
        <input type="hidden" name="version" value={version} />
        {fromTemplate ? <input type="hidden" name="fromTemplate" value="on" /> : null}
        {/* 저장하면 칸을 저장된 값으로 다시 그리고, 결과 안내는 남긴다. */}
        <PlanFields key={version} {...plan} />
        <Result state={state.error || state.message ? state : { message: saved }} />
        <button type="submit" disabled={pending}>
          {pending ? "저장 중…" : "평가 항목 저장"}
        </button>
      </form>
      {ask ? (
        <WorkspaceDialog
          title="평가 항목을 바꿀까요?"
          busy={pending}
          close={() => setClosed(state)}
        >
          <div className="form">
            <p className="alert warning">지원자마다 평가 기준이 달라질 수 있습니다.</p>
            <ul>
              {ask.drafts > 0 ? (
                <li>
                  쓰던 평가 <strong>{ask.drafts}건이 지워집니다.</strong> 그 면접관은 새 항목으로
                  다시 씁니다.
                </li>
              ) : null}
              {ask.submitted > 0 ? (
                <li>
                  이미 낸 평가 <strong>{ask.submitted}건은 그대로 남고</strong>, 낼 때의 항목으로
                  보입니다.
                </li>
              ) : null}
            </ul>
            <div className="button-row">
              <button
                type="submit"
                form="plan-form"
                name="agreed"
                value={`${ask.drafts},${ask.submitted}`}
                disabled={pending}
              >
                {pending ? "저장 중…" : "확인하고 바꾸기"}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => setClosed(state)}
              >
                취소
              </button>
            </div>
          </div>
        </WorkspaceDialog>
      ) : null}
    </details>
  );
}

type Item = Required<InterviewItem> & { key: number };
const toItem = (key: number, item?: InterviewItem): Item => ({
  key,
  name: item?.name ?? "",
  guide: item?.guide ?? "",
  questions: Array.from({ length: INTERVIEW.questions }, (_, i) => item?.questions?.[i] ?? ""),
  anchors: ANCHOR_SCORES.map((_, i) => item?.anchors?.[i] ?? ""),
  skip: item?.skip ?? [],
});
const replace = (list: string[], at: number, value: string) =>
  list.map((x, i) => (i === at ? value : x));

function PlanFields({ interviews, items: savedItems }: Plan) {
  const [items, setItems] = useState(() =>
    savedItems.length > 0 ? savedItems.map((item, i) => toItem(i, item)) : [toItem(0)],
  );
  const [picked, setPicked] = useState(items[0].key);
  const change = (key: number, next: Partial<Item>) =>
    setItems(items.map((item) => (item.key === key ? { ...item, ...next } : item)));
  const add = () => {
    const key = Math.max(...items.map((x) => x.key)) + 1;
    setItems([...items, toItem(key)]);
    setPicked(key);
  };
  const [drag, setDrag] = useState<number | null>(null);
  const [said, setSaid] = useState("");
  const shift = (key: number, to: number) => {
    const item = items.find((x) => x.key === key);
    if (!item || to < 0 || to >= items.length || items[to].key === key) return;
    const rest = items.filter((x) => x.key !== key);
    setItems([...rest.slice(0, to), item, ...rest.slice(to)]);
    setSaid(`${item.name || "이름 없는 항목"}: ${to + 1}번째`);
  };
  const remove = (at: number) => {
    const rest = items.filter((_, i) => i !== at);
    setItems(rest);
    setPicked(rest[Math.min(at, rest.length - 1)].key);
  };
  return (
    <fieldset className="form">
      <legend>평가 항목</legend>
      <p className="field-help">
        면접관은 항목마다 1~5점과 근거를 적습니다. 손잡이(⠿)를 끌어 순서를 바꿉니다. 이 공고에만
        적용됩니다. 쓰던 평가나 낸 평가가 있으면 저장하기 전에 알려 드립니다.
      </p>
      <div className="item-editor">
        <div className="item-list">
          {items.map((item, i) => (
            // biome-ignore lint/a11y/noStaticElementInteractions: 끌기는 거들 뿐이고, 키보드는 순서 단추를 쓴다
            <div
              key={item.key}
              className="item-row"
              data-dragged={drag === item.key ? "" : undefined}
              onDragOver={(e) => {
                if (drag === null) return;
                e.preventDefault();
                shift(drag, i);
              }}
              onDrop={(e) => e.preventDefault()}
            >
              <span
                className="grip"
                aria-hidden="true"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", item.name);
                  setDrag(item.key);
                }}
                onDragEnd={() => setDrag(null)}
              >
                ⠿
              </span>
              <button
                type="button"
                aria-pressed={item.key === picked}
                onClick={() => setPicked(item.key)}
              >
                <strong>
                  {i + 1}. {item.name.trim() || "이름 없음"}
                </strong>
                <span className="muted">
                  {itemNote(item, interviews) || "질문과 점수 기준 없음(선택)"}
                </span>
              </button>
            </div>
          ))}
          {items.length < INTERVIEW.items ? (
            <button type="button" className="secondary" onClick={add}>
              평가 항목 더하기
            </button>
          ) : (
            <p className="field-help">평가 항목은 {INTERVIEW.items}개까지 만들 수 있습니다.</p>
          )}
        </div>
        {/* 고르지 않은 항목도 함께 저장되도록 감추기만 한다. */}
        {items.map((item, i) => (
          <div key={item.key} className="item-detail form" hidden={item.key !== picked}>
            <label>
              항목 이름
              <input
                type="text"
                name={`item${i}`}
                maxLength={INTERVIEW.itemName}
                value={item.name}
                onChange={(e) => change(item.key, { name: e.target.value })}
                placeholder="예: 직무 이해"
              />
            </label>
            <label>
              무엇을 보는지(선택)
              <input
                type="text"
                name={`guide${i}`}
                maxLength={INTERVIEW.guide}
                value={item.guide}
                onChange={(e) => change(item.key, { guide: e.target.value })}
                placeholder="예: 맡을 일을 자기 말로 설명하는지"
              />
            </label>
            <fieldset className="form">
              <legend>면접에서 물을 질문(선택)</legend>
              {item.questions.map((question, n) => (
                <input
                  // biome-ignore lint/suspicious/noArrayIndexKey: 칸 수가 바뀌지 않는다
                  key={n}
                  type="text"
                  name={`question${i}_${n}`}
                  aria-label={`질문 ${n + 1}`}
                  maxLength={INTERVIEW.question}
                  value={question}
                  onChange={(e) =>
                    change(item.key, { questions: replace(item.questions, n, e.target.value) })
                  }
                  placeholder={n === 0 ? "예: 계획대로 되지 않은 일을 어떻게 풀었나요?" : undefined}
                />
              ))}
            </fieldset>
            <fieldset className="form anchors">
              <legend>점수 기준(선택)</legend>
              {ANCHOR_SCORES.map((score, n) => (
                <label key={score}>
                  {score}점
                  <textarea
                    name={`anchor${i}_${n}`}
                    rows={3}
                    maxLength={INTERVIEW.anchor}
                    value={item.anchors[n]}
                    onChange={(e) =>
                      change(item.key, { anchors: replace(item.anchors, n, e.target.value) })
                    }
                    placeholder={
                      [
                        "예: 맡은 일을 나열만 함",
                        "예: 과정은 설명하지만 이유가 약함",
                        "예: 상황·판단·결과를 이어서 설명함",
                      ][n]
                    }
                  />
                </label>
              ))}
            </fieldset>
            {interviews.length > 1 ? (
              <fieldset className="form">
                <legend>이 항목을 쓰는 면접</legend>
                {interviews.map(({ round, name }) => (
                  <label key={round} className="consent">
                    <input
                      type="checkbox"
                      checked={!item.skip.includes(round)}
                      onChange={(e) =>
                        change(item.key, {
                          skip: e.target.checked
                            ? item.skip.filter((x) => x !== round)
                            : [...item.skip, round],
                        })
                      }
                    />{" "}
                    {name}
                  </label>
                ))}
              </fieldset>
            ) : null}
            <input
              type="hidden"
              name={`skip${i}`}
              value={interviews.length > 1 ? item.skip.join(",") : ""}
            />
            {items.length > 1 ? (
              <div className="button-row">
                <button
                  type="button"
                  className="secondary"
                  disabled={i === 0}
                  onClick={() => shift(item.key, i - 1)}
                >
                  앞으로 옮기기
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={i === items.length - 1}
                  onClick={() => shift(item.key, i + 1)}
                >
                  뒤로 옮기기
                </button>
                <button type="button" className="secondary" onClick={() => remove(i)}>
                  이 항목 지우기
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <p className="visually-hidden" role="status">
        {said}
      </p>
    </fieldset>
  );
}

// 항목에 무엇을 적었는지 한 줄로
function itemNote({ questions, anchors, skip }: InterviewItem, interviews: Interview[]) {
  const asked = questions?.filter((q) => q.trim()).length ?? 0;
  const used = interviews.filter((x) => !skip?.includes(x.round));
  return [
    asked > 0 ? `질문 ${asked}개` : "",
    anchors?.some((a) => a.trim()) ? "점수 기준 있음" : "",
    used.length === 0
      ? "쓰는 면접 없음"
      : used.length < interviews.length
        ? `${used.map((x) => x.name).join(", ")}만`
        : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

// 저장된 평가표 보기
export function PlanSummary({ interviews, items }: Plan) {
  return (
    <dl className="plan-summary">
      <dt>면접</dt>
      <dd>{interviews.map((x) => x.name).join(" → ")}</dd>
      <dt>평가 항목</dt>
      <dd>
        <ul>
          {items.map((item) => (
            <li key={item.name}>
              <strong>{item.name}</strong>
              {item.guide ? <span className="muted"> {item.guide}</span> : null}
              {item.questions || item.anchors ? (
                <details>
                  <summary>{itemNote(item, interviews)}</summary>
                  <ItemGuide item={item} />
                </details>
              ) : (
                <span className="muted"> {itemNote(item, interviews)}</span>
              )}
            </li>
          ))}
        </ul>
      </dd>
    </dl>
  );
}

function ItemGuide({ item: { questions = [], anchors = [] } }: { item: InterviewItem }) {
  return (
    <>
      {questions.length > 0 ? (
        <ul>
          {questions.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ul>
      ) : null}
      {anchors.map((text, i) =>
        text ? (
          <p key={ANCHOR_SCORES[i]}>
            <strong>{ANCHOR_SCORES[i]}점</strong> {text}
          </p>
        ) : null,
      )}
    </>
  );
}

// 저장된 평가표를 다음 공고에서 쓰게 남긴다(N11).
export function SaveTemplateForm({
  postingId,
  planVersion,
}: {
  postingId: string;
  planVersion: number;
}) {
  const { state, pending, form } = useAtsForm(saveTemplateAction);
  return (
    <details>
      <summary>다음 공고에서 다시 쓰기</summary>
      <form {...form} className="form">
        <input type="hidden" name="postingId" value={postingId} />
        <input type="hidden" name="planVersion" value={planVersion} />
        <label>
          평가표 이름
          <input
            type="text"
            name="name"
            required
            maxLength={INTERVIEW.templateName}
            placeholder="예: 영업직 기본"
          />
        </label>
        <label className="consent">
          <input type="checkbox" name="overwrite" /> 같은 이름이 있으면 바꾸기
        </label>
        <p className="field-help">
          지금 저장된 평가 항목을 이름을 붙여 남깁니다. 다음 공고에서 "지난 평가표 가져오기"로
          씁니다. 회사의 HR 담당자가 함께 쓰고, 나중에 바꿔도 이미 가져온 공고는 그대로입니다.
        </p>
        <Result state={state} />
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? "저장 중…" : "이 이름으로 남기기"}
        </button>
      </form>
    </details>
  );
}

export function DeleteTemplateForm({ id, name }: { id: string; name: string }) {
  const { state, pending, form } = useAtsForm(deleteTemplateAction);
  const [sure, setSure] = useState(false);
  return (
    <form {...form}>
      <input type="hidden" name="id" value={id} />
      <Result state={state} />
      {sure ? (
        <>
          <button
            type="submit"
            className="danger"
            disabled={pending}
            aria-label={`${name} 정말 지우기`}
          >
            {pending ? "지우는 중…" : "정말 지우기"}
          </button>{" "}
          <button type="button" className="secondary" onClick={() => setSure(false)}>
            취소
          </button>
        </>
      ) : (
        <button
          type="button"
          className="secondary"
          aria-label={`${name} 지우기`}
          onClick={() => setSure(true)}
        >
          지우기
        </button>
      )}
    </form>
  );
}
