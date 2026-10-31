// 표준 이관 엑셀 양식(PRD 14.4-12). 템플릿 만들기와 읽기가 같은 정의를 쓴다.

export const SHEET = {
  guide: "안내",
  codes: "코드표",
  orgs: "조직",
  employees: "사원",
  concurrents: "겸직",
} as const;

export type CodeKind = "org_unit" | "grade" | "position" | "duty" | "job" | "employment_type";

// 코드표 시트는 종류마다 열 묶음(코드, 이름[, 조직장])을 옆으로 둔다.
// 1행은 종류 이름, 2행은 열 이름, 3행부터 값. 다른 시트의 드롭다운이 종류별 이름 열을 가리킨다.
export const CODE_BLOCKS: { kind: CodeKind; label: string; leader?: boolean }[] = [
  { kind: "org_unit", label: "조직 단위" },
  { kind: "grade", label: "직급" },
  { kind: "position", label: "직위" },
  { kind: "duty", label: "직책", leader: true },
  { kind: "job", label: "직무" },
  { kind: "employment_type", label: "고용형태" },
];
export const CODE_FIRST_ROW = 3;
export const CODE_MAX_ROWS = 1000;

// 조직은 코드로 관리하고 사람은 전체 경로로 고른다(PRD 14.4-12 v1.15). 조직 코드는 기본은 비워 두고
// (자동 부여) 따로 쓰는 관리 코드가 있을 때만 적는다. "…코드" 칸은 VLOOKUP 수식이 채운다.
export const ORG_COLUMNS = [
  "조직 코드",
  "조직 이름",
  "상위 조직",
  "상위 조직 코드",
  "조직 단위",
  "조직 유형",
  "종료일",
] as const;
// 템플릿이 수식으로 채우는 숨긴 열: 경로(과거 조직), 고르는 이름, 코드 표시(VLOOKUP 대상). 읽지 않는다
export const PATH_COLUMN = "경로";
export const LABEL_COLUMN = "고르는 이름";
export const CODE_SHOW_COLUMN = "코드 표시";
// 사번 수식이 쓰는 입사연도(숨김, v1.17)
export const YEAR_COLUMN = "입사연도";
// 다른 시트에서 사원을 고르는 "사번 이름"(숨김, v1.18)
export const PERSON_COLUMN = "고르는 사원";
export const HIDDEN_COLUMNS = [
  PATH_COLUMN,
  LABEL_COLUMN,
  CODE_SHOW_COLUMN,
  YEAR_COLUMN,
  PERSON_COLUMN,
] as const;
// 고른 조직 옆에 수식으로 보이는 칸: 열 이름 → 고른 조직 칸
export const ORG_CODE_OF: Record<string, string> = {
  "상위 조직 코드": "상위 조직",
  "소속 조직 코드": "소속 조직",
  "겸직 조직 코드": "겸직 조직",
  "조직 코드": "조직",
};
export const ORG_SIDE = "현재/과거";

export const EMPLOYEE_COLUMNS = [
  "사번",
  "이름",
  "입사일",
  "소속 조직",
  "소속 조직 코드",
  "직급",
  "직위",
  "직책",
  "직무",
  "고용형태",
  "재직 상태",
  "복직 예정일",
] as const;

export const CONCURRENT_COLUMNS = [
  "사번",
  "겸직 조직",
  "겸직 조직 코드",
  "직책",
  "종료일",
] as const;

// 사원 시트 열 중 코드표 이름으로 적는 열
export const EMPLOYEE_CODE_COLUMNS: Record<string, CodeKind> = {
  직급: "grade",
  직위: "position",
  직책: "duty",
  직무: "job",
  고용형태: "employment_type",
};

export const STATUS = { 재직: "active", 휴직: "leave" } as const;
export const ORG_KIND = { 정규: "regular", 한시: "temporary" } as const;
export const YES_NO = ["예", "아니오"] as const;

// 크기 제한(PRD 14.4-12)
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
// 엑셀(.xlsx)은 압축 파일이라 풀었을 때 크기에도 상한을 둔다(압축 폭탄 방지, PRD 14.4-13)
export const MAX_UNZIPPED_BYTES = 50 * 1024 * 1024;
export const MAX_EMPLOYEES = 5000;
export const MAX_ORGS = 5000;

// ---- 과거 이력 이관 양식(PRD 14.4-12, 0-5b) ----

// 순서는 템플릿 시트 순서이고, 오류 목록도 이 순서로 정렬한다
export const HISTORY_SHEET = {
  guide: "안내",
  codes: "코드표",
  currentOrgs: "현재 조직",
  pastOrgs: "과거 조직",
  orgHistory: "조직 이력",
  retirees: "퇴사자",
  appointments: "발령 이력",
  concurrents: "겸직 이력",
  // 드롭다운·VLOOKUP용 숨긴 시트: 고르는 이름, 조직 코드, 현재/과거
  orgList: "조직 목록",
  // 사번 수식용 숨긴 시트: 입사연도별로 이미 쓴 가장 큰 순번(v1.17)
  empNoBase: "사번 기준",
} as const;

// 코드표는 표준 이관과 같은 묶음 배치에 사용 기간 두 열을 더한다
export const HISTORY_CODE_DATES = ["사용 시작일", "사용 종료일"] as const;

// 조직은 전체 경로로 고른다(PRD 14.4-12 v1.15). 현재 조직은 기준일 경로, 과거 조직은 "[과거] 경로"
// (같은 경로가 둘이면 연도). 고른 조직 옆에 조직 코드와 현재/과거가 수식으로 보인다
export const CURRENT_ORG_COLUMNS = ["조직 코드", "조직", "시스템 ID"] as const;
export const PAST_ORG_COLUMNS = [
  "조직 코드",
  "조직 이름",
  "신설일",
  "폐지일",
  "상위 조직",
  "상위 조직 코드",
  "조직 단위",
] as const;
export const MAX_PAST_ORGS = 1000;

export const ORG_HISTORY_COLUMNS = [
  "효력일",
  "조직",
  "조직 코드",
  ORG_SIDE,
  "구분",
  "조직 이름",
  "상위 조직",
  "상위 조직 코드",
  "조직 단위",
] as const;
// 과거 조직의 신설·폐지는 과거 조직 시트에 적는다. 조직 이력의 신설은 현재 조직의 과거 신설일
export const ORG_ACTION = { 신설: "create", 변경: "update" } as const;

export const APPOINTMENT_COLUMNS = [
  "사번",
  "효력일",
  "구분",
  "소속 조직",
  "소속 조직 코드",
  ORG_SIDE,
  "직급",
  "직위",
  "직책",
  "직무",
  "고용형태",
] as const;
export const APPOINTMENT_KIND = {
  입사: "hire",
  발령: "change",
  휴직: "leave",
  복직: "return",
  퇴사: "retire",
} as const;
// 소속은 그대로 두고 직책만 해제할 때 직책 칸에 적는 값
export const DUTY_RELEASE = "해제";

export const CONCURRENT_HISTORY_COLUMNS = [
  "사번",
  "겸직 조직",
  "겸직 조직 코드",
  ORG_SIDE,
  "직책",
  "시작일",
  "종료일",
] as const;

export const RETIREE_COLUMNS = ["사번", "이름", "입사일"] as const;

export const MAX_RETIREES = 5000;
export const MAX_APPOINTMENTS = 50000;
export const MIN_HISTORY_DATE = "1950-01-01";
