import { HISTORY_SHEET, SHEET } from "./sheets";

// 이관 엑셀 열 안내(PRD 14.4-12 v1.16): 머리말 칸에 열 이름, 필수·선택·자동, 짧은 예시를 함께 보여주고
// 칸 색으로 구분한다. 프로그램은 머리말의 첫 줄(열 이름)로만 열을 찾는다.

export type Need = "필수" | "선택" | "자동";
export type ColumnGuide = Record<string, [Need, string]>;

// 머리말 칸 색(연한 음영): 필수 주황, 선택 파랑, 자동 회색
export const NEED_FILL: Record<Need, string> = {
  필수: "FFFCE4D6",
  선택: "FFDDEBF7",
  자동: "FFE7E6E6",
};
// 자동(수식) 칸의 데이터 칸 색
export const AUTO_CELL_FILL = "FFF2F2F2";

// 코드표 "코드" 머리말: 종류별 자동 코드와 접두어의 영문 뜻(v1.17)
export const codeHeaderGuide = (prefix: string, english: string): [Need, string] => [
  "선택",
  `비우면 자동 ${prefix}001 (${prefix}=${english})`,
];

// 안내 시트에 보여줄 자동 번호 규칙
export const AUTO_NUMBER_LINES = [
  "자동 번호(비워 두면 올릴 때 자동으로 붙습니다. 회사가 쓰던 코드·사번이 있으면 그대로 적으세요)",
  "- 조직 코드 ORG0001 (ORG = Organization, 조직)",
  "- 조직 단위 UNT001 (UNT = Unit), 직급 GRD001 (GRD = Grade), 직위 POS001 (POS = Position)",
  "- 직책 DTY001 (DTY = Duty), 직무 JOB001 (JOB = Job), 고용형태 EMP001 (EMP = Employment type)",
  "- 사번: 입사연도 4자리 + 그 해 순번 4자리(예: 2026년 첫 입사자 20260001). 사번 칸에는 입사일을 적으면 사번이 바로 보이는 수식이 들어 있습니다.",
];

export const headerText = (column: string, guide?: [Need, string]) =>
  guide ? `${column}\n[${guide[0]}]\n예) ${guide[1]}` : column;

// 머리말 칸의 첫 줄(열 이름)
export const columnName = (header: string) => header.split("\n")[0].trim();

// 안내 시트 맨 위의 색 구분 설명
export const LEGEND: [Need, string][] = [
  ["필수", "꼭 적어야 하는 칸"],
  ["선택", "비워도 되는 칸(필요할 때만 적기)"],
  ["자동", "자동으로 채워지는 칸(수식). 고치지 마세요"],
];

// 코드표 열(표준·과거 이력)
export const CODE_GUIDE: ColumnGuide = {
  코드: ["선택", "비우면 자동 부여"],
  이름: ["필수", "사원"],
  조직장: ["선택", "예 / 아니오"],
  "사용 시작일": ["선택", "비우면 처음부터"],
  "사용 종료일": ["선택", "과거 코드는 필수 2015-12-31"],
};

const ORG_CODE: [Need, string] = ["선택", "비우면 자동 부여 (관리 코드가 있을 때만 HR01)"];
const CODE_SHOWN: [Need, string] = ["자동", "HR01 / 자동 부여"];
const SIDE: [Need, string] = ["자동", "현재 / 과거"];

