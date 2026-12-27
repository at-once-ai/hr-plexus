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

// 외부인과 맺는 계약의 공통 조항과 칸
const outside = {
  parties: {
    topic: null,
    title: "당사자 표시",
    text: "회사: {회사명}\n주소: {회사 주소}\n대표자: {회사 대표자}\n서명자: {회사 서명자 직함} {회사 서명자}\n\n상대방: {상대방}({상대방 구분})\n주소: {상대방 주소}\n서명자: {상대방 서명자}",
  },
  term: {
    topic: "engagement",
    title: "계약 기간",
    text: "계약 기간은 {계약 시작일}부터 {계약 종료일}까지로 하며, 회사와 상대방이 서면으로 합의하면 바꿀 수 있다.",
  },
  fee: (name: string): Clause => ({
    topic: "fee",
    title: "대금과 지급",
    text: `① ${name}: {계약 대금}({부가가치세})\n② 지급 조건과 방법: {대금 지급 조건}\n③ 회사는 관계 법령에 따라 원천징수할 세금이 있으면 빼고 지급하고 그 내역을 알린다.`,
  }),
  secrecy: {
    topic: null,
    title: "비밀 유지",
    text: "회사와 상대방은 이 계약으로 알게 된 상대의 영업비밀과 개인정보를 계약의 목적 외에 쓰거나 다른 사람에게 알리지 않는다. 이 의무는 계약이 끝난 뒤에도 {비밀 유지 기간} 동안 이어진다. 다만 법령에 따라 알려야 하는 경우는 제외한다.",
  },
  damages: {
    topic: null,
    title: "손해배상",
    text: "회사나 상대방이 고의나 과실로 이 계약을 어겨 상대에게 손해를 끼치면 그 손해를 배상한다. 천재지변처럼 책임질 수 없는 사유로 생긴 손해는 제외한다.",
  },
  termination: {
    topic: "termination",
    title: "해지",
    text: "① 회사나 상대방이 계약을 어기면 {시정 기간} 안에 고칠 것을 서면으로 요구하고, 그 안에 고치지 않으면 계약을 해지할 수 있다.\n② 계약이 중간에 끝나면 그때까지 완료해 회사가 확인한 업무의 대금을 정산한다.",
  },
  other: {
    topic: null,
    title: "그 밖의 사항",
    text: "이 계약에서 정하지 않은 내용은 민법 등 관계 법령에 따르고, 다툼이 생기면 먼저 협의하여 해결한다.",
  },
  special: { topic: null, title: "특약", text: "{특약}" },
} satisfies Record<string, Clause | ((name: string) => Clause)>;
const outsideFields = (hint: string): Field[] => [
  start,
  field("계약 종료일", { type: "date", after: "계약 시작일" }),
  field("계약 대금", { type: "money" }),
  field("부가가치세", {
    type: "choice",
    options: ["부가가치세 별도", "부가가치세 포함", "해당 없음"],
  }),
  field("대금 지급 조건", { type: "long", hint }),
  field("검수 기간", { value: "결과물을 받은 날부터 7일" }),
  field("비밀 유지 기간", { value: "2년" }),
  field("시정 기간", { value: "14일" }),
  field("회사 주소"),
  field("회사 대표자"),
  field("상대방 주소"),
  field("특약", { type: "long", required: false, hint: "따로 합의한 내용이 있을 때만 적으세요." }),
];

// 용역계약서는 HR 계약과 업무 계약이 같은 기본 본문에서 시작한다.
const OUTSOURCING: Content = {
  clauses: [
    {
      topic: null,
      title: "계약의 목적",
      text: "{회사명}(이하 “회사”)는 {상대방}(이하 “상대방”)에게 아래 용역을 맡기고, 상대방은 이를 성실하게 수행하기로 한다.",
    },
    {
      topic: "scope",
      title: "용역 범위",
      text: "① 용역 내용: {용역 내용}\n② 결과물과 제출 시기: {결과물과 제출 시기}\n③ 범위를 바꾸려면 내용, 대금, 기간을 서면으로 합의한다.",
    },
    outside.term,
    outside.fee("용역 대금"),
    {
      topic: "inspection",
      title: "검사",
      text: "① 회사는 {검수 기간} 안에 용역 결과가 계약과 맞는지 검사해 서면으로 알린다. 그 안에 알리지 않으면 합격한 것으로 본다.\n② 계약과 다른 부분은 상대방이 추가 대금 없이 보완하고 다시 검사받는다.",
    },
    {
      topic: "subcontract",
      title: "재위탁",
      text: "① 재위탁: {재위탁 조건}\n② 재위탁하더라도 상대방은 회사에 대한 책임을 진다.",
    },
    {
      topic: null,
      title: "결과물의 권리",
      text: "용역 결과물의 권리는 회사가 대금을 모두 지급한 때에 회사에 넘어간다. 상대방이 전부터 가지고 있던 자료와 기술의 권리는 상대방에게 있다.",
    },
    { ...outside.secrecy, topic: "secrecy" },
    { ...outside.damages, topic: "damages" },
    outside.termination,
    outside.special,
    outside.other,
    outside.parties,
  ],
  fields: [
    field("용역 내용", { type: "long" }),
    field("결과물과 제출 시기", { type: "long" }),
    field("재위탁 조건", { value: "회사의 서면 동의를 받은 경우에만 할 수 있음" }),
    ...outsideFields(
      "예: 검사 합격 후 청구서를 받은 날부터 30일 안에 입금. 하도급법 대상이면 지급 기한이 법으로 정해져 있으니 전문가에게 확인하세요.",
    ),
  ],
};

