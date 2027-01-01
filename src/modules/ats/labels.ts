// 채용 화면과 서버가 함께 쓰는 이름표. 서버 전용 코드를 넣지 않는다.
export type PostingStatus = "draft" | "published" | "closed" | "ended";
export const POSTING_STATUS: Record<PostingStatus, { label: string; badge: string }> = {
  draft: { label: "작성 중", badge: "badge info" },
  published: { label: "게시", badge: "badge success" },
  closed: { label: "마감", badge: "badge warning" },
  ended: { label: "종료", badge: "badge" },
};

export type EmploymentType = "regular" | "contract" | "part_time" | "intern";
export const EMPLOYMENT_TYPES: Record<EmploymentType, string> = {
  regular: "정규직",
  contract: "계약직",
  part_time: "시간제",
  intern: "인턴",
};

export type FieldUse = "off" | "optional" | "required";
export const FIELD_USES: Record<FieldUse, string> = {
  off: "받지 않음",
  optional: "선택",
  required: "필수",
};

// 공고마다 고르는 지원서 항목(R7). 이름·이메일·휴대폰은 항상 필수라 여기에 없다.
export const FORM_FIELDS = {
  career: "경력",
  education: "학력",
  coverLetter: "자기소개",
  attachments: "첨부 파일(PDF)",
} as const;
export type FormField = keyof typeof FORM_FIELDS;
export const FORM_FIELD_KEYS = Object.keys(FORM_FIELDS) as FormField[];

export type FormQuestion = { label: string; long: boolean; required: boolean };
export type ApplicationForm = Record<FormField, FieldUse> & { questions: FormQuestion[] };
export const MAX_QUESTIONS = 10;
export const DEFAULT_FORM: ApplicationForm = {
  career: "optional",
  education: "off",
  coverLetter: "optional",
  attachments: "optional",
  questions: [],
};

// ---- 경력·학력 조건(2-3h-6 L1, L2) ----

export const CAREER_KINDS = {
  any: "무관",
  new: "신입",
  experienced: "경력",
  both: "신입·경력",
} as const;
export const DEGREES = {
  high: "고졸",
  associate: "전문학사",
  bachelor: "학사",
  master: "석사",
  doctor: "박사",
} as const;
export const CAREER_MAX = 20;
export type Criteria = {
  // null이면 정하지 않은 것이라 공고에 보이지 않는다.
  career: keyof typeof CAREER_KINDS | null;
  // 경력일 때만 있다. max는 선택이다.
  min: number | null;
  max: number | null;
  // 최소 학위
  degree: keyof typeof DEGREES | "any" | null;
  // 졸업 예정도 지원할 수 있다
  expected: boolean;
};
export const NO_CRITERIA: Criteria = {
  career: null,
  min: null,
  max: null,
  degree: null,
  expected: false,
};
export function careerText({ career, min, max }: Criteria) {
  if (career === null) return "";
  if (career !== "experienced" || min === null) return CAREER_KINDS[career];
  if (max === null) return `${min}년 이상`;
  return max === min ? `${min}년` : `${min}~${max}년`;
}
export function degreeText({ degree, expected }: Criteria) {
  if (degree === null) return "";
  if (degree === "any") return "무관";
  const name = degree === "doctor" ? DEGREES[degree] : `${DEGREES[degree]} 이상`;
  return expected ? `${name}(졸업 예정 가능)` : name;
}

// 지원자가 고르는 답(L3)
export const CAREER_YEARS: Record<string, string> = {
  new: "신입(경력 없음)",
  y0: "1년 미만",
  ...Object.fromEntries(
    Array.from({ length: CAREER_MAX }, (_, i) => [
      `y${i + 1}`,
      i + 1 === CAREER_MAX ? `${CAREER_MAX}년 이상` : `${i + 1}년`,
    ]),
  ),
};
export const LAST_DEGREES: Record<string, string> = { none: "고등학교 졸업 전", ...DEGREES };
export const GRADUATIONS: Record<string, string> = {
  graduated: "졸업",
  expected: "졸업 예정",
  enrolled: "재학·휴학",
  left: "수료·중퇴",
};

// 상한은 회사 내부 규칙이 보통 2~3년인 것에 맞춘다(PRD v1.30.102).
export const RETENTION = { min: 14, max: 1095, default: 90 } as const;
export const retentionText = (days: number) =>
  days % 365 === 0 ? `${days / 365}년(${days.toLocaleString("ko-KR")}일)` : `${days}일`;

