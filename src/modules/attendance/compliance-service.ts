// 2-1d 5대 법정 기준 점검 서비스 & 홈 위젯 요약(PRD 5.3, v1.30.91 A1·A6·A7).
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { getTenant, loadOrgNames } from "@/modules/core-hr";
import { localDateInTimezone } from "./calc";
import { type ComplianceFinding, evaluateEmployeeCompliance } from "./compliance";
import { AttendanceError } from "./errors";
import type { ComplianceRuleCode, ComplianceSeverity, WeeklyLevel } from "./labels";
import { getEmployeeLeaveBalance, listLeaveRequests } from "./leave-service";
import { listPendingPlaceChecks } from "./place-service";
import {
  attendanceLeaveGrants,
  attendanceLeaveRequests,
  attendanceLeaveTypes,
  attendanceRecords,
  attendanceWorkTypes,
} from "./schema";
import {
  clockPanelState,
  getAttendanceSettings,
  getMyAttendanceOverview,
  listCorrectionRequests,
  requireAttendanceSubscription,
} from "./service";
import { addDays } from "./weekly";
import { getMyWeeklySummary } from "./weekly-service";

const MAX_EMPLOYEES = 2000;
const MIN_DATE = "1970-01-01";
const MAX_DATE = "2100-12-31";
const SEV_ORDER: Record<ComplianceSeverity, number> = { critical: 3, warning: 2, info: 1 };

export type ComplianceItem = ComplianceFinding & {
  employeeId: string;
  empNo: string;
  employeeName: string;
  orgName: string;
};

export type ComplianceOrgSummary = {
  orgId: string | null;
  orgName: string;
  headcount: number;
  critical: number;
  warning: number;
  info: number;
};

export type ComplianceRuleCounts = Record<ComplianceRuleCode, number>;

export type AttendanceComplianceReport =
  | { access: "none"; reason: string }
  | {
      access: "detail" | "summary";
      asOfDate: string;
      fromDate: string;
      days: number;
      companyWide: boolean;
      ruleCounts: ComplianceRuleCounts;
      severityCounts: Record<ComplianceSeverity, number>;
      // 경영진 전용 요약 모드에서는 항상 빈 배열
      items: ComplianceItem[];
      totalItems: number;
      itemsTruncated: boolean;
      orgSummary: ComplianceOrgSummary[];
      truncated: boolean;
    };

type CandidateRow = {
  id: string;
  emp_no: string;
  name: string;
  hire_date: string;
  org_id: string | null;
  in_detail: boolean;
};

