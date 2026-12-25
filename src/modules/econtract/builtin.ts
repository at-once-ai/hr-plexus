import type { Clause, Content, Field, Kind } from "./content";

// 앱이 제공하는 기본 서식. 합성시험용 초안이며 실제 사용 전 노무사·변호사의 확인이 필요하다.
// 문구를 바꾸면 BUILTIN_REVISION을 올린다. 이미 만든 계약에는 만들 때의 본문이 저장돼 있다.
export const BUILTIN_REVISION = 1;

const field = (name: string, over: Partial<Field> = {}): Field => ({
  name,
  type: "text",
  required: true,
  value: "",
  ...over,
});
const work = (period: Clause): Clause[] => [
  {
    topic: null,
    title: "계약 당사자",
    text: "{회사명}(이하 “회사”)와 {직원 이름}(이하 “직원”)은 다음과 같이 근로계약을 맺고 서로 성실하게 지킨다.",
  },
  period,
  {
    topic: "place",
    title: "근무 장소와 업무",
    text: "① 근무 장소: {근무 장소}\n② 담당 업무: {담당 업무}\n③ 회사는 업무상 필요하면 직원과 협의하여 근무 장소나 업무를 바꿀 수 있다.",
  },
  {
    topic: "hours",
    title: "근로시간과 휴게",
    text: "① 근무일: {근무일}\n② 근무시간: {근무시간}\n③ 휴게시간: {휴게시간}. 직원은 휴게시간을 자유롭게 이용한다.\n④ 연장·야간·휴일근로는 관계 법령에 따라 직원과 합의하여 실시한다.",
  },
  {
    topic: "holiday",
    title: "휴일",
    text: "① 주휴일: {주휴일}\n② 노동절과 관공서의 공휴일은 관계 법령이 정하는 바에 따라 유급휴일로 한다.",
  },
  {
    topic: "leave",
    title: "연차유급휴가",
    text: "회사는 근로기준법이 정하는 바에 따라 연차유급휴가를 준다.",
  },
  {
    topic: "wage",
    title: "임금",
    text: "① 월 임금: {월 임금}(세금과 사회보험료 공제 전)\n② 구성 항목과 계산 방법: {임금 구성과 계산 방법}\n③ 지급일: 매월 {임금 지급일}. 지급일이 휴일이면 그 전날 지급한다.\n④ 지급 방법: 직원 명의의 계좌로 입금한다.",
  },
  {
    topic: null,
    title: "사회보험",
    text: "회사와 직원은 관계 법령에 따라 고용보험, 산재보험, 국민연금, 건강보험에 가입한다.",
  },
  {
    topic: null,
    title: "계약서 교부",
    text: "회사는 이 계약을 맺으면서 계약서를 직원에게 준다.",
  },
  { topic: null, title: "특약", text: "{특약}" },
  {
    topic: null,
    title: "그 밖의 사항",
    text: "이 계약에서 정하지 않은 내용은 근로기준법 등 관계 법령과 회사의 취업규칙에 따른다.",
  },
  {
    topic: null,
    title: "당사자 표시",
    text: "회사: {회사명}\n주소: {회사 주소}\n대표자: {회사 대표자}\n서명자: {회사 서명자 직함} {회사 서명자}\n\n직원: {직원 이름}\n주소: {직원 주소}",
  },
];
const workFields = (period: Field[]): Field[] => [
  ...period,
  field("근무 장소"),
  field("담당 업무", { type: "long" }),
  field("근무일", { value: "월요일부터 금요일까지" }),
  field("근무시간", { value: "09:00부터 18:00까지" }),
  field("휴게시간", { value: "12:00부터 13:00까지" }),
  field("주휴일", { value: "매주 일요일" }),
  field("월 임금", { type: "money" }),
  field("임금 구성과 계산 방법", {
    type: "long",
    hint: "예: 기본급 3,000,000원, 식대 200,000원. 수당은 계산 방법도 적으세요.",
  }),
  field("임금 지급일", { value: "25일" }),
  field("회사 주소"),
  field("회사 대표자"),
  field("직원 주소"),
  field("특약", { type: "long", required: false, hint: "따로 합의한 내용이 있을 때만 적으세요." }),
];
const start = field("계약 시작일", { type: "date" });

export const BUILTIN: Record<Kind, Content> = {
  employment: {
    clauses: work({
      topic: "period",
      title: "근로계약기간",
      text: "{계약 시작일}부터 기간의 정함이 없는 것으로 한다.",
    }),
    fields: workFields([start]),
  },
  "fixed-term": {
    clauses: work({
      topic: "period",
      title: "근로계약기간",
      text: "① {계약 시작일}부터 {계약 종료일}까지로 한다.\n② 계약기간이 끝나면 근로관계는 종료한다. 다만 회사와 직원이 합의하면 계약을 갱신할 수 있다.",
    }),
    fields: workFields([
      start,
      field("계약 종료일", {
        type: "date",
        after: "계약 시작일",
        hint: "갱신을 포함해 2년을 넘으면 기간의 정함이 없는 계약으로 볼 수 있습니다. 예외는 전문가에게 확인하세요.",
      }),
    ]),
  },
};
