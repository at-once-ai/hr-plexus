import { CoreHrError } from "./errors";
import { type codes, employees, organizations } from "./schema";
import type { Tx } from "./tenant";

// 자동 번호(PRD 14.4-6·14.4-7·14.4-9). 사람이 보는 코드·사번이고 시스템 안의 연결은 ID로 한다.
// 지금까지 쓴 같은 형식의 가장 큰 번호 다음을 쓰고(빈 번호를 채우지 않음) 다시 쓰지 않는다.
// - 조직 코드: ORG0001(회사 최상위 조직 ORG0000)
// - 코드표 코드: 종류별 접두어 + 순번 3자리(GRD001 등)
// - 사번: 입사연도 4자리 + 그 해 순번 4자리(20260001)

export const ROOT_ORG_CODE = "ORG0000";
export const ORG_CODE_PATTERN = /^[A-Za-z0-9-]{1,50}$/;

type CodeKind = (typeof codes.$inferSelect)["kind"];

// 코드 접두어와 영문 뜻(사용자에게 보여준다)
export const CODE_PREFIX: Record<CodeKind, { prefix: string; english: string }> = {
  org_unit: { prefix: "UNT", english: "Unit" },
  grade: { prefix: "GRD", english: "Grade" },
  position: { prefix: "POS", english: "Position" },
  duty: { prefix: "DTY", english: "Duty" },
  job: { prefix: "JOB", english: "Job" },
  employment_type: { prefix: "EMP", english: "Employment type" },
};
export const ORG_PREFIX = { prefix: "ORG", english: "Organization" };

export const orgCodeProblem = (code: string) =>
  ORG_CODE_PATTERN.test(code) ? null : "조직 코드는 영문·숫자·하이픈 50자까지 적을 수 있습니다.";

// prefix + 숫자 형식 중 가장 큰 번호 다음부터 count개
export function nextNumbers(used: Iterable<string>, prefix: string, digits: number, count: number) {
  const pattern = new RegExp(`^${prefix}(\\d{${digits},})$`);
  let max = 0;
  for (const value of used) {
    const m = pattern.exec(value);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return Array.from(
    { length: count },
    (_, i) => `${prefix}${String(max + i + 1).padStart(digits, "0")}`,
  );
}

export const autoCodes = (used: Iterable<string>, count: number) =>
  nextNumbers(used, ORG_PREFIX.prefix, 4, count);

export const autoCodeOf = (kind: CodeKind, used: Iterable<string>, count: number) =>
  nextNumbers(used, CODE_PREFIX[kind].prefix, 3, count);

// 여러 명의 사번: 입사일 순서로(같은 날은 입력 순서) 그 해 순번을 매긴다(PRD 14.4-9 v1.18).
// 결과는 입력 순서대로
export function autoEmpNosByDate(used: Iterable<string>, hireDates: string[]) {
  const order = hireDates
    .map((date, i) => ({ date, i }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i));
  const numbers = autoEmpNos(
    used,
    order.map((o) => Number(o.date.slice(0, 4))),
  );
  const result: string[] = new Array(hireDates.length);
  order.forEach((o, n) => {
    result[o.i] = numbers[n];
  });
  return result;
}

// 사번: 입사연도마다 순번을 따로 센다. years는 사원마다의 입사연도(이 순서대로 번호를 매김)
export function autoEmpNos(used: Iterable<string>, years: number[]) {
  const list = [...used];
  const next = new Map<number, number>();
  return years.map((year) => {
    if (!next.has(year)) {
      const [first] = nextNumbers(list, String(year), 4, 1);
      next.set(year, Number(first.slice(4)));
    }
    const seq = next.get(year) as number;
    next.set(year, seq + 1);
    return `${year}${String(seq).padStart(4, "0")}`;
  });
}

export async function existingOrgCodes(tx: Tx) {
  const rows = await tx.select({ code: organizations.code }).from(organizations);
  return new Set(rows.map((r) => r.code));
}

// 고객사에서 쓴 모든 사번(확정 전·되돌리기 전 포함)
export async function existingEmpNos(tx: Tx) {
  const rows = await tx.select({ empNo: employees.empNo }).from(employees);
  return new Set(rows.map((r) => r.empNo));
}

// 새 조직들의 코드를 정한다: 적은 코드는 형식·중복을 확인하고, 비운 것은 자동으로 붙인다
export async function assignOrgCodes(tx: Tx, wanted: (string | null | undefined)[]) {
  const used = await existingOrgCodes(tx);
  const given = new Set<string>();
  for (const code of wanted) {
    if (!code) continue;
    const problem = orgCodeProblem(code);
    if (problem) throw new CoreHrError("INVALID_ORG_CODE", problem);
    if (used.has(code) || given.has(code)) {
      throw new CoreHrError("ORG_CODE_TAKEN", `이미 사용 중인 조직 코드입니다("${code}").`);
    }
    given.add(code);
  }
  const auto = autoCodes([...used, ...given], wanted.filter((c) => !c).length);
  return wanted.map((code) => code || (auto.shift() as string));
}
