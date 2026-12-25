import type { ConversationResult } from "@/modules/helpdesk/client";

// 대화는 이 형식으로 화면 메모리에만 둔다. 저장소나 주소에 남기지 않는다.
export const QUESTION_LIMIT = 5;
const PREVIOUS = { count: 3, chars: 4000 };

export type Sent = {
  requestId: string;
  question: string;
  previous: string[];
  // 이 질문에 앞서 되물은 횟수. 0이면 새 질문이고 1이나 2면 되묻기에 대한 답이다.
  reasked: number;
};
export type Entry = { sent: Sent; result: ConversationResult | null };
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
  entries.filter((e) => e.result?.kind === "conversation").map((e) => e.sent.question);

// 서버에 닿지 않은 질문은 없던 것으로 본다.
const received = (e: Entry) => !(e.result?.kind === "status" && e.result.state === "not_received");
// 되묻기에 대한 답은 질문 횟수에 넣지 않는다.
export const asked = (entries: Entry[]) =>
  entries.filter((e) => !e.sent.reasked && received(e)).length;
// 처리 결과가 아직 정해지지 않은 요청. 정해질 때까지 새 질문을 보내지 않는다.
export const unsettled = (result: ConversationResult) =>
  result.kind === "status" && result.credits === null;
export const creditsOf = (entries: Entry[]) =>
  entries.reduce(
    (n, { result }) => n + (result && "credits" in result ? (result.credits ?? 0) : 0),
    0,
  );

const reasks = (item: Item) => item.kind === "rephrase" || item.kind === "clarify";
// 마지막 질문에 되물었으면 다음 글은 그에 대한 답이다.
export function reasksBefore(entries: Entry[]) {
  const last = entries.findLast(received);
  if (!last) return 0;
  const { result, sent } = last;
  if (result?.kind === "conversation") return result.items.some(reasks) ? sent.reasked + 1 : 0;
  // 되묻기에 대한 답이 중단되거나 처리되지 않았으면 같은 차례에 다시 답한다.
  const released =
    result?.kind === "withheld" || (result?.kind === "status" && result.credits === 0);
  return released ? sent.reasked : 0;
}
export function nextQuestion(entries: Entry[], question: string): Sent {
  return {
    requestId: crypto.randomUUID(),
    question,
    previous: recent(usable(entries)),
    reasked: reasksBefore(entries),
  };
}

// 답하지 못한 용건만 HR 문의 초안에 넣는다. 원문을 읽고 풀린 것은 직원이 지운다.
// 되묻기를 거쳤으면 마지막 말만으로는 뜻을 알 수 없으므로 처음 질문부터 함께 넣는다.
export function unanswered(entries: Entry[], entry: Entry): string {
  const { result } = entry;
  const own =
    result?.kind === "withheld"
      ? [entry.sent.question]
      : result?.kind === "conversation"
        ? result.items.filter((item) => item.kind !== "answer").map((item) => item.question)
        : [];
  if (!own.length) return "";
  const before: string[] = [];
  let step = entry.sent.reasked;
  for (let i = entries.indexOf(entry) - 1; i >= 0 && step > 0; i--) {
    const e = entries[i];
    // 중단된 답에는 개인정보가 있을 수 있어 넣지 않는다.
    if (e.result?.kind !== "conversation" || e.sent.reasked >= step) continue;
    step = e.sent.reasked;
    before.unshift(...e.result.items.filter(reasks).map((item) => item.question));
  }
  const lines = [...new Set([...before, ...own])];
  // 문의 상한을 넘으면 처음 질문과 마지막 말을 남기고 가운데부터 뺀다.
  while (lines.length > 1 && length(lines.join("\n")) > 2000)
    lines.splice(lines.length > 2 ? 1 : 0, 1);
  return lines.join("\n");
}
