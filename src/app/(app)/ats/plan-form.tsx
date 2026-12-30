"use client";

import { useEffect, useState } from "react";
import { ANCHOR_SCORES, INTERVIEW, type InterviewItem } from "@/modules/ats/client";
import { deleteTemplateAction, interviewPlanAction, saveTemplateAction } from "./actions";
import { Result, useAtsForm } from "./forms";

type Plan = {
  rounds: string[];
  // 면접관을 배정한 적이 있는 면접의 번호(1부터). 이름을 바꿀 수 없다.
  usedRounds: number[];
  // 공고에 저장된 면접 이름. 잠긴 칸은 고치던 값이나 서식 대신 이것을 보인다.
  lockedRounds: string[];
  items: InterviewItem[];
};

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
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{version === 0 ? "면접 기준 정하기" : "면접 기준 고치기"}</summary>
      <form {...form} className="grid-form">
        <input type="hidden" name="postingId" value={postingId} />
        <input type="hidden" name="version" value={version} />
        {fromTemplate ? <input type="hidden" name="fromTemplate" value="on" /> : null}
        {/* 저장하면 칸을 저장된 값으로 다시 그리고, 결과 안내는 남긴다. */}
        <PlanFields key={version} {...plan} />
        <Result state={state.error || state.message ? state : { message: saved }} />
        <button type="submit" disabled={pending}>
          {pending ? "저장 중…" : "면접 기준 저장"}
        </button>
      </form>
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

function PlanFields({ rounds: savedRounds, usedRounds, lockedRounds, items: savedItems }: Plan) {
  const [typed, setRounds] = useState(savedRounds.length > 0 ? savedRounds : [""]);
  const rounds = Array.from({ length: Math.max(typed.length, ...usedRounds) }, (_, i) =>
    usedRounds.includes(i + 1) ? lockedRounds[i] : (typed[i] ?? ""),
  );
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
  const remove = (at: number) => {
    const rest = items.filter((_, i) => i !== at);
    setItems(rest);
    setPicked(rest[Math.min(at, rest.length - 1)].key);
  };
  const named = rounds.filter((r) => r.trim()).length;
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
        {rounds.map((name, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 칸은 뒤에만 더해진다
          <label key={i}>
            {i + 1}번째 면접{i > 0 ? "(선택)" : ""}
            <input
              type="text"
              name={`round${i}`}
              maxLength={INTERVIEW.roundName}
              required={i === 0}
              readOnly={usedRounds.includes(i + 1)}
              value={name}
              onChange={(e) => setRounds(replace(rounds, i, e.target.value))}
              placeholder={i === 0 ? "예: 실무 면접" : "예: 임원 면접"}
            />
          </label>
        ))}
        {rounds.length < INTERVIEW.rounds ? (
          <button type="button" className="secondary" onClick={() => setRounds([...rounds, ""])}>
            면접 더하기
          </button>
        ) : null}
      </fieldset>
      <fieldset className="form">
        <legend>평가 항목</legend>
        <p className="field-help">
          면접관은 항목마다 1~5점과 근거를 적습니다. 모든 지원자를 같은 기준으로 보도록, 이 공고에
          첫 평가가 나오면 바꿀 수 없습니다.
          {usedRounds.length > 0
            ? " 항목을 바꾸면 지금 평가를 쓰고 있는 면접관은 점수를 다시 골라야 합니다."
            : ""}
        </p>
        <div className="item-editor">
          <div className="item-list">
            {items.map((item, i) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={item.key === picked}
                onClick={() => setPicked(item.key)}
              >
                <strong>
                  {i + 1}. {item.name.trim() || "이름 없음"}
                </strong>
                <span className="muted">
                  {itemNote(item, rounds) || "질문과 점수 기준 없음(선택)"}
                </span>
              </button>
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
                    placeholder={
                      n === 0 ? "예: 계획대로 되지 않은 일을 어떻게 풀었나요?" : undefined
                    }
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
              {named > 1 ? (
                <fieldset className="form">
                  <legend>이 항목을 쓰는 면접</legend>
                  {rounds.map((name, r) =>
                    name.trim() ? (
                      // biome-ignore lint/suspicious/noArrayIndexKey: 면접은 번호로 구분한다
                      <label key={r} className="consent">
                        <input
                          type="checkbox"
                          checked={!item.skip.includes(r + 1)}
                          onChange={(e) =>
                            change(item.key, {
                              skip: e.target.checked
                                ? item.skip.filter((x) => x !== r + 1)
                                : [...item.skip, r + 1],
                            })
                          }
                        />{" "}
                        {name}
                      </label>
                    ) : null,
                  )}
                </fieldset>
              ) : null}
              <input type="hidden" name={`skip${i}`} value={named > 1 ? item.skip.join(",") : ""} />
              {items.length > 1 ? (
                <button type="button" className="secondary" onClick={() => remove(i)}>
                  이 항목 지우기
                </button>
              ) : null}
            </div>
          ))}
        </div>
      </fieldset>
    </>
  );
}

// 항목에 무엇을 적었는지 한 줄로
function itemNote({ questions, anchors, skip }: InterviewItem, rounds: string[]) {
  const asked = questions?.filter((q) => q.trim()).length ?? 0;
  const used = rounds.filter((r, i) => r.trim() && !skip?.includes(i + 1));
  return [
    asked > 0 ? `질문 ${asked}개` : "",
    anchors?.some((a) => a.trim()) ? "점수 기준 있음" : "",
    used.length === 0
      ? "쓰는 면접 없음"
      : used.length < rounds.filter((r) => r.trim()).length
        ? `${used.join(", ")}만`
        : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

// 저장된 평가표 보기
export function PlanSummary({ rounds, items }: { rounds: string[]; items: InterviewItem[] }) {
  return (
    <dl className="plan-summary">
      <dt>면접</dt>
      <dd>{rounds.join(" → ")}</dd>
      <dt>평가 항목</dt>
      <dd>
        <ul>
          {items.map((item) => (
            <li key={item.name}>
              <strong>{item.name}</strong>
              {item.guide ? <span className="muted"> {item.guide}</span> : null}
              {item.questions || item.anchors ? (
                <details>
                  <summary>{itemNote(item, rounds)}</summary>
                  <ItemGuide item={item} />
                </details>
              ) : (
                <span className="muted"> {itemNote(item, rounds)}</span>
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

// 저장된 평가표를 서식으로 남긴다.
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
      <summary>서식으로 저장</summary>
      <form {...form} className="form">
        <input type="hidden" name="postingId" value={postingId} />
        <input type="hidden" name="planVersion" value={planVersion} />
        <label>
          서식 이름
          <input
            type="text"
            name="name"
            required
            maxLength={INTERVIEW.templateName}
            placeholder="예: 영업직 기본"
          />
        </label>
        <label className="consent">
          <input type="checkbox" name="overwrite" /> 같은 이름의 서식 바꾸기
        </label>
        <p className="field-help">
          지금 저장된 면접 이름과 평가 항목이 들어갑니다. 회사의 HR 담당자가 함께 씁니다. 나중에
          서식을 바꿔도 이미 불러온 공고는 바뀌지 않습니다.
        </p>
        <Result state={state} />
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? "저장 중…" : "서식 저장"}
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
          aria-label={`${name} 서식 지우기`}
          onClick={() => setSure(true)}
        >
          지우기
        </button>
      )}
    </form>
  );
}
