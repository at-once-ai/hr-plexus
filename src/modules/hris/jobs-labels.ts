// 2-2a 직무·역량 체계 클라이언트 안전 라벨·숙련 수준·작성 가이드 및 직무 담당자 질문지(PRD 5.1, v1.30.92 J2)
export type CompetencyCategory = "core" | "leadership" | "job";
export type JobProfileStatus = "draft" | "published" | "archived";

export const COMPETENCY_CATEGORY_LABELS: Record<CompetencyCategory, string> = {
  core: "공통 역량",
  leadership: "리더십 역량",
  job: "직무 역량",
};

export const JOB_PROFILE_STATUS_LABELS: Record<JobProfileStatus, string> = {
  draft: "초안",
  published: "게시 중",
  archived: "보관",
};

export const JOB_PROFILE_STATUS_BADGE: Record<JobProfileStatus, string> = {
  draft: "badge info",
  published: "badge success",
  archived: "badge",
};

export const PROFICIENCY_LEVEL_LABELS: Record<number, string> = {
  1: "1단계 · 기초 이해(지도 하 수행)",
  2: "2단계 · 기본 수행(표준 업무 독립 수행)",
  3: "3단계 · 숙련 수행(복합 과제 해결)",
  4: "4단계 · 전문 선도(조직 내 기준 수립·코칭)",
  5: "5단계 · 전사 전략(대외/전사 수준 혁신)",
};

export const JD_WRITING_GUIDE = [
  {
    step: "1. 직무 목적(요약) 한 문장 정리",
    tip: "이 직무가 회사 성과에 어떤 가치를 만드는지 1~2문장으로 적습니다(예: B2B 고객 온보딩과 유지율 제고를 통해 반복 매출을 성장시킨다).",
  },
  {
    step: "2. 주요 역할·책임 5~8개 구체화",
    tip: "모호한 '업무 지원' 대신 동사와 산출물 중심으로 적습니다(예: 월간 매출 파이프라인 집계 및 리스크 보고서 작성).",
  },
  {
    step: "3. 필수 자격요건과 우대사항 분리",
    tip: "입사 첫날 반드시 필요한 역량만 필수 자격요건에 넣고, 성별·연령·출신 지역·가족 사항 등 직무와 무관한 차별 소지 문구는 배제합니다.",
  },
  {
    step: "4. 역량 사전 연결 및 숙련 수준(1~5) 지정",
    tip: "역량 사전에 등록된 공통·리더십·직무 역량을 연결해 향후 ATS 채용공고·성과평가·LMS 역량 진단의 공통 기준으로 활용합니다.",
  },
] as const;

export const JD_INTERVIEW_QUESTIONNAIRE = [
  "이 직무가 없다면 팀이나 회사에서 가장 먼저 생기는 문제는 무엇인가요?",
  "최근 3개월간 이 직무 담당자가 가장 많은 시간을 쓴 핵심 업무 3가지는 무엇인가요?",
  "신규 입사자가 첫 90일 안에 반드시 혼자 해낼 수 있어야 하는 결과물은 무엇인가요?",
  "이 직무에서 성과가 뛰어난 사람과 보통인 사람을 가르는 핵심 역량·행동은 무엇인가요?",
  "필수로 필요한 도구·지식·경험과, 입사 후 배워도 되는 우대 역량을 어떻게 나누시겠습니까?",
] as const;