export type PostingContent = {
  title: string;
  // 한 줄 소개(2-3h-4)
  tagline: string;
  employmentType: EmploymentType;
  headcount: number;
  workLocation: string;
  summary: string;
  responsibilities: string[];
  requirements: string[];
  preferred: string[];
  conditions: string;
  process: string;
  closesOn: string | null;
  form: ApplicationForm;
  // 지원자에게 보일 칸과 공고마다 적는 소개(2-3h-5 K1)
  sections: SectionKey[];
  teamIntro: string;
  spaceIntro: string;
  criteria: Criteria;
};
// 회사 공통에서 오고 게시할 때 고정하는 내용
export type SharedContent = { companyIntro: string; benefits: Benefit[] };
export type RevisionContent = PostingContent & SharedContent;

export const CONTENT_LABELS: Record<keyof RevisionContent, string> = {
  title: "공고 제목",
  tagline: "한 줄 소개",
  employmentType: "고용 형태",
  headcount: "모집 인원",
  workLocation: "근무지",
  summary: "직무 소개",
  responsibilities: "주요 업무",
  requirements: "자격요건",
  preferred: "우대사항",
  conditions: "근로조건",
  process: "전형 안내",
  closesOn: "접수 마감일",
  criteria: "지원 조건",
  form: "지원서 항목",
  sections: "보이는 칸",
  teamIntro: "채용부서 소개",
  spaceIntro: "근무환경",
  companyIntro: "회사 소개",
  benefits: "복지",
};
export const REVISION_KEYS = Object.keys(CONTENT_LABELS) as (keyof RevisionContent)[];
export const CONTENT_KEYS = REVISION_KEYS.filter(
  (key): key is keyof PostingContent => key !== "companyIntro" && key !== "benefits",
);

// 화면에 보일 값(변경 이력 비교용)
export function contentText(content: RevisionContent, key: keyof RevisionContent): string {
  if (key === "sections") return content.sections.map((s) => SECTIONS[s]).join(", ") || "없음";
  if (key === "benefits") {
    return (
      content.benefits
        .map((b) => {
          // 아이콘만 바꿔도 이력에서 무엇이 달라졌는지 보이게 한다.
          const mark = b.own && b.icon !== "custom" ? ` [아이콘: ${BENEFITS[b.icon]}]` : "";
          return `${b.name}${mark}${b.detail ? `: ${b.detail}` : ""}`;
        })
        .join("\n") || "없음"
    );
  }
  if (key === "criteria") {
    const [career, degree] = [careerText(content.criteria), degreeText(content.criteria)];
    return (
      [career && `경력: ${career}`, degree && `학력: ${degree}`].filter(Boolean).join("\n") ||
      "없음"
    );
  }
  if (key === "employmentType") return EMPLOYMENT_TYPES[content.employmentType];
  if (key === "headcount") return `${content.headcount}명`;
  if (key === "closesOn") return content.closesOn ?? "채용할 때까지";
  if (key === "form") {
    return [
      ...FORM_FIELD_KEYS.map((f) => `${FORM_FIELDS[f]}: ${FIELD_USES[content.form[f]]}`),
      ...content.form.questions.map(
        (q) =>
          `질문: ${q.label} (${q.long ? "긴 답" : "짧은 답"}, ${q.required ? "필수" : "선택"})`,
      ),
    ].join("\n");
  }
  const value = content[key];
  return (Array.isArray(value) ? value.join("\n") : value) || "없음";
}

// ---- 공고에 넣고 빼는 칸(2-3h-5) ----

export const SECTIONS = {
  company: "회사 소개",
  team: "채용부서 소개",
  benefits: "복지",
  space: "근무환경",
} as const;
export type SectionKey = keyof typeof SECTIONS;
export const SECTION_KEYS = Object.keys(SECTIONS) as SectionKey[];
export const INTRO_MAX = 1000;

// 사진을 넣을 수 있는 칸(K3)
export type PhotoSection = Exclude<SectionKey, "benefits">;
export const PHOTO_SECTIONS: readonly PhotoSection[] = ["company", "team", "space"];
export const PHOTO = { count: 20, caption: 100 } as const;