export async function getAttendanceComplianceReport(
  tx: Tx,
  opts: { now?: Date; asOfDate?: string; days?: number } = {},
): Promise<AttendanceComplianceReport> {
  await requireAttendanceSubscription(tx);
  const roleRes = await tx.execute<{ hr: boolean; hr_all: boolean; exec: boolean }>(sql`
    select public.app_has_role('hr') as hr,
           public.app_has_role('hr', true) as hr_all,
           public.app_has_role('executive') as exec
  `);
  const roles = roleRes.rows[0] ?? { hr: false, hr_all: false, exec: false };

  const candRes = await tx.execute<CandidateRow>(sql`
    with st as (
      select s.employee_id, s.dimension, s.text_value, s.org_id
      from public.app_emp_state(public.app_tenant_id(), public.app_today()) s
      where s.dimension in ('status', 'primary_org')
    ),
    f as (
      select public.app_has_role('hr', true) as hr_all,
             public.app_has_role('executive') as exec,
             public.app_attendance_self_employee() as self_id
    )
    select e.id, e.emp_no, e.name, e.hire_date::text as hire_date,
      (select st.org_id from st where st.employee_id = e.id and st.dimension = 'primary_org' limit 1) as org_id,
      case
        when e.id is not distinct from f.self_id then false
        when f.hr_all then true
        when not f.exec then true
        else (public.app_attendance_hr(e.id) or public.app_attendance_leader(e.id))
      end as in_detail
    from public.employees e
    cross join f
    where e.registered
      and e.id = any(public.app_visible_employees())
      and exists (
        select 1 from st
        where st.employee_id = e.id and st.dimension = 'status' and st.text_value in ('active', 'leave')
      )
    order by e.emp_no
    limit ${MAX_EMPLOYEES + 1}
  `);
  const truncated = candRes.rows.length > MAX_EMPLOYEES;
  const candidates = candRes.rows.slice(0, MAX_EMPLOYEES);
  const detailRows = candidates.filter((r) => r.in_detail);
  const companyWide = Boolean(roles.exec || roles.hr_all);

  if (!roles.hr && !companyWide && detailRows.length === 0) {
    return {
      access: "none",
      reason: "법정 기준 점검은 조직장(리더)·HR 담당자·경영진만 볼 수 있습니다.",
    };
  }

  const now = opts.now ?? new Date();
  const tenant = await getTenant(tx);
  const today = localDateInTimezone(now, tenant.timezone);
  const asOfDate = opts.asOfDate ?? today;
  if (!isCalendarDate(asOfDate) || asOfDate < MIN_DATE || asOfDate > MAX_DATE) {
    throw new AttendanceError(
      "INVALID_INPUT",
      "점검 기준일은 1970-01-01~2100-12-31 범위의 YYYY-MM-DD 형식이어야 합니다.",
    );
  }
  const days = opts.days ?? 28;
  if (!Number.isInteger(days) || days < 7 || days > 92) {
    throw new AttendanceError("INVALID_INPUT", "점검 기간은 7~92일 범위여야 합니다.");
  }
  const fromDate = addDays(asOfDate, -(days - 1));
  const settings = await getAttendanceSettings(tx);
  const summarySet = companyWide ? candidates : detailRows;
  const ids = summarySet.map((r) => r.id);

  const [records, grants, annualReqs, orgNames] = await Promise.all([
    ids.length === 0
      ? []
      : tx
          .select({
            employeeId: attendanceRecords.employeeId,
            workDate: attendanceRecords.workDate,
            clockInAt: attendanceRecords.clockInAt,
            clockOutAt: attendanceRecords.clockOutAt,
            appliedBreakMinutes: attendanceRecords.appliedBreakMinutes,
            workedMinutes: attendanceRecords.workedMinutes,
            overtimeMinutes: attendanceRecords.overtimeMinutes,
            nightMinutes: attendanceRecords.nightMinutes,
            holidayMinutes: attendanceRecords.holidayMinutes,
            workTypeKind: attendanceWorkTypes.kind,
          })
          .from(attendanceRecords)
          .leftJoin(attendanceWorkTypes, eq(attendanceWorkTypes.id, attendanceRecords.workTypeId))
          .where(
            and(
              inArray(attendanceRecords.employeeId, ids),
              gte(attendanceRecords.workDate, fromDate),
              lte(attendanceRecords.workDate, asOfDate),
            ),
          ),
    ids.length === 0
      ? []
      : tx
          .select({
            employeeId: attendanceLeaveGrants.employeeId,
            grantKey: attendanceLeaveGrants.grantKey,
            grantedTenths: attendanceLeaveGrants.grantedTenths,
            effectiveFrom: attendanceLeaveGrants.effectiveFrom,
            expiresOn: attendanceLeaveGrants.expiresOn,
          })
          .from(attendanceLeaveGrants)
          .where(inArray(attendanceLeaveGrants.employeeId, ids)),
    ids.length === 0
      ? []
      : tx
          .select({
            employeeId: attendanceLeaveRequests.employeeId,
            startDate: attendanceLeaveRequests.startDate,
            daysTenths: attendanceLeaveRequests.daysTenths,
            status: attendanceLeaveRequests.status,
          })
          .from(attendanceLeaveRequests)
          .innerJoin(
            attendanceLeaveTypes,
            eq(attendanceLeaveTypes.id, attendanceLeaveRequests.leaveTypeId),
          )
          .where(
            and(
              inArray(attendanceLeaveRequests.employeeId, ids),
              eq(attendanceLeaveTypes.isAnnual, true),
              inArray(attendanceLeaveRequests.status, ["pending", "approved"]),
            ),
          ),
    loadOrgNames(tx),
  ]);

  const recMap = new Map<string, Array<(typeof records)[number]>>();
  for (const r of records) {
    const list = recMap.get(r.employeeId);
    if (list) list.push(r);
    else recMap.set(r.employeeId, [r]);
  }
  const grantMap = new Map<string, Array<(typeof grants)[number]>>();
  for (const g of grants) {
    const list = grantMap.get(g.employeeId);
    if (list) list.push(g);
    else grantMap.set(g.employeeId, [g]);
  }
  const reqMap = new Map<string, Array<(typeof annualReqs)[number]>>();
  for (const r of annualReqs) {
    const list = reqMap.get(r.employeeId);
    if (list) list.push(r);
    else reqMap.set(r.employeeId, [r]);
  }

  const ruleCounts: ComplianceRuleCounts = {
    weekly_52h: 0,
    statutory_break: 0,
    missing_clock_out: 0,
    overtime_night_holiday: 0,
    annual_leave_grant: 0,
  };
  const severityCounts: Record<ComplianceSeverity, number> = { critical: 0, warning: 0, info: 0 };
  const detailItems: ComplianceItem[] = [];
  const orgMap = new Map<string, ComplianceOrgSummary>();

  for (const cand of summarySet) {
    const orgName = (cand.org_id && orgNames.get(cand.org_id)) || "소속 없음";
    const key = cand.org_id ?? "none";
    const org =
      orgMap.get(key) ??
      ({
        orgId: cand.org_id,
        orgName,
        headcount: 0,
        critical: 0,
        warning: 0,
        info: 0,
      } satisfies ComplianceOrgSummary);
    org.headcount++;

    const findings = evaluateEmployeeCompliance({
      asOfDate,
      now,
      weekStartDay: settings.weekStartDay,
      annualLeaveBasis: settings.annualLeaveBasis,
      hireDate: cand.hire_date,
      records: recMap.get(cand.id) ?? [],
      grants: grantMap.get(cand.id) ?? [],
      annualRequests: reqMap.get(cand.id) ?? [],
    });

    for (const f of findings) {
      ruleCounts[f.rule]++;
      severityCounts[f.severity]++;
      org[f.severity]++;
      if (cand.in_detail) {
        detailItems.push({
          ...f,
          employeeId: cand.id,
          empNo: cand.emp_no,
          employeeName: cand.name,
          orgName,
        });
      }
    }
    orgMap.set(key, org);
  }

  detailItems.sort(
    (a, b) =>
      SEV_ORDER[b.severity] - SEV_ORDER[a.severity] ||
      b.refDate.localeCompare(a.refDate) ||
      a.empNo.localeCompare(b.empNo),
  );
  const orgSummary = [...orgMap.values()].sort(
    (a, b) =>
      b.critical - a.critical || b.warning - a.warning || a.orgName.localeCompare(b.orgName),
  );

  const access = roles.hr || detailRows.length > 0 ? "detail" : "summary";
  return {
    access,
    asOfDate,
    fromDate,
    days,
    companyWide,
    ruleCounts,
    severityCounts,
    items: access === "detail" ? detailItems.slice(0, 300) : [],
    totalItems: access === "detail" ? detailItems.length : 0,
    itemsTruncated: access === "detail" && detailItems.length > 300,
    orgSummary,
    truncated,
  };
}

