import type { ConversationResult } from "@/modules/helpdesk/client";

// 대화는 이 형식으로 화면 메모리에만 둔다. 저장소나 주소에 남기지 않는다.
export const QUESTION_LIMIT = 5;
const PREVIOUS = { count: 3, chars: 4000 };

export type Sent = {
  requestId: string;
  question: string;
  previous: string[];
  choice: string | null;
  clarified: boolean;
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
export const asked = (entries: Entry[]) => entries.filter((e) => !e.chosen && received(e)).length;
// 처리 결과가 아직 정해지지 않은 요청. 정해질 때까지 새 질문을 보내지 않는다.
export const unsettled = (result: ConversationResult) =>
  result.kind === "status" && result.credits === null;
// 되묻기는 그 뒤에 새 질문을 쓰지 않았고 아직 고르지 않은 용건에서만 고를 수 있다.
export function openChoice(entries: Entry[], entry: Entry, index: number) {
  const later = entries.slice(entries.indexOf(entry) + 1).filter(received);
  return later.every(
    ({ chosen }) =>
      chosen && !(chosen.requestId === entry.sent.requestId && chosen.index === index),
  );
}
export const creditsOf = (entries: Entry[]) =>
  entries.reduce(
    (n, { result }) => n + (result && "credits" in result ? (result.credits ?? 0) : 0),
    0,
  );

export function nextQuestion(entries: Entry[], question: string): Sent {
  const last = entries.at(-1)?.result;
  return {
    requestId: crypto.randomUUID(),
    question,
    previous: recent(usable(entries)),
    choice: null,
    // 바로 앞에서 되물었는데 다시 물은 경우다. 또 불명확하면 되묻지 않고 원문을 받는다.
    clarified: last?.kind === "conversation" && last.items.some((item) => item.kind === "clarify"),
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
    clarified: true,
  };
}
// 답하지 못한 용건만 HR 문의 초안에 넣는다. 되묻기는 고르면 답을 받을 수 있으므로 넣지 않는다.
export function unanswered(entry: Entry): string {
  const { result } = entry;
  if (result?.kind === "withheld") return entry.sent.question;
  if (result?.kind !== "conversation") return "";
  return result.items
    .filter((item) => item.kind === "withheld" || item.kind === "evidence")
    .map((item) => item.question)
    .join("\n");
}