// 복지 기본 항목(K2, L6)을 묶음마다 적는다. 이름을 바꾸면 이미 저장한 공고의 글은 그대로다.
export const BENEFITS = {
  remote: "재택·원격근무",
  flexible: "유연한 출퇴근",
  shortweek: "주 4일·단축 근무",
  satellite: "거점 오피스",
  workation: "워케이션",
  dress: "자유로운 복장",
  pcoff: "PC 자동 종료",
  pet: "반려동물 동반",
  leave: "연차·휴가",
  halfday: "반차·반반차",
  refresh: "리프레시 휴가",
  summer: "여름휴가",
  sick: "병가",
  birthdayoff: "생일 휴가",
  sabbatical: "안식월",
  incentive: "인센티브",
  stock: "스톡옵션",
  award: "우수사원 포상",
  tenure: "장기근속 포상",
  signing: "입사 축하금",
  referral: "추천 보상금",
  pension: "퇴직연금",
  overtime: "야근·휴일 수당",
  meal: "식대·점심",
  snack: "간식·음료",
  breakfast: "아침·저녁 식사",
  commute: "통근·교통비",
  shuttle: "통근버스",
  taxi: "야근 택시비",
  parking: "주차",
  housing: "대출·주거비",
  dorm: "기숙사·사택",
  moving: "이사 비용",
  phone: "통신비",
  discount: "자사 제품 할인",
  checkup: "건강검진",
  medical: "의료·건강비",
  insurance: "단체보험",
  mind: "마음 건강 상담",
  gym: "운동비·헬스장",
  vaccine: "예방접종",
  parental: "임신·출산·육아",
  childcare: "어린이집",
  tuition: "자녀 학자금",
  family: "경조사 지원",
  birthday: "생일·기념일",
  holiday: "명절 지원",
  education: "교육·콘퍼런스",
  growth: "자기계발·복지카드",
  books: "도서비",
  equipment: "업무 장비",
  ai: "AI 도구 구독",
  software: "소프트웨어 구독",
  license: "자격증·시험비",
  language: "어학 교육",
  lounge: "휴게·편의시설",
  resort: "휴양시설",
  club: "동호회",
  teambuilding: "회식·팀 활동비",
  culture: "문화생활비",
} as const;
// 화면에서 펼쳐 고르는 묶음
export const BENEFIT_GROUPS: Record<string, (keyof typeof BENEFITS)[]> = {
  "근무 방식": [
    "remote",
    "flexible",
    "shortweek",
    "satellite",
    "workation",
    "dress",
    "pcoff",
    "pet",
  ],
  휴가: ["leave", "halfday", "refresh", "summer", "sick", "birthdayoff", "sabbatical"],
  돈·보상: ["incentive", "stock", "award", "tenure", "signing", "referral", "pension", "overtime"],
  "생활 지원": [
    "meal",
    "snack",
    "breakfast",
    "commute",
    "shuttle",
    "taxi",
    "parking",
    "housing",
    "dorm",
    "moving",
    "phone",
    "discount",
  ],
  건강·가족: [
    "checkup",
    "medical",
    "insurance",
    "mind",
    "gym",
    "vaccine",
    "parental",
    "childcare",
    "tuition",
    "family",
    "birthday",
    "holiday",
  ],
  성장·도구: ["education", "growth", "books", "equipment", "ai", "software", "license", "language"],
  공간·문화: ["lounge", "resort", "club", "teambuilding", "culture"],
};
export type BenefitIcon = keyof typeof BENEFITS | "custom";
// own: 직접 추가한 항목에 다른 아이콘을 골랐을 때만 있다(L5). 고르지 않으면 icon이 custom(별)이다.
export type Benefit = { icon: BenefitIcon; name: string; detail: string; own?: true };
export const isOwnBenefit = (b: Benefit) => b.own === true || b.icon === "custom";
export const BENEFIT = { custom: 10, name: 40, detail: 100 } as const;

// 지원자에게 보일 칸만 남긴다. 켜 두어도 글·복지·사진이 모두 없으면 뺀다.
export function shownSections<P extends { section: PhotoSection }>(
  content: Pick<PostingContent, "sections" | "teamIntro" | "spaceIntro"> & SharedContent,
  photos: P[],
) {
  const texts: Record<SectionKey, string> = {
    company: content.companyIntro,
    team: content.teamIntro,
    benefits: "",
    space: content.spaceIntro,
  };
  return SECTION_KEYS.filter((key) => content.sections.includes(key))
    .map((key) => ({
      key,
      text: texts[key],
      benefits: key === "benefits" ? content.benefits : [],
      photos: photos.filter((photo) => photo.section === key),
    }))
    .filter((s) => s.text || s.benefits.length > 0 || s.photos.length > 0);
}

// ---- 공고 꾸미기(2-3h-4) ----

export const TAGLINE_MAX = 100;
export const PICTURE = { mb: 5, types: "image/jpeg,image/png" } as const;
export const COVER_PRESETS: readonly number[] = [1, 2, 3];
export const DEFAULT_COLOR = "#1b1d22";
export const BRAND_COLORS = {
  "#2f5bea": "파랑",
  "#0f7b5f": "초록",
  "#c43e25": "빨강",
  "#6a3fd0": "보라",
  "#1b1d22": "검정",
} as const;

