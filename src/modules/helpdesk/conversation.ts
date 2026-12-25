import {
  type HoldReason,
  policyReason,
  rankEvidence,
  type Source,
  searchTerms,
  unsafeSource,
} from "./answer-policy";
import { HelpdeskError, idOf, plainText } from "./fields";

// 대화 판정(PRD 14.12-16). 규칙으로만 동작하며 저장소와 모델을 쓰지 않는다.
export const CONVERSATION_LIMITS = {
  previous: 3,
  previousChars: 4000,
  issues: 3,
  options: 5,
  // 한 질문에 되물을 수 있는 횟수와, 그래도 못 찾았을 때 보여 줄 조항 이름 수
  reasks: 2,
  listed: 20,
  // 앞 주제를 찾을 때 거슬러 올라갈 용건 수. 잘게 나눈 이전 질문으로 검색을 늘리지 못하게 한다.
  earlier: 6,
};

export type Turn = {
  question: string;
  previous: string[];
  // 되묻기에서 직원이 고른 조항. 위조될 수 있으므로 현재 후보 안에 있을 때만 쓴다.
  choice: string | null;
  // 이 질문에 앞서 되물은 횟수. 거짓으로 보내도 안내 방식만 달라지고 볼 수 있는 조항과 과금은 같다.
  reasked: number;
};
export type IssuePlan = {
  question: string;
  // 이어지는 질문이면 앞 주제를 붙인 문장이다.
  resolved: string;
  // 이어받은 앞 질문. 실제 AI에는 새 질문과 나눠 보내 앞 질문까지 답하려 하지 않게 한다.
  context?: string;
  // rephrase는 다른 말로 다시 묻기, list는 두 번 되물어도 못 찾았을 때의 조항 이름 목록이다.
  status: "answer" | "clarify" | "evidence" | "rephrase" | "list" | "withheld";
  reason: HoldReason | null;
  sources: Source[];
};
const inputError = () => new HelpdeskError("INPUT", "대화 입력을 확인하세요.");

export function turnOf(value: {
  question: unknown;
  previous: unknown;
  choice: unknown;
  reasked: unknown;
}): Turn {
  const question = plainText(value.question, 2000, true);
  if (!Array.isArray(value.previous) || value.previous.length > CONVERSATION_LIMITS.previous)
    throw inputError();
  const previous = value.previous.map((v) => plainText(v, 2000, true));
  if (
    previous.reduce((n, v) => n + Array.from(v).length, 0) > CONVERSATION_LIMITS.previousChars ||
    !Number.isInteger(value.reasked) ||
    (value.reasked as number) < 0 ||
    (value.reasked as number) > CONVERSATION_LIMITS.reasks
  )
    throw inputError();
  return {
    question,
    previous,
    choice: value.choice === null ? null : idOf(value.choice),
    reasked: value.reasked as number,
  };
}

// 개인정보와 악성 지시는 용건 하나가 아니라 대화 전체를 멈춘다.
type Stop = "personal_data" | "unsafe_instruction";
const isStop = (reason: HoldReason | null): reason is Stop =>
  reason === "personal_data" || reason === "unsafe_instruction";
// 여러 질문에 나눠 적은 번호나 지시도 이어 붙여 본다.
export function blockedReason(turn: Turn): Stop | null {
  const all = [...turn.previous, turn.question];
  for (const text of [...all, all.join(" "), all.join("")]) {
    const reason = policyReason(text);
    if (isStop(reason)) return reason;
  }
  return null;
}

const GREETING =
  /^(안녕하세요|안녕)[\s,.!~]+|[\s,.!~]+(감사합니다|고맙습니다|수고하세요|수고하십니다)[\s.!~]*$/g;
const FOLLOW =
  /^(그럼|그러면|그렇다면|그건|그거|그게|그것은|그것|이건|이거|이것은|이것|거기는|거기|그때는|그때|방금|아까)(?=[\s,.!]|$)[\s,.!]*/;
// 어느 규정에나 나오는 말이다. 이것만으로는 무엇에 대한 질문인지 알 수 없다.
const GENERIC =
  /^(신청|한도|기한|기간|방법|대상|절차|서류|금액|조건|지급|승인|지원|사용|마감|횟수|자격|언제까지|얼마)+$/;

