import { BUILTIN, BUILTIN_REVISION } from "@/modules/econtract/builtin";
import { defaults, type Filled } from "@/modules/econtract/content";

// 개발·합성시험용 내용이다. 법적 서식의 완전성/적정성을 증명하지 않는다.
export const EMPLOYMENT = { id: null, kind: "employment", revision: BUILTIN_REVISION } as const;
export const syntheticContent = (values: Record<string, string> = {}): Filled => ({
  values: {
    ...defaults(BUILTIN.employment).values,
    "회사 서명자 직함": "대표이사",
    "계약 시작일": "2026-11-01",
    "근무 장소": "합성 사업장",
    "담당 업무": "합성 업무",
    "월 임금": "3000000",
    "임금 구성과 계산 방법": "기본급 월 3,000,000원. 합성시험용 입력",
    "회사 주소": "합성 회사 주소",
    "직원 주소": "합성 직원 주소",
    "회사 대표자": "합성 대표",
    ...values,
  },
  confirmed: true,
});
export const blankContent = (): Filled => defaults(BUILTIN.employment);
// PR #62에서 저장하던 형식
export const legacySnapshot = (terms: Record<string, unknown> = {}) => ({
  company: "합성회사",
  employee: { name: "나영업", empNo: "T3", org: "영업1팀", hireDate: "2024-01-01" },
  capturedOn: "2026-10-30",
  terms: {
    employerAddress: "합성 회사 주소",
    employerRepresentative: "합성 대표",
    employeeAddress: "합성 직원 주소",
    workplace: "합성 사업장",
    duties: "합성 업무",
    workingHours: "월~금 09:00~18:00",
    restHours: "12:00~13:00",
    holidays: "매주 일요일",
    annualLeave: "법령에 따름",
    wageBreakdown: "기본급 월 3,000,000원",
    paymentTerms: "매월 말일 본인 계좌 지급",
    startDate: "2026-11-01",
    endDate: null,
    monthlyWage: 3_000_000,
    wageConfirmed: true,
    ...terms,
  },
});