// WCAG 상대 밝기로 명도 대비를 잰다.
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
// 회사 색 위에 놓을 글자색(P5). 흰색으로 4.5:1이 안 되면 검은색을 쓴다. 둘 중 하나는 늘 4.5:1을 넘는다.
export const onBrand = (hex: string) =>
  1.05 / (luminance(hex) + 0.05) >= 4.5 ? "#ffffff" : "#000000";

// ---- 지원서(2-3b) ----

// 화면과 서버가 같은 상한을 쓴다.
export const APPLY_LIMITS = {
  name: 50,
  email: 254,
  phone: 20,
  career: 4000,
  education: 1000,
  coverLetter: 5000,
  short: 300,
  long: 3000,
} as const;
export const FILES = { max: 3, mb: 10, pages: 30 } as const;
export const LINK_DAYS = 7;
export const MAX_MAILS = 3;
// 안내 문구를 바꾸면 버전도 바꾼다. 지원서에 어떤 문구에 동의했는지 남는다.
export const NOTICE_VERSION = "2026-12-29-2";

// ---- 지원자(2-3c) ----

// 단계 번호. 고정 단계의 이름이거나 공고에서 만든 단계의 id다.
export type Stage = string;
export const FIXED_STAGES: Record<Stage, string> = {
  new: "접수",
  passed: "합격",
  rejected: "불합격",
};
export const isDecided = (stage: Stage) => stage === "passed" || stage === "rejected";
export const STAGE_KINDS = {
  document: "서류",
  interview: "면접",
  task: "과제",
  other: "기타",
} as const;
export type StageKind = keyof typeof STAGE_KINDS;
export type PostingStage = {
  id: Stage;
  name: string;
  kind: StageKind;
  // 면접만 있다. 평가표와 배정이 쓰는 번호로, 순서나 이름을 바꿔도 그대로다.
  round?: number;
  // 더 쓰지 않지만 거쳐 간 이력이 있어 이름을 남긴 단계
  retired?: true;
};
export const STAGE_LIMITS = { count: 8, interviews: 5, name: 30, kept: 60 } as const;
export const activeStages = (stages: PostingStage[]) => stages.filter((s) => !s.retired);
export type FlowStage = { id: Stage; name: string; round?: number };
// 접수부터 합격까지 지금 쓰는 단계
export const stageFlow = (stages: PostingStage[]): FlowStage[] => [
  { id: "new", name: FIXED_STAGES.new },
  ...activeStages(stages).map(({ id, name, round }) => ({ id, name, round })),
  { id: "passed", name: FIXED_STAGES.passed },
];
export const stageName = (stages: PostingStage[], id: Stage) =>
  FIXED_STAGES[id] ?? stages.find((s) => s.id === id)?.name ?? "지운 단계";
export const stageBadge = (stage: Stage) =>
  stage === "passed" ? "badge success" : stage === "rejected" ? "badge warning" : "badge";
// 한 번에 옮길 수 있는 인원이자 목록 한 쪽의 인원
export const MOVE_MAX = 50;
// 보드에서 단계마다 보이는 인원. 나머지는 목록에서 본다(W3).
export const BOARD_MAX = 20;
// 앞 단계로 되돌리거나 정한 결과를 바꾸는 이동(G8). flow는 stageFlow의 순서다.
export function needsReason(flow: { id: Stage }[], from: Stage, to: Stage) {
  if (isDecided(from)) return true;
  const at = (id: Stage) => flow.findIndex((s) => s.id === id);
  return to !== "rejected" && at(to) < at(from);
}

// ---- 면접(2-3c-2) ----

export type InterviewItem = {
  name: string;
  guide: string;
  // 아래는 적은 것만 저장한다(W8~W10).
  questions?: string[];
  // ANCHOR_SCORES 순서. 적지 않은 자리는 빈 글이다.
  anchors?: string[];
  // 이 항목을 쓰지 않는 면접의 번호(전형 단계의 round). 서식에서는 몇 번째 면접인지(1부터)다.
  skip?: number[];
};
export type Interview = { round: number; name: string };
// 지금 쓰는 면접 단계
export const interviewsOf = (stages: PostingStage[]): Interview[] =>
  activeStages(stages).flatMap(({ round, name }) => (round === undefined ? [] : [{ round, name }]));
