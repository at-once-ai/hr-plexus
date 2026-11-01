import type { Tx } from "@/db/client";
import {
  type CodeKind,
  employeesAsOf,
  flattenOrgChart,
  listCodes,
  orgChartAsOf,
  orgPath,
} from "@/modules/core-hr";

// 입력 칸 선택지(1-2): 그날 있는 조직(경로 이름), 그날 쓸 수 있는 코드, 범위 안 사원
export async function orgOptions(tx: Tx, date: string) {
  const chart = await orgChartAsOf(tx, date);
  return flattenOrgChart(chart).map((o) => ({
    id: o.id,
    label: o.isRoot ? `${o.name}(최상위)` : (orgPath(chart, o.id) ?? [o.name]).slice(1).join(" > "),
    isRoot: o.isRoot,
  }));
}

export async function codeOptions(tx: Tx, date: string) {
  const all = await listCodes(tx);
  const usable = all.filter((c) => c.validFrom <= date && (!c.validTo || c.validTo >= date));
  const of = (kind: CodeKind) =>
    usable
      .filter((c) => c.kind === kind)
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((c) => ({ id: c.id, label: c.name, code: c.code, isLeader: c.isLeader }));
  return {
    org_unit: of("org_unit"),
    grade: of("grade"),
    position: of("position"),
    duty: of("duty"),
    employment_type: of("employment_type"),
    job: of("job"),
  };
}

// 효력일 전날 기준 재직자(휴직 포함). 같은 날 입사자는 아직 없으므로 전날로 본다
export async function employeeOptions(tx: Tx, date: string) {
  const people = await employeesAsOf(tx, date);
  return people
    .sort((a, b) => a.empNo.localeCompare(b.empNo))
    .map((p) => ({ id: p.employeeId, label: `${p.empNo} ${p.name}` }));
}

export const STATUS_LABELS = { active: "재직", leave: "휴직", terminated: "퇴사" } as const;
export const STATUS_TONES = { active: "success", leave: "warning", terminated: "danger" } as const;

// 변경 건 상태 배지 색
export const STATUS_TONE: Record<string, string> = {
  pending: "warning",
  confirmed: "success",
  rejected: "",
  cancelled: "",
};