// 물음표, 묻거나 부탁하는 문장의 끝, 이음말에서만 나눈다. "~다."로 끝나는 설명과 줄바꿈은 뒤의
// 질문에 붙여 둔다. 떼어 내면 주제를 잃은 질문이 다른 규정과 맞을 수 있다.
export function issuesOf(question: string): string[] {
  const parts = question
    .replace(/\s+/g, " ")
    .trim()
    .replace(GREETING, "")
    .split(/[?？]+|(?<=나요|가요|까요|니까|은요|는요|주세요|줘)[.。!]+(?:\s|$)|\s(?:그리고|또한)\s/)
    .map((part) => part.trim().replace(/^(그리고|또한|또)[\s,]+/, ""))
    .filter((part) => searchTerms(part).length > 0);
  const unique = [...new Set(parts)];
  return unique.length ? unique : [question];
}

// 묻거나 설명하는 말투. 규정에 없는 것이 당연하므로 모르는 주제로 보지 않는다.
const ASKING =
  /(나요|가요|까요|니까|니다|세요|어요|아요|해요|예요|이에요|줘|는지|인지)$|^(언제|얼마|어떻게|어디|누가|누구|무엇|뭐|몇|왜)/;

const rank = (text: string, among: Source[]) => rankEvidence(text, among);
const found = (text: string, among: Source[]) => rank(text, among).map((v) => v.source);
const hits = new WeakMap<Source[], Map<string, boolean>>();
function appears(term: string, sources: Source[]) {
  const seen = hits.get(sources) ?? new Map<string, boolean>();
  hits.set(sources, seen);
  const saved = seen.get(term) ?? rank(term, sources).length > 0;
  seen.set(term, saved);
  return saved;
}
// 일반적인 말과 묻는 말투를 뺀, 무엇에 대한 질문인지 정하는 단어.
const topicWords = (text: string) =>
  searchTerms(text).filter((term) => !GENERIC.test(term) && !ASKING.test(term));
const covers = (source: Source, words: string[]) =>
  words.every((term) => rank(term, [source]).length > 0);
// 어느 조항에도 없는 단어를 무시하고 나머지로 답하면 "기숙사 신청"에 교육비 신청을 답하게 된다.
const hasUnknown = (text: string, sources: Source[]) =>
  topicWords(text).some((term) => !appears(term, sources));
// 주제어가 하나도 없으면 앞 주제 없이는 뜻이 통하지 않는다. 규정 글자와 우연히 맞는지는 보지 않는다.
const lacksTopic = (text: string) => topicWords(text).length === 0;

