// 2-1d 5대 법정 기준 규칙 기반 "검토 필요" 점검 순수 로직(PRD 5.3, v1.30.91 A6·A7).
// 근로기준법 제50·53·54·56·60조 기준과 기록을 비교해 "검토 필요" 항목만 도출한다.
// 규칙 기반 계산이며 법률 판단은 하지 않는다(판단이 필요하면 노무 전문가 연결).
import {
  type ComplianceRuleCode,
  type ComplianceSeverity,
  formatDurationMinutes,
  formatLeaveDays,
  WEEKLY_LIMITS,
} from "./labels";
import { computeStatutoryLeaveGrants, diffDaysUtc, summarizeLeaveBalance } from "./leave-calc";
import { weekRange } from "./weekly";

const DAY_MS = 24 * 60 * 60_000;

export type ComplianceRecordInput = {
  workDate: string;
  clockInAt: Date | null;
  clockOutAt: Date | null;
  appliedBreakMinutes: number;
  workedMinutes: number;
  overtimeMinutes: number;
  nightMinutes: number;
  holidayMinutes: number;
  workTypeKind: string | null;
};

export type ComplianceGrantInput = {
  grantKey: string;
  grantedTenths: number;
  effectiveFrom: string;
  expiresOn: string;
};

export type ComplianceAnnualRequestInput = {
  startDate: string;
  daysTenths: number;
  status: "pending" | "approved" | "rejected" | "cancelled";
};

export type ComplianceFinding = {
  rule: ComplianceRuleCode;
  severity: ComplianceSeverity;
  refDate: string;
  summary: string;
  detail: string;
};