// 서식의 항목을 이 공고의 면접에 맞춘다. 면접 수가 다르면 모든 면접에서 쓰게 둔다.
export function fitTemplate(
  template: { rounds: string[]; items: InterviewItem[] },
  interviews: Interview[],
) {
  const same = template.rounds.length === interviews.length;
  return template.items.map(({ skip, ...item }) =>
    same && skip ? { ...item, skip: skip.map((n) => interviews[n - 1].round) } : item,
  );
}
// 점수 기준을 적는 점수
export const ANCHOR_SCORES = [1, 3, 5] as const;
export const roundItems = (items: InterviewItem[], round: number) =>
  items.filter((item) => !item.skip?.includes(round));
// 화면이 이 문구로 이미 낸 평가인지 알아본다.
export const SUBMITTED = "이미 평가를 냈습니다.";

// 지원자 한 명의 면접관을 바꾸는 방법(M4)
export const CHANGE_KINDS = {
  replace: "다른 직원에게 넘김",
  leave: "대신할 사람 없이 빠짐",
  schedule: "일정 조율 필요",
} as const;
export type ChangeKind = keyof typeof CHANGE_KINDS;

export const INTERVIEW = {
  // 면접 하나에 정할 수 있는 면접관
  staff: 10,
  items: 10,
  itemName: 50,
  guide: 300,
  questions: 3,
  question: 200,
  anchor: 200,
  templates: 50,
  templateName: 50,
  note: 1000,
  comment: 2000,
  // 배정 현황표에 보이는 지원자 수
  status: 50,
} as const;
export const SCORES = [1, 2, 3, 4, 5] as const;

export const CAREER_SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

export type ApplicationInput = {
  name: string;
  email: string;
  phone: string;
  career: string;
  education: string;
  coverLetter: string;
  // 고르지 않으면 빈 글이거나 없다(L3).
  careerYears?: string;
  degree?: string;
  graduation?: string;
  answers: string[];
};

// ---- 지원자 안내 메일(2-3d-1, T1~T3) ----
export const NOTICE_KINDS = {
  rejected: "불합격 통보",
  passed: "합격 통보",
  delay: "지연 안내",
  process: "전형 변경 안내",
} as const;
export type NoticeKind = keyof typeof NOTICE_KINDS;
export type NoticeStatus = "sending" | "sent" | "mocked" | "failed" | "direct";
export const isNoticeKind = (value: string): value is NoticeKind =>
  Object.hasOwn(NOTICE_KINDS, value);
export const isResultNotice = (kind: NoticeKind) => kind === "passed" || kind === "rejected";
export const NOTICE = { people: 50, subject: 100, body: 3000, memo: 300 } as const;
// 보낼 때 지원자마다 바꿔 넣는 말
export const NOTICE_WORDS = ["{이름}", "{공고}", "{회사}"] as const;
export const fillNotice = (
  text: string,
  words: { name: string; posting: string; company: string },
) =>
  text.replace(/\{(이름|공고|회사)\}/g, (_, key: string) =>
    key === "이름" ? words.name : key === "공고" ? words.posting : words.company,
  );
export const NOTICE_DEFAULTS: Record<NoticeKind, { subject: string; body: string }> = {
  rejected: {
    subject: "{공고} 전형 결과를 안내드립니다",
    body: "{이름} 님, 안녕하세요.\n{회사} 채용 담당자입니다.\n\n{공고}에 지원해 주셔서 감사합니다.\n아쉽게도 이번 전형에서는 함께하지 못하게 되었습니다.\n\n시간을 내어 지원해 주신 데 다시 한번 감사드립니다.\n\n{회사} 드림",
  },
  passed: {
    subject: "{공고} 최종 합격을 안내드립니다",
    body: "{이름} 님, 안녕하세요.\n{회사} 채용 담당자입니다.\n\n{공고}에 최종 합격하셨습니다. 축하드립니다.\n입사 절차와 필요한 내용은 담당자가 따로 안내드리겠습니다.\n\n{회사} 드림",
  },
  delay: {
    subject: "{공고} 전형 일정이 늦어지고 있습니다",
    body: "{이름} 님, 안녕하세요.\n{회사} 채용 담당자입니다.\n\n{공고} 전형 결과를 아직 정하지 못해 안내가 늦어지고 있습니다.\n기다리시게 해 죄송합니다. 결과가 정해지는 대로 알려 드리겠습니다.\n\n{회사} 드림",
  },
  process: {
    subject: "{공고} 전형 절차가 바뀌었습니다",
    body: "{이름} 님, 안녕하세요.\n{회사} 채용 담당자입니다.\n\n지원하신 {공고}의 전형 절차가 바뀌어 안내드립니다.\n바뀐 절차는 채용 페이지의 공고에서 확인하실 수 있습니다.\n\n{회사} 드림",
  },
};