export const BUILTIN: Record<Kind, Content> = {
  // 올린 PDF에는 본문이 없다.
  "business-upload": { clauses: [], fields: [] },
  freelance: {
    clauses: [
      {
        topic: null,
        title: "계약의 목적",
        text: "{회사명}(이하 “회사”)는 {상대방}(이하 “상대방”)에게 아래 업무를 맡기고, 상대방은 독립된 사업자로서 이를 완성하기로 한다.",
      },
      {
        topic: "work",
        title: "위탁 업무",
        text: "① 업무 내용: {위탁 업무}\n② 상대방은 업무의 방법, 시간, 장소를 스스로 정한다. 회사는 결과물에 필요한 사항만 요청한다.\n③ 상대방은 이 계약에 지장이 없는 범위에서 다른 회사의 일을 할 수 있다.",
      },
      {
        topic: "delivery",
        title: "결과물과 납기",
        text: "① 결과물: {결과물}\n② 납기: {납기}\n③ 회사가 필요한 자료를 늦게 주면 그 기간만큼 납기를 늦춘다.",
      },
      outside.term,
      outside.fee("위탁 대금"),
      {
        topic: "inspection",
        title: "검수와 수정",
        text: "① 회사는 {검수 기간} 안에 결과물이 계약과 맞는지 확인해 알린다. 그 안에 알리지 않으면 확인한 것으로 본다.\n② 계약과 다른 부분은 상대방이 추가 대금 없이 고친다. 무상 수정 횟수: {무상 수정 횟수}\n③ 처음 정한 범위를 넘는 추가 작업은 대금과 납기를 따로 합의한다.",
      },
      {
        topic: "rights",
        title: "결과물의 권리",
        text: "① 결과물의 저작재산권 등 권리: {권리 귀속}\n② 상대방은 결과물이 다른 사람의 권리를 침해하지 않도록 한다.\n③ 상대방이 전부터 가지고 있던 자료의 권리는 상대방에게 있으며, 회사는 결과물을 쓰는 데 필요한 범위에서 쓸 수 있다.",
      },
      outside.secrecy,
      outside.damages,
      outside.termination,
      outside.special,
      {
        ...outside.other,
        text: "이 계약에서 정하지 않은 내용은 민법, 저작권법 등 관계 법령에 따르고, 다툼이 생기면 먼저 협의하여 해결한다. 상대방이 실제로 근로자에 해당하면 근로기준법 등 관계 법령을 우선한다.",
      },
      outside.parties,
    ],
    fields: [
      field("위탁 업무", {
        type: "long",
        hint: "출퇴근 시간을 정하거나 지휘·감독하면 근로자로 볼 수 있습니다. 전문가에게 확인하세요.",
      }),
      field("결과물", { type: "long" }),
      field("납기", { hint: "예: 2027-03-31, 또는 단계별 날짜" }),
      field("무상 수정 횟수", { value: "2회" }),
      field("권리 귀속", {
        type: "choice",
        options: ["대금을 모두 지급하면 회사에 넘어감", "상대방에게 있고 회사는 사용할 수 있음"],
      }),
      ...outsideFields("예: 결과물을 확인한 날부터 14일 안에 상대방 명의의 계좌로 입금"),
    ],
  },
  service: OUTSOURCING,
  "business-outsourcing": OUTSOURCING,
  "business-service": {
    clauses: [
      {
        topic: null,
        title: "계약의 목적",
        text: "{회사명}(이하 “회사”)와 {상대방}(이하 “상대방”)은 {서비스 이름}(이하 “서비스”)을 제공하고 이용하는 조건을 다음과 같이 정한다. 서비스를 제공하는 쪽은 {제공하는 쪽}이며 이하 “제공자”라 하고, 다른 한쪽을 “이용자”라 한다.",
      },
      {
        topic: "offering",
        title: "서비스 내용",
        text: "① 제공 내용: {서비스 내용}\n② 이용 범위: {이용 범위}\n③ 내용이나 범위를 바꾸려면 대금과 기간을 함께 서면으로 합의한다.",
      },
      outside.term,
      {
        topic: "fee",
        title: "이용 대금",
        text: "① 이용 대금: {계약 대금}({부가가치세})\n② 지급 조건과 방법: {대금 지급 조건}\n③ 이용자가 대금을 늦게 내면 제공자는 {시정 기간} 전에 알린 뒤 서비스를 멈출 수 있다.",
      },
      {
        topic: "support",
        title: "장애와 지원",
        text: "① 제공자는 서비스를 안정적으로 제공하고, 미리 정한 점검은 이용자에게 먼저 알린다.\n② 장애 대응과 지원: {장애 대응과 지원}\n③ 제공자의 잘못으로 서비스를 이용하지 못한 기간의 대금은 받지 않거나 돌려준다.",
      },
      {
        topic: "data",
        title: "자료와 개인정보",
        text: "① 이용자가 서비스에 넣은 자료의 권리는 이용자에게 있으며, 제공자는 서비스를 제공하는 데 필요한 범위에서만 쓴다.\n② 개인정보 처리 여부: {개인정보 처리 여부}\n③ 개인정보 처리를 맡기는 경우에는 관계 법령에 따른 위탁 계약을 따로 맺는다.",
      },
      outside.secrecy,
      outside.damages,
      {
        ...outside.termination,
        text: "① 회사나 상대방이 계약을 어기면 {시정 기간} 안에 고칠 것을 서면으로 요구하고, 그 안에 고치지 않으면 계약을 해지할 수 있다.\n② 계약이 끝나면 쓰지 않은 기간의 대금을 정산하고, 제공자는 이용자가 자료를 옮길 수 있도록 {자료 이전 기간} 동안 돕는다.",
      },
      outside.special,
      outside.other,
      outside.parties,
    ],
    fields: [
      field("서비스 이름"),
      field("제공하는 쪽", { type: "choice", options: ["회사", "상대방"] }),
      field("서비스 내용", { type: "long" }),
      field("이용 범위", { hint: "예: 사용자 50명, 동시 접속 20명" }),
      field("장애 대응과 지원", {
        type: "long",
        hint: "예: 평일 09시~18시 접수, 4시간 안에 첫 답변",
      }),
      field("개인정보 처리 여부", {
        type: "choice",
        options: ["제공자가 개인정보를 처리하지 않음", "제공자에게 개인정보 처리를 맡김"],
      }),
      field("자료 이전 기간", { value: "30일" }),
      ...outsideFields("예: 매월 말일까지 청구하고 다음 달 25일까지 입금").filter(
        (f) => f.name !== "검수 기간",
      ),
    ],
  },
  "business-nda": {
    clauses: [
      {
        topic: null,
        title: "계약의 목적",
        text: "{회사명}(이하 “회사”)와 {상대방}(이하 “상대방”)은 {협의 목적}(이하 “목적”)을 위해 주고받는 비밀정보를 지키기로 한다.",
      },
      {
        topic: "confidential",
        title: "비밀정보의 범위와 목적",
        text: "① 비밀정보는 문서, 파일, 말 등 형태와 관계없이 한쪽이 목적을 위해 알려 준 기술·영업 정보를 말한다. 특히 다음을 포함한다: {비밀정보 예시}\n② 이미 공개된 정보, 받기 전부터 알고 있던 정보, 스스로 개발한 정보, 권리가 있는 다른 사람에게서 정당하게 받은 정보는 제외한다.",
      },
      {
        topic: "duty",
        title: "비밀 유지 의무",
        text: "① 회사와 상대방은 상대의 비밀정보를 목적에만 쓰고, 목적에 필요한 임직원과 자문인에게만 알리며, 그들도 같은 의무를 지키게 한다.\n② 법령이나 법원의 명령에 따라 알려야 하면 가능한 범위에서 상대에게 먼저 알린다.\n③ 비밀정보를 주는 것이 특허나 저작권 등의 권리를 넘기거나 사용을 허락하는 것은 아니다.",
      },
      {
        topic: "engagement",
        title: "계약 기간",
        text: "① 계약 기간은 {계약 시작일}부터 {계약 종료일}까지로 한다.\n② 비밀 유지 의무는 계약이 끝난 뒤에도 {비밀 유지 기간} 동안 이어진다.",
      },
      {
        topic: "returning",
        title: "자료의 반환과 폐기",
        text: "계약이 끝나거나 상대가 요구하면 {반환 기간} 안에 비밀정보가 담긴 자료를 돌려주거나 없애고 그 사실을 알린다. 법령에 따라 보관해야 하는 자료는 제외한다.",
      },
      outside.damages,
      outside.special,
      outside.other,
      outside.parties,
    ],
    fields: [
      field("협의 목적", { hint: "예: 공동 사업 검토" }),
      field("비밀정보 예시", {
        type: "long",
        value: "사업 계획, 가격, 고객 정보, 설계와 소스 코드",
      }),
      field("반환 기간", { value: "10일" }),
      start,
      field("계약 종료일", { type: "date", after: "계약 시작일" }),
      field("비밀 유지 기간", { value: "2년" }),
      field("회사 주소"),
      field("회사 대표자"),
      field("상대방 주소"),
      field("특약", {
        type: "long",
        required: false,
        hint: "따로 합의한 내용이 있을 때만 적으세요.",
      }),
    ],
  },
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