export function evaluateEmployeeCompliance(input: {
  asOfDate: string;
  now: Date;
  weekStartDay: number;
  annualLeaveBasis: "hire_date" | "fiscal_year";
  hireDate: string;
  records: ComplianceRecordInput[];
  grants: ComplianceGrantInput[];
  annualRequests: ComplianceAnnualRequestInput[];
}): ComplianceFinding[] {
  const findings: ComplianceFinding[] = [];
  const nowMs = input.now.getTime();

  // 1) 주 52시간 한도 점검(제50·53조): 주간 실근로 52h 이상 critical, 48h 이상 warning
  const byWeek = new Map<string, { end: string; worked: number; flexible: boolean }>();
  let totalOvertime = 0;
  let totalNight = 0;
  let totalHoliday = 0;

  for (const r of input.records) {
    if (!r.clockInAt) continue;

    // 3) 퇴근 미체크·기록 누락 점검: 출근 후 24시간 초과 미퇴근
    if (!r.clockOutAt) {
      if (nowMs - r.clockInAt.getTime() > DAY_MS) {
        findings.push({
          rule: "missing_clock_out",
          severity: "warning",
          refDate: r.workDate,
          summary: `${r.workDate} 퇴근 기록 누락`,
          detail:
            "출근 후 24시간이 지나도록 퇴근 체크가 없습니다. 정정 요청 또는 HR 확인이 필요합니다.",
        });
      }
      continue;
    }

    const grossMinutes = Math.floor((r.clockOutAt.getTime() - r.clockInAt.getTime()) / 60_000);
    // 2) 법정 휴게시간 점검(제54조): 4시간 이상 30분, 8시간 이상 60분 미만 여부
    const requiredBreak = grossMinutes >= 480 ? 60 : grossMinutes >= 240 ? 30 : 0;
    if (requiredBreak > 0 && r.appliedBreakMinutes < requiredBreak) {
      findings.push({
        rule: "statutory_break",
        severity: "warning",
        refDate: r.workDate,
        summary: `${r.workDate} 법정 휴게 기준 미달 의심`,
        detail: `체류 ${formatDurationMinutes(grossMinutes)} 대비 적용 휴게 ${formatDurationMinutes(r.appliedBreakMinutes)} (제54조 기준 ${requiredBreak}분 이상).`,
      });
    }

    totalOvertime += r.overtimeMinutes;
    totalNight += r.nightMinutes;
    totalHoliday += r.holidayMinutes;

    const wk = weekRange(r.workDate, input.weekStartDay);
    const cur = byWeek.get(wk.start) ?? { end: wk.end, worked: 0, flexible: false };
    cur.worked += r.workedMinutes;
    if (r.workTypeKind === "flexible") cur.flexible = true;
    byWeek.set(wk.start, cur);
  }

  for (const [start, wk] of byWeek.entries()) {
    if (wk.worked >= WEEKLY_LIMITS.limitMinutes) {
      findings.push({
        rule: "weekly_52h",
        severity: "critical",
        refDate: start,
        summary: `${start}~${wk.end} 주간 실근로 ${formatDurationMinutes(wk.worked)} (52시간 도달·초과)`,
        detail: wk.flexible
          ? "선택적 근로시간제 적용 기록 포함(정산 기간 평균 기준 별도 검토 필요)."
          : "근로기준법 제50·53조 주 52시간 기준 검토가 필요합니다.",
      });
    } else if (wk.worked >= WEEKLY_LIMITS.warningMinutes) {
      findings.push({
        rule: "weekly_52h",
        severity: "warning",
        refDate: start,
        summary: `${start}~${wk.end} 주간 실근로 ${formatDurationMinutes(wk.worked)} (48시간 이상)`,
        detail: wk.flexible
          ? "선택적 근로시간제 적용 기록 포함(정산 기간 평균 기준 참고)."
          : "주 52시간 한도에 근접해 근무 일정 검토가 필요합니다.",
      });
    }
  }

  // 4) 연장·야간·휴일 가산 근로 기록 점검(제56조, 3단계 급여 대비 A7)
  if (totalOvertime > 0 || totalNight > 0 || totalHoliday > 0) {
    const parts: string[] = [];
    if (totalOvertime > 0) parts.push(`연장 ${formatDurationMinutes(totalOvertime)}`);
    if (totalNight > 0) parts.push(`야간 ${formatDurationMinutes(totalNight)}`);
    if (totalHoliday > 0) parts.push(`휴일 ${formatDurationMinutes(totalHoliday)}`);
    findings.push({
      rule: "overtime_night_holiday",
      severity: "info",
      refDate: input.asOfDate,
      summary: `가산 근로 집계(${parts.join(" · ")})`,
      detail: "근로기준법 제56조 가산 수당(또는 보상휴가) 반영 여부를 급여 정산 전 검토하세요.",
    });
  }

  // 5) 연차 자동 부여·소멸 점검(제60조)
  const expectedGrants = computeStatutoryLeaveGrants({
    hireDate: input.hireDate,
    asOfDate: input.asOfDate,
    basis: input.annualLeaveBasis,
  });
  const grantedKeys = new Set(input.grants.map((g) => g.grantKey));
  const missingGrants = expectedGrants.filter((g) => !grantedKeys.has(g.grantKey));
  if (missingGrants.length > 0) {
    const missingTenths = missingGrants.reduce((acc, g) => acc + g.grantedTenths, 0);
    findings.push({
      rule: "annual_leave_grant",
      severity: "warning",
      refDate: input.asOfDate,
      summary: `연차 미부여 ${missingGrants.length}건 (${formatLeaveDays(missingTenths)})`,
      detail:
        "입사일·회계연도 기준 자동 부여 대상이 아직 원장에 반영되지 않았습니다. 연차 동기화를 검토하세요.",
    });
  }
  const bal = summarizeLeaveBalance({
    asOfDate: input.asOfDate,
    grants: input.grants,
    annualRequests: input.annualRequests,
  });
  if (
    bal.remainingTenths > 0 &&
    bal.nextExpiryDate &&
    diffDaysUtc(input.asOfDate, bal.nextExpiryDate) <= 30
  ) {
    findings.push({
      rule: "annual_leave_grant",
      severity: "info",
      refDate: bal.nextExpiryDate,
      summary: `30일 이내 연차 소멸 예정 (잔여 ${formatLeaveDays(bal.remainingTenths)})`,
      detail: `${bal.nextExpiryDate} 소멸 예정 연차가 남아 있습니다. 사용 안내를 검토하세요.`,
    });
  }

  return findings;
}
