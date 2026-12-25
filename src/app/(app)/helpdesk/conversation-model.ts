import type { ConversationResult } from "@/modules/helpdesk/client";

// 대화는 이 형식으로 화면 메모리에만 둔다. 저장소나 주소에 남기지 않는다.
export const QUESTION_LIMIT = 5;
const PREVIOUS = { count: 3, chars: 4000 };

export type Sent = {
  requestId: string;
  question: string;
  previous: string[];
  choice: string | null;
  // 이 질문에 앞서 되물은 횟수. 0이면 새 질문이고 1이나 2면 되묻기에 대한 답이다.
  reasked: number;
};
export type Entry = {
  sent: Sent;
  // 되묻기에서 고른 조항과, 어느 질문의 몇 번째 용건에서 골랐는지. 직접 쓴 질문이면 null이다.
  chosen: { label: string; requestId: string; index: number } | null;
  result: ConversationResult | null;
};
export type Item = Extract<ConversationResult, { kind: "conversation" }>["items"][number];

const length = (text: string) => Array.from(text).length;
// 최근 질문부터 한도 안에서 담는다. 오래된 것부터 빠지고 순서는 유지한다.
function recent(questions: string[]) {
  const kept: string[] = [];
  let chars = 0;
  for (const text of questions.toReversed()) {
    chars += length(text);
    if (kept.length === PREVIOUS.count || chars > PREVIOUS.chars) break;
    kept.unshift(text);
  }
  return kept;
}
// 전체가 중단된 질문은 다시 보내지 않는다. 개인정보를 계속 붙이면 정상 질문까지 멈춘다.
// 응답을 잃은 질문도 중단됐던 것일 수 있어, 정상으로 처리된 질문만 쓴다.
const usable = (entries: Entry[]) =>
  entries.filter((e) => !e.chosen && e.result?.kind === "conversation").map((e) => e.sent.question);

// 서버에 닿지 않은 질문과 선택은 없던 것으로 본다.
const received = (e: Entry) => !(e.result?.kind === "status" && e.result.state === "not_received");
// 되묻기에 대한 답은 질문 횟수에 넣지 않는다.
export const asked = (entries: Entry[]) =>
  entries.filter((e) => !e.chosen && !e.sent.reasked && received(e)).length;
// 처리 결과가 아직 정해지지 않은 요청. 정해질 때까지 새 질문을 보내지 않는다.
export const unsettled = (result: ConversationResult) =>
  result.kind === "status" && result.credits === null;
const releasedOf = (result: Entry["result"]) =>
  result?.kind === "withheld" || (result?.kind === "status" && result.credits === 0);
// 고른 뒤 답을 받지 못하고 끝났으면 다시 고를 수 있다.
const pickedFrom = (entries: Entry[], entry: Entry, index: number) =>
  entries.some(
    (e) =>
      e.chosen?.requestId === entry.sent.requestId &&
      e.chosen.index === index &&
      !releasedOf(e.result) &&
      // 규정이 바뀌어 고른 조항을 쓰지 못한 경우
      !(
        e.result?.kind === "conversation" &&
        e.result.items.every((item) => item.kind === "withheld")
      ),
  );
// 되묻기는 그 뒤에 새 질문을 쓰지 않았고 아직 고르지 않은 용건에서만 고를 수 있다.
export function openChoice(entries: Entry[], entry: Entry, index: number) {
  const later = entries.slice(entries.indexOf(entry) + 1).filter(received);
  return later.every((e) => e.chosen) && !pickedFrom(entries, entry, index);
}
export const creditsOf = (entries: Entry[]) =>
  entries.reduce(
    (n, { result }) => n + (result && "credits" in result ? (result.credits ?? 0) : 0),
    0,
  );

// 마지막으로 쓴 질문에 아직 풀리지 않은 되묻기가 있으면 다음 글은 그에 대한 답이다.
export function reasksBefore(entries: Entry[]) {
  const last = entries.findLast((e) => !e.chosen && received(e));
  if (!last) return 0;
  // 되묻기에 대한 답이 중단되거나 처리되지 않았으면 같은 차례에 다시 답한다.
  if (last.result?.kind !== "conversation") return releasedOf(last.result) ? last.sent.reasked : 0;
  const open = last.result.items.some(
    (item, i) =>
      item.kind === "rephrase" || (item.kind === "clarify" && openChoice(entries, last, i)),
  );
  return open ? last.sent.reasked + 1 : 0;
}
export function nextQuestion(entries: Entry[], question: string): Sent {
  return {
    requestId: crypto.randomUUID(),
    question,
    previous: recent(usable(entries)),
    choice: null,
    reasked: reasksBefore(entries),
  };
}
// 고를 때는 같은 질문의 앞 용건까지 보내야 서버가 같은 후보를 다시 만든다. 이전 질문을 하나라도
// 버리면 주제를 잃을 수 있으므로, 자리가 없으면 마지막 질문에 이어 붙이고 길이를 넘으면 포기한다.
export function choose(entry: Entry, items: Item[], index: number, clauseId: string): Sent | null {
  const previous = [...entry.sent.previous];
  const before = items
    .slice(0, index)
    .map((item) => `${item.question}?`)
    .join(" ");
  if (before && previous.length === PREVIOUS.count) previous.push(`${previous.pop()}? ${before}`);
  else if (before) previous.push(before);
  if (
    previous.some((text) => length(text) > 2000) ||
    previous.reduce((n, text) => n + length(text), 0) > PREVIOUS.chars
  )
    return null;
  return {
    requestId: crypto.randomUUID(),
    question: items[index].question,
    previous,
    choice: clauseId,
    reasked: entry.sent.reasked,
  };
}
// 답하지 못한 용건만 HR 문의 초안에 넣는다. 고르는 되묻기는 답을 받을 수 있으므로 넣지 않는다.
// 되묻기를 거쳤으면 마지막 말만으로는 뜻을 알 수 없으므로 처음 질문부터 함께 넣는다.
export function unanswered(entries: Entry[], entry: Entry): string {
  const { result } = entry;
  const own =
    result?.kind === "withheld"
      ? [entry.sent.question]
      : result?.kind === "conversation"
        ? result.items
            .filter(
              (item, i) =>
                item.kind !== "answer" && item.kind !== "clarify" && !pickedFrom(entries, entry, i),
            )
            .map((item) => item.question)
        : [];
  if (!own.length) return "";
  const before: string[] = [];
  let step = entry.sent.reasked;
  for (let i = entries.indexOf(entry) - 1; i >= 0 && step > 0; i--) {
    const e = entries[i];
    // 중단된 답에는 개인정보가 있을 수 있어 넣지 않는다.
    if (e.chosen || e.result?.kind !== "conversation" || e.sent.reasked >= step) continue;
    step = e.sent.reasked;
    before.unshift(
      ...e.result.items
        .filter(
          (item, at) =>
            (item.kind === "rephrase" || item.kind === "clarify") && !pickedFrom(entries, e, at),
        )
        .map((item) => item.question),
    );
  }
  const lines = [...new Set([...before, ...own])];
  // 문의 상한을 넘으면 처음 질문과 마지막 말을 남기고 가운데부터 뺀다.
  while (lines.length > 1 && length(lines.join("\n")) > 2000)
    lines.splice(lines.length > 2 ? 1 : 0, 1);
  return lines.join("\n");
}
