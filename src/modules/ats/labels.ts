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

// 상한은 회사 내부 규칙이 보통 2~3년인 것에 맞춘다(PRD v1.30.102).
export const RETENTION = { min: 14, max: 1095, default: 90 } as const;
export const retentionText = (days: number) =>
  days % 365 === 0 ? `${days / 365}년(${days.toLocaleString("ko-KR")}일)` : `${days}일`;

export type PostingContent = {
  title: string;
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
};
export type RevisionContent = PostingContent;

export const CONTENT_LABELS: Record<keyof PostingContent, string> = {
  title: "공고 제목",
  employmentType: "고용 형태",
  headcount: "모집 인원",
  workLocation: "근무지",
  summary: "직무 소개",
  responsibilities: "주요 업무",
  requirements: "자격요건",
  preferred: "우대사항",
  conditions: "근로조건",
  process: "전형 절차",
  closesOn: "접수 마감일",
  form: "지원서 항목",
};
export const CONTENT_KEYS = Object.keys(CONTENT_LABELS) as (keyof PostingContent)[];

// 화면에 보일 값(변경 이력 비교용)
export function contentText(content: PostingContent, key: keyof PostingContent): string {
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

export const STAGES = {
  new: "접수",
  document: "서류",
  interview: "면접",
  final: "최종",
  passed: "합격",
  rejected: "불합격",
} as const;
export type Stage = keyof typeof STAGES;
export const STAGE_BADGE: Record<Stage, string> = {
  new: "badge",
  document: "badge",
  interview: "badge",
  final: "badge",
  passed: "badge success",
  rejected: "badge warning",
};
// 한 번에 옮길 수 있는 인원이자 목록 한 쪽의 인원
export const MOVE_MAX = 50;
// 보드에서 단계마다 보이는 인원. 나머지는 목록에서 본다(W3).
export const BOARD_MAX = 20;
// 앞 단계로 되돌리거나 정한 결과를 바꾸는 이동(G8)
export function needsReason(from: Stage, to: Stage) {
  const order: Stage[] = ["new", "document", "interview", "final", "passed"];
  if (from === "passed" || from === "rejected") return true;
  return to !== "rejected" && order.indexOf(to) < order.indexOf(from);
}

// ---- 면접(2-3c-2) ----

export type InterviewItem = {
  name: string;
  guide: string;
  // 아래는 적은 것만 저장한다(W8~W10).
  questions?: string[];
  // ANCHOR_SCORES 순서. 적지 않은 자리는 빈 글이다.
  anchors?: string[];
  // 이 항목을 쓰지 않는 면접의 번호(1부터)
  skip?: number[];
};
// 점수 기준을 적는 점수
export const ANCHOR_SCORES = [1, 3, 5] as const;
export const roundItems = (items: InterviewItem[], round: number) =>
  items.filter((item) => !item.skip?.includes(round));
// 화면이 이 문구로 이미 낸 평가인지 알아본다.
export const SUBMITTED = "이미 평가를 냈습니다.";

export const INTERVIEW = {
  rounds: 5,
  roundName: 30,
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
  // 한 공고의 지원자에게 한꺼번에 배정할 수 있는 인원
  assign: 200,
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
  answers: string[];
};
