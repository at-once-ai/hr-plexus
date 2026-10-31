// 구독 단위(PRD 14.4-14, 5장). 프로그램에 고정하고 고객사가 바꿀 수 없다.

export const MODULES = [
  { code: "hris", label: "HRIS" },
  { code: "ats", label: "ATS" },
  { code: "attendance", label: "근태·휴가" },
  { code: "payroll", label: "급여" },
  { code: "hr_ops", label: "HR Operations" },
  { code: "performance", label: "성과관리" },
  { code: "lms", label: "LMS" },
  { code: "econtract", label: "전자계약" },
  { code: "groupware", label: "그룹웨어 Lite" },
] as const;

export type ModuleCode = (typeof MODULES)[number]["code"];

// 플랫폼 공통이라 항상 포함이고 끌 수 없다(PRD 4.1)
export const ALWAYS_INCLUDED = ["Core HR", "이벤트 연동", "인증·권한", "데이터 이관"] as const;

export const moduleLabel = (code: ModuleCode) =>
  MODULES.find((m) => m.code === code)?.label ?? code;

export const isModuleCode = (value: string): value is ModuleCode =>
  MODULES.some((m) => m.code === value);

const normalize = (value: string) => value.toLowerCase().replace(/[\s·・.\-_]/g, "");

// 코드(hris) 또는 이름(근태·휴가, 근태휴가)으로 모듈을 찾는다. 항상 포함인 공통 기능이면 "always".
export function findModule(input: string): ModuleCode | "always" | null {
  const key = normalize(input);
  if (!key) return null;
  const found = MODULES.find((m) => normalize(m.code) === key || normalize(m.label) === key);
  if (found) return found.code;
  if (ALWAYS_INCLUDED.some((name) => normalize(name) === key) || key === "corehr") return "always";
  return null;
}