// 이어진 두 글자의 묶음. 한 요청에서 용건마다 다시 만들지 않도록 조항과 함께 둔다.
const pairsOf = (value: string) => {
  const chars = Array.from(value.normalize("NFKC").toLowerCase().replace(/\s+/g, ""));
  return new Set(chars.slice(1).map((c, i) => chars[i] + c));
};
const sourcePairs = new WeakMap<Source, { name: Set<string>; body: Set<string> }>();
// 질문과 글자가 비슷한 순서로 조항을 늘어놓는다. 관련 있다는 판정이 아니라 고르기 쉽게 하는 순서다.
function similar(text: string[], sources: Source[]) {
  const asked = [...new Set(text.flatMap(searchTerms).flatMap((term) => [...pairsOf(term)]))];
  return sources
    .filter((source) => !unsafeSource(source))
    .map((source) => {
      const saved = sourcePairs.get(source) ?? {
        name: pairsOf(`${source.title} ${source.name}`),
        body: pairsOf(source.body),
      };
      sourcePairs.set(source, saved);
      const score = asked.reduce(
        (sum, pair) => sum + (saved.name.has(pair) ? 3 : 0) + (saved.body.has(pair) ? 1 : 0),
        0,
      );
      return { source, score };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.source.title.localeCompare(b.source.title) ||
        a.source.clauseId.localeCompare(b.source.clauseId),
    )
    .slice(0, CONVERSATION_LIMITS.listed)
    .map((item) => item.source);
}
// 맞는 조항을 찾지 못했다. 두 번까지 다시 묻고, 그래도 못 찾으면 조항 이름을 보여 준다.
function missing(
  issue: string,
  resolved: string,
  reason: "no_evidence" | "needs_topic",
  turn: Turn,
  sources: Source[],
): IssuePlan {
  const plan = (status: IssuePlan["status"], why: HoldReason, found: Source[] = []) => ({
    question: issue,
    resolved,
    status,
    reason: why,
    sources: found,
  });
  const last = turn.reasked >= CONVERSATION_LIMITS.reasks;
  if (turn.choice) {
    // 목록을 보여 준 뒤에만 고를 수 있다. 직원이 지금 볼 수 있는 조항이면 순서와 관계없이 받는다.
    const chosen = sources.find((s) => s.clauseId === turn.choice);
    if (!last || !chosen || unsafeSource(chosen)) return plan("withheld", "choice_changed");
    return { ...plan("answer", reason, [chosen]), reason: null };
  }
  // 볼 수 있는 규정이 없으면 다시 물어도 찾을 수 없다.
  if (!sources.length) return plan("withheld", reason);
  if (!last) return plan("rephrase", reason);
  const listed = similar([...turn.previous.slice(-CONVERSATION_LIMITS.reasks), issue], sources);
  return listed.length ? plan("list", reason, listed) : plan("withheld", reason);
}

function decide(issue: string, resolved: string, candidates: Source[], turn: Turn, sure = true) {
  const plan = (
    status: IssuePlan["status"],
    reason: HoldReason | null,
    sources: Source[],
  ): IssuePlan => ({ question: issue, resolved, status, reason, sources });
  if (candidates.some(unsafeSource)) return plan("withheld", "unsafe_instruction", []);
  const options = candidates.slice(0, CONVERSATION_LIMITS.options);
  if (turn.choice) {
    const chosen = options.find((s) => s.clauseId === turn.choice);
    return chosen ? plan("answer", null, [chosen]) : plan("withheld", "choice_changed", []);
  }
  const single = new Set(candidates.map((s) => s.body)).size === 1;
  if (sure && single && candidates.length <= CONVERSATION_LIMITS.options)
    return plan("answer", null, candidates);
  // 고를 것이 하나뿐이면 되묻지 않고 원문을 보여 준다.
  return plan(
    turn.reasked >= CONVERSATION_LIMITS.reasks || options.length < 2 ? "evidence" : "clarify",
    "conflicting_evidence",
    options,
  );
}

function planIssue(issue: string, earlier: string[], turn: Turn, sources: Source[]) {
  const { plan, anchor } = resolveIssue(issue, earlier, turn, sources);
  return typeof plan === "string" || !anchor ? plan : { ...plan, context: anchor };
}
function resolveIssue(
  issue: string,
  earlier: string[],
  turn: Turn,
  sources: Source[],
): { plan: IssuePlan | Stop; anchor?: string } {
  // 되묻기에는 "교육비요"처럼 답하기 쉽다. 그대로 찾아 없을 때만 말끝을 떼고 찾는다.
  const plain = turn.reasked ? issue.replace(/^(.{2,}?)(?:이요|요)$/, "$1") : issue;
  const said = !found(issue, sources).length && found(plain, sources).length ? plain : issue;
  const rest = said.replace(FOLLOW, "").trim();
  const marked = rest !== said;
  // 바로 앞에서 거슬러 올라가 홀로 뜻이 통하는 질문을 앞 주제로 삼는다.
  const vague = lacksTopic(rest);
  const needs = marked || vague;
  // "그럼 식대는요?"처럼 이음말 뒤에 새 주제가 있으면 그 주제로 바뀐 것이다. "그럼 신청은요?"는 건너뛴다.
  const alone = earlier.flatMap((text) => {
    const spoken = text.replace(FOLLOW, "").trim();
    return spoken === text || !lacksTopic(spoken) ? [spoken] : [];
  });
  const clear = needs ? alone.findLast((text) => !lacksTopic(text)) : undefined;
  // 앞 질문도 "지원 알려줘"처럼 일반적인 말뿐이면 후보를 보여 줄 때만 쓰고 답은 확정하지 않는다.
  const anchor = clear ?? (needs ? alone.at(-1) : undefined);
  const resolved = anchor ? `${anchor} ${rest}`.trim() : rest || said;
  const reason = policyReason(resolved);
  if (isStop(reason)) return { plan: reason };
  const held = (why: HoldReason): IssuePlan => ({
    question: issue,
    resolved,
    status: "withheld",
    reason: why,
    sources: [],
  });
  if (reason) return { plan: held(reason) };
  const asked = searchTerms(rest).length > 0;
  const known = !hasUnknown(rest, sources);
  if (!anchor) {
    if (!asked) return { plan: missing(issue, resolved, "needs_topic", turn, sources) };
    const candidates = found(rest, sources);
    return {
      plan: candidates.length
        ? decide(issue, resolved, candidates, turn, known && !vague)
        : missing(issue, resolved, "no_evidence", turn, sources),
    };
  }

  const words = searchTerms(anchor).filter((term) => !clear || !GENERIC.test(term));
  const topic = rank(words.join(" "), sources);
  const own = asked ? found(rest, sources) : [];
  // "그럼 식대는요?"처럼 조항 이름을 그대로 대면 주제를 바꾼 것으로 본다.
  const names = topicWords(rest);
  const renamed = own.filter((s) => names.includes(s.name.replace(/\s+/g, "").toLowerCase()));
  if (marked && known && renamed.length && renamed.length === own.length)
    return { plan: decide(issue, resolved, renamed, turn), anchor };
  // 단어 하나만 겹치는 조항은 앞 주제로 보지 않는다. 가장 잘 맞는 조항이 한 규정에 모일 때만
  // 답을 확정하고, 나머지는 함께 보여 주며 직원이 고르게 한다.
  const best = topic.filter((v) => v.score === topic[0].score).map((v) => v.source);
  const oneRule = new Set(best.map((s) => s.documentId)).size === 1;
  // "휴가 신청"에서 "신청"만 맞는 교육비 조항을 고르지 않도록 주제어를 모두 담은 조항만 남긴다.
  const both = (asked ? found(rest, best) : best).filter((s) => covers(s, names));
  // 앞 질문의 주제어가 둘 이상이면 모두 담은 조항일 때만 확정한다.
  const certain =
    clear &&
    known &&
    !hasUnknown(clear, sources) &&
    both.every((s) => covers(s, topicWords(clear)));
  if (certain && oneRule && both.length && !turn.choice) {
    const plan = decide(issue, resolved, both, turn);
    if (plan.status === "answer") return { plan, anchor };
  }
  const options = [...both, ...best, ...own, ...topic.map((v) => v.source)];
  const unique = [...new Map(options.map((s) => [s.clauseId, s])).values()];
  return {
    plan: unique.length
      ? decide(issue, resolved, unique, turn, false)
      : missing(issue, resolved, "no_evidence", turn, sources),
    anchor,
  };
}

export function planTurn(turn: Turn, sources: Source[]): IssuePlan[] | HoldReason {
  const issues = issuesOf(turn.question);
  if (issues.length > CONVERSATION_LIMITS.issues) return "too_many_issues";
  if (turn.choice && issues.length !== 1) throw inputError();
  const earlier = turn.previous.flatMap(issuesOf);
  const plans: IssuePlan[] = [];
  for (const [i, issue] of issues.entries()) {
    const before = [...earlier, ...issues.slice(0, i)].slice(-CONVERSATION_LIMITS.earlier);
    const plan = planIssue(issue, before, turn, sources);
    if (typeof plan === "string") return plan;
    plans.push(plan);
  }
  // 목록이 여럿이면 같은 조항이 되풀이된다. 한 번에 보여 주는 수를 합쳐서 제한한다.
  const lists = plans.filter((plan) => plan.status === "list").length;
  return plans.map((plan) =>
    plan.status === "list"
      ? { ...plan, sources: plan.sources.slice(0, Math.floor(CONVERSATION_LIMITS.listed / lists)) }
      : plan,
  );
}
// 전달 직전에 같은 판정과 같은 근거인지 비교한다. 새 판은 조항 ID가 달라진다.
export const planSignature = (plan: IssuePlan[] | HoldReason) =>
  JSON.stringify(
    Array.isArray(plan)
      ? plan.map((p) => [p.resolved, p.status, p.reason, p.sources.map((s) => s.clauseId)])
      : plan,
  );
