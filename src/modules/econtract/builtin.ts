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
const parties = (name: string): Clause => ({
  topic: null,
  title: "당사자 표시",
  text: `회사: {회사명}\n주소: {회사 주소}\n대표자: {회사 대표자}\n서명자: {회사 서명자 직함} {회사 서명자}\n\n${name}: {직원 이름}\n주소: {직원 주소}`,
});
const common = [
  field("회사 주소"),
  field("회사 대표자"),
  field("직원 주소"),
  field("특약", { type: "long", required: false, hint: "따로 합의한 내용이 있을 때만 적으세요." }),
];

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
  salary: {
    clauses: [
      {
        topic: null,
        title: "계약 당사자",
        text: "{회사명}(이하 “회사”)와 {직원 이름}(이하 “직원”, 사번 {사번}, 소속 {소속})은 연봉과 지급 방법을 다음과 같이 정한다.",
      },
      {
        topic: "applied",
        title: "적용 기간",
        text: "① 이 계약의 연봉은 {적용 시작일}부터 {적용 종료일}까지 적용한다.\n② 적용 기간이 끝난 뒤 새 연봉계약을 맺을 때까지는 이 계약의 연봉을 그대로 지급한다.",
      },
      {
        topic: "salary",
        title: "연봉과 지급",
        text: "① 연봉 총액: {연봉 총액}(세금과 사회보험료 공제 전)\n② 구성 항목과 계산 방법: {연봉 구성과 계산 방법}\n③ 연봉은 {나누어 지급하는 횟수}에 나누어 매월 {임금 지급일}에 직원 명의의 계좌로 입금한다. 지급일이 휴일이면 그 전날 지급한다.",
      },
      {
        topic: null,
        title: "퇴직급여와 추가 수당",
        text: "① 연봉 총액에는 퇴직급여가 들어 있지 않으며, 퇴직급여는 관계 법령에 따라 따로 지급한다.\n② 구성 항목에 적지 않은 연장·야간·휴일근로수당과, 적어 둔 시간을 넘는 근로의 수당은 관계 법령에 따라 따로 계산해 지급한다.",
      },
      {
        topic: null,
        title: "기간 중의 변동",
        text: "적용 기간 중에 입사, 퇴사, 휴직하거나 직위가 바뀌면 근무한 기간에 따라 계산하거나 회사와 직원이 합의하여 조정한다. 다만 휴가·휴업 등으로 관계 법령에 따라 지급해야 하는 임금은 줄이지 않는다.",
      },
      {
        topic: null,
        title: "비밀 유지",
        text: "회사와 직원은 업무에 필요한 사람 외에는 이 계약의 연봉을 알리지 않도록 주의한다. 다만 법령에 따른 신고와 상담은 제한하지 않는다.",
      },
      { topic: null, title: "특약", text: "{특약}" },
      {
        topic: null,
        title: "그 밖의 사항",
        text: "이 계약에서 정하지 않은 근로조건은 근로계약서, 취업규칙, 근로기준법 등 관계 법령에 따른다.",
      },
      parties("직원"),
    ],
    fields: [
      field("적용 시작일", { type: "date" }),
      field("적용 종료일", { type: "date", after: "적용 시작일" }),
      field("연봉 총액", { type: "money" }),
      field("연봉 구성과 계산 방법", {
        type: "long",
        hint: "예: 기본급 월 3,500,000원, 식대 월 200,000원. 수당은 시간과 계산 방법도 적으세요.",
      }),
      field("나누어 지급하는 횟수", { value: "12회" }),
      field("임금 지급일", { value: "25일" }),
      ...common,
    ],
  },
  executive: {
    clauses: [
      {
        topic: null,
        title: "계약 당사자",
        text: "{회사명}(이하 “회사”)는 {직원 이름}(이하 “임원”)을 임원으로 임용하고, 임원은 이를 받아들여 다음과 같이 계약을 맺는다.",
      },
      {
        topic: "office",
        title: "직위와 위임 업무",
        text: "① 직위: {직위}\n② 등기 여부: {등기 여부}\n③ 위임 업무: {위임 업무}\n④ 임원은 관계 법령, 정관, 주주총회와 이사회의 결의에 따라 선량한 관리자의 주의로 업무를 처리한다.",
      },
      {
        topic: "term",
        title: "임기",
        text: "① 임기는 {임기 시작일}부터 {임기 종료일}까지로 한다.\n② 회사가 관계 법령과 정관에 따른 절차를 거쳐 다시 선임하면 새로 계약을 맺는다.",
      },
      {
        topic: "pay",
        title: "보수",
        text: "① 연간 보수: {연간 보수}(세금 공제 전)\n② 구성과 지급 방법: {보수 구성과 지급 방법}\n③ 등기 임원의 보수는 정관이나 주주총회의 결의로 정한 범위에서 지급한다.",
      },
      {
        topic: "severance",
        title: "퇴직금",
        text: "임원의 퇴직금은 {퇴직금 기준}에 따른다.",
      },
      {
        topic: null,
        title: "비밀 유지",
        text: "임원은 재임 중에는 물론 퇴임한 뒤에도 업무로 알게 된 회사의 영업비밀을 다른 사람에게 알리거나 회사 업무 외의 목적으로 쓰지 않는다.",
      },
      {
        topic: "conflict",
        title: "겸직과 경업",
        text: "① 임원은 재임 중 관계 법령과 정관에 따른 승인 없이 회사와 경쟁하는 사업을 하거나 다른 회사의 임직원을 겸하지 않는다.\n② 승인받은 겸직: {승인받은 겸직}",
      },
      {
        topic: "removal",
        title: "해임과 사임",
        text: "① 회사는 관계 법령과 정관에 따른 절차를 거쳐 임원을 해임할 수 있다.\n② 임원이 사임하려면 {사임 통지 기간} 전에 회사에 서면으로 알리고 업무를 인계한다.",
      },
      { topic: null, title: "특약", text: "{특약}" },
      {
        topic: null,
        title: "그 밖의 사항",
        text: "이 계약에서 정하지 않은 내용은 상법 등 관계 법령, 정관, 회사의 임원 관련 규정에 따른다. 임원이 실제로 근로자에 해당하면 근로기준법 등 관계 법령을 우선한다.",
      },
      parties("임원"),
    ],
    fields: [
      field("직위", { hint: "예: 사내이사, 전무" }),
      field("등기 여부", { type: "choice", options: ["등기 임원", "미등기 임원"] }),
      field("위임 업무", {
        type: "long",
        hint: "임원이라도 실제로 지휘를 받아 일하면 근로자로 볼 수 있습니다. 전문가에게 확인하세요.",
      }),
      field("임기 시작일", { type: "date" }),
      field("임기 종료일", {
        type: "date",
        after: "임기 시작일",
        hint: "등기 이사의 임기는 상법상 3년을 넘을 수 없습니다. 예외는 전문가에게 확인하세요.",
      }),
      field("연간 보수", { type: "money" }),
      field("보수 구성과 지급 방법", {
        type: "long",
        hint: "예: 기본 보수를 12개월로 나누어 매월 25일 지급. 성과급은 기준도 적으세요.",
      }),
      field("퇴직금 기준", {
        value: "정관과 주주총회에서 정한 임원 퇴직금 규정",
        hint: "규정이 없으면 지급 여부와 계산 방법을 직접 적으세요.",
      }),
      field("승인받은 겸직", { value: "없음" }),
      field("사임 통지 기간", { value: "30일" }),
      ...common,
    ],
  },
};