export const GUIDES: Record<string, ColumnGuide> = {
  [SHEET.orgs]: {
    "조직 코드": ORG_CODE,
    "조직 이름": ["필수", "인사팀"],
    "상위 조직": ["선택", "경영지원본부 (비우면 회사 직속)"],
    "상위 조직 코드": CODE_SHOWN,
    "조직 단위": ["선택", "팀"],
    "조직 유형": ["선택", "정규 / 한시 (비우면 정규)"],
    종료일: ["선택", "한시 조직만 2027-06-30"],
  },
  [SHEET.employees]: {
    사번: ["선택", "비우면 입사연도+순번 자동 20260001 (쓰던 사번이 있으면 적기)"],
    이름: ["필수", "김민준"],
    입사일: ["필수", "2015-01-01"],
    "소속 조직": ["필수", "경영지원본부 > 인사팀"],
    "소속 조직 코드": CODE_SHOWN,
    직급: ["선택", "과장"],
    직위: ["선택", "매니저"],
    직책: ["선택", "팀장"],
    직무: ["선택", "인사"],
    고용형태: ["선택", "정규직"],
    "재직 상태": ["필수", "재직 / 휴직"],
    "복직 예정일": ["선택", "휴직자만 2027-01-01"],
  },
  [SHEET.concurrents]: {
    사번: ["필수", "20150001 김민준 (사원 시트에서 고르기, 사번만 적어도 됨)"],
    "겸직 조직": ["필수", "신사업TFT"],
    "겸직 조직 코드": CODE_SHOWN,
    직책: ["선택", "팀장"],
    종료일: ["선택", "2027-06-30"],
  },
};

export const HISTORY_GUIDES: Record<string, ColumnGuide> = {
  [HISTORY_SHEET.currentOrgs]: {
    "조직 코드": ["자동", "ORG0001 (고치지 마세요)"],
    조직: ["자동", "개발본부 > 기획팀"],
  },
  [HISTORY_SHEET.pastOrgs]: {
    "조직 코드": ORG_CODE,
    "조직 이름": ["필수", "모바일팀"],
    신설일: ["필수", "2010-03-01"],
    폐지일: ["필수", "2018-01-01"],
    "상위 조직": ["선택", "개발본부 (비우면 회사 직속)"],
    "상위 조직 코드": CODE_SHOWN,
    "조직 단위": ["선택", "팀"],
  },
  [HISTORY_SHEET.orgHistory]: {
    효력일: ["필수", "2010-01-01"],
    조직: ["필수", "영업본부 > 영업1팀"],
    "조직 코드": CODE_SHOWN,
    "현재/과거": SIDE,
    구분: ["필수", "신설 / 변경"],
    "조직 이름": ["선택", "신설은 필수 국내영업팀"],
    "상위 조직": ["선택", "영업본부"],
    "상위 조직 코드": CODE_SHOWN,
    "조직 단위": ["선택", "팀"],
  },
  [HISTORY_SHEET.retirees]: {
    사번: ["선택", "비우면 입사연도+순번 자동 20160001 (쓰던 사번이 있으면 적기)"],
    이름: ["필수", "홍길동"],
    입사일: ["필수", "2016-03-01"],
  },
  [HISTORY_SHEET.appointments]: {
    사번: ["필수", "재직자는 사번 E0001 / 퇴사자는 고르기 20160001 홍길동"],
    효력일: ["필수", "2019-01-01"],
    구분: ["필수", "입사 / 발령 / 휴직 / 복직 / 퇴사"],
    "소속 조직": ["선택", "입사는 필수 경영지원본부 > 재무팀"],
    "소속 조직 코드": CODE_SHOWN,
    "현재/과거": SIDE,
    직급: ["선택", "과장"],
    직위: ["선택", "매니저"],
    직책: ["선택", "팀장 / 해제"],
    직무: ["선택", "인사"],
    고용형태: ["선택", "입사는 필수 정규직"],
  },
  [HISTORY_SHEET.concurrents]: {
    사번: ["필수", "재직자는 사번 E0002 / 퇴사자는 고르기 20160001 홍길동"],
    "겸직 조직": ["필수", "[과거] 기획실"],
    "겸직 조직 코드": CODE_SHOWN,
    "현재/과거": SIDE,
    직책: ["선택", "파트원"],
    시작일: ["필수", "2016-03-01"],
    종료일: ["선택", "끝난 겸직만 2017-12-31"],
  },
};