export type AttendanceHomeWidget = {
  linkedEmployee: boolean;
  todayStatus: "working" | "done" | "not_in" | null;
  weeklyWorkedMinutes: number | null;
  weeklyLevel: WeeklyLevel | null;
  remainingLeaveTenths: number | null;
  pendingCorrections: number;
  pendingLeaves: number;
  // 승인할 출퇴근 장소 사유(2-1e L4)
  pendingPlaceChecks: number;
  // 홈에서 바로 누르는 출퇴근 체크에 필요한 값. 사원과 연결되지 않은 계정은 null.
  clock: ReturnType<typeof clockPanelState> | null;
};

export async function getAttendanceHomeWidget(
  tx: Tx,
  now: Date = new Date(),
): Promise<AttendanceHomeWidget | null> {
  try {
    await requireAttendanceSubscription(tx);
  } catch {
    return null;
  }

  let overview: Awaited<ReturnType<typeof getMyAttendanceOverview>>;
  try {
    overview = await getMyAttendanceOverview(tx, now);
  } catch {
    return null;
  }

  const [pendingCorrections, pendingLeaves, pendingPlaceChecks] = await Promise.all([
    listCorrectionRequests(tx, { scope: "pending_approvals" }).catch(() => []),
    listLeaveRequests(tx, { scope: "pending_approvals" }).catch(() => []),
    listPendingPlaceChecks(tx).catch(() => []),
  ]);

  if (!overview.linkedEmployeeId) {
    if (pendingCorrections.length + pendingLeaves.length + pendingPlaceChecks.length === 0) {
      return null;
    }
    return {
      linkedEmployee: false,
      todayStatus: null,
      weeklyWorkedMinutes: null,
      weeklyLevel: null,
      remainingLeaveTenths: null,
      pendingCorrections: pendingCorrections.length,
      pendingLeaves: pendingLeaves.length,
      pendingPlaceChecks: pendingPlaceChecks.length,
      clock: null,
    };
  }

  const [weekly, balance] = await Promise.all([
    getMyWeeklySummary(tx, { now }),
    getEmployeeLeaveBalance(tx, overview.linkedEmployeeId, overview.today),
  ]);

  const todayStatus = overview.openRecord
    ? "working"
    : overview.todayRecord?.clockOutAt
      ? "done"
      : "not_in";

  return {
    linkedEmployee: true,
    todayStatus,
    weeklyWorkedMinutes: weekly.summary?.workedMinutes ?? 0,
    weeklyLevel: weekly.summary?.level ?? "ok",
    remainingLeaveTenths: balance.remainingTenths,
    pendingCorrections: pendingCorrections.length,
    pendingLeaves: pendingLeaves.length,
    pendingPlaceChecks: pendingPlaceChecks.length,
    clock: clockPanelState(overview),
  };
}
