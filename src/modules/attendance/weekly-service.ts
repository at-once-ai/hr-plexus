// 2-1b 주 52시간 관리·팀 근태 현황(PRD 5.3, v1.30.91 A1·A4).
// - 본인: 이번 주 실근로(근무 중 실시간 포함)와 45/48/52시간 단계 알림.
// - 리더(하위 조직)·HR(범위): 팀원별 오늘 상태·주간 집계·단계 알림(RLS 범위 안에서만).
// - 경영진(리더·HR 범위 밖): 조직별 요약 수치만(이름·사번 등 개인 식별 정보는 서버에서 반환하지 않음).
// - 시스템 관리자·일반 구성원: 팀 현황 비공개.
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import { getTenant, loadOrgNames } from "@/modules/core-hr";
import { localDateInTimezone, type WorkTypeRule } from "./calc";
import { AttendanceError } from "./errors";
import type { WeeklyLevel } from "./labels";
import { loadPunctuality } from "./punctuality";
import { attendanceRecords, attendanceWorkTypes } from "./schema";
import { getAttendanceSettings, requireAttendanceSubscription } from "./service";
import { addDays, summarizeWeek, type WeeklySummary, weekRange } from "./weekly";

const MAX_TEAM_MEMBERS = 2000;
const MIN_WEEK_DATE = "1970-01-01";
const MAX_WEEK_DATE = "2100-12-31";
const LEVEL_ORDER: Record<WeeklyLevel, number> = { critical: 3, warning: 2, notice: 1, ok: 0 };

export type AttendanceWeek = { start: string; end: string; days: string[]; isCurrent: boolean };

type RecordRow = {
  id: string;
  workTypeId: string | null;
  employeeId: string;
  workDate: string;
  clockInAt: Date | null;
  clockOutAt: Date | null;
  manualBreakMinutes: number;
  workedMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  nightMinutes: number;
  holidayMinutes: number;
  workDays: number[] | null;
  autoBreakStatutory: boolean | null;
  fixedBreakMinutes: number | null;
  kind: string | null;
};

function ruleOf(row: RecordRow): WorkTypeRule | null {
  if (!row.workDays) return null;
  return {
    workDays: row.workDays,
    autoBreakStatutory: row.autoBreakStatutory ?? true,
    fixedBreakMinutes: row.fixedBreakMinutes ?? 0,
  };
}

function resolveWeek(
  refDate: string | undefined,
  today: string,
  weekStartDay: number,
): AttendanceWeek {
  if (refDate !== undefined) {
    if (!isCalendarDate(refDate) || refDate < MIN_WEEK_DATE || refDate > MAX_WEEK_DATE) {
      throw new AttendanceError(
        "INVALID_INPUT",
        "조회 기준일은 1970-01-01~2100-12-31 범위의 YYYY-MM-DD 형식이어야 합니다.",
      );
    }
  }
  const range = weekRange(refDate ?? today, weekStartDay);
  return { ...range, isCurrent: range.start <= today && today <= range.end };
}

async function loadRecords(tx: Tx, employeeIds: string[], from: string, to: string) {
  if (employeeIds.length === 0) return [] as RecordRow[];
  return tx
    .select({
      id: attendanceRecords.id,
      workTypeId: attendanceRecords.workTypeId,
      employeeId: attendanceRecords.employeeId,
      workDate: attendanceRecords.workDate,
      clockInAt: attendanceRecords.clockInAt,
      clockOutAt: attendanceRecords.clockOutAt,
      manualBreakMinutes: attendanceRecords.manualBreakMinutes,
      workedMinutes: attendanceRecords.workedMinutes,
      regularMinutes: attendanceRecords.regularMinutes,
      overtimeMinutes: attendanceRecords.overtimeMinutes,
      nightMinutes: attendanceRecords.nightMinutes,
      holidayMinutes: attendanceRecords.holidayMinutes,
      workDays: attendanceWorkTypes.workDays,
      autoBreakStatutory: attendanceWorkTypes.autoBreakStatutory,
      fixedBreakMinutes: attendanceWorkTypes.fixedBreakMinutes,
      kind: attendanceWorkTypes.kind,
    })
    .from(attendanceRecords)
    .leftJoin(attendanceWorkTypes, eq(attendanceWorkTypes.id, attendanceRecords.workTypeId))
    .where(
      and(
        inArray(attendanceRecords.employeeId, employeeIds),
        gte(attendanceRecords.workDate, from),
        lte(attendanceRecords.workDate, to),
      ),
    );
}

function summarizeFor(rows: RecordRow[], week: AttendanceWeek, now: Date, timezone: string) {
  const inWeek = rows.filter((r) => r.workDate >= week.start && r.workDate <= week.end);
  return {
    summary: summarizeWeek(
      inWeek.map((r) => ({ ...r, rule: ruleOf(r) })),
      { now, timezone },
    ),
    flexible: inWeek.some((r) => r.kind === "flexible"),
  };
}

export type MyWeeklyStatus = {
  linkedEmployeeId: string | null;
  timezone: string;
  today: string;
  week: AttendanceWeek;
  summary: WeeklySummary | null;
  flexible: boolean;
};

export async function getMyWeeklySummary(
  tx: Tx,
  opts: { now?: Date; refDate?: string } = {},
): Promise<MyWeeklyStatus> {
  await requireAttendanceSubscription(tx);
  const now = opts.now ?? new Date();
  const tenant = await getTenant(tx);
  const today = localDateInTimezone(now, tenant.timezone);
  const settings = await getAttendanceSettings(tx);
  const week = resolveWeek(opts.refDate, today, settings.weekStartDay);
  const res = await tx.execute<{ id: string | null }>(
    sql`select public.app_attendance_self_employee() as id`,
  );
  const employeeId = res.rows[0]?.id ?? null;
  if (!employeeId) {
    return {
      linkedEmployeeId: null,
      timezone: tenant.timezone,
      today,
      week,
      summary: null,
      flexible: false,
    };
  }
  const rows = await loadRecords(tx, [employeeId], week.start, week.end);
  const { summary, flexible } = summarizeFor(rows, week, now, tenant.timezone);
  return {
    linkedEmployeeId: employeeId,
    timezone: tenant.timezone,
    today,
    week,
    summary,
    flexible,
  };
}

export type TeamTodayStatus = "working" | "done" | "not_in";

export type TeamMemberStatus = {
  employeeId: string;
  empNo: string;
  name: string;
  orgName: string;
  today: TeamTodayStatus;
  todayClockInAt: Date | null;
  todayClockOutAt: Date | null;
  flexible: boolean;
  // 이번에 보는 주의 지각·조퇴 횟수(2-1e L5)
  lateDays: number;
  earlyDays: number;
  summary: WeeklySummary;
};

export type TeamOrgSummary = {
  orgId: string | null;
  orgName: string;
  headcount: number;
  workingNow: number;
  avgWorkedMinutes: number;
  notice: number;
  warning: number;
  critical: number;
};

export type TeamAlertCounts = { notice: number; warning: number; critical: number };

export type TeamAttendanceStatus =
  | { access: "none"; reason: string }
  | {
      access: "detail" | "summary";
      timezone: string;
      today: string;
      week: AttendanceWeek;
      // 리더·HR 범위 팀원(경영진 전용 요약 모드에서는 항상 빈 배열)
      members: TeamMemberStatus[];
      // 경영진·전사 HR은 전사, 그 외는 본인 범위 조직별 요약
      orgSummary: TeamOrgSummary[];
      companyWide: boolean;
      alertCounts: TeamAlertCounts;
      truncated: boolean;
    };

type CandidateRow = {
  id: string;
  emp_no: string;
  name: string;
  org_id: string | null;
  in_detail: boolean;
};

export async function getTeamAttendanceStatus(
  tx: Tx,
  opts: { now?: Date; refDate?: string } = {},
): Promise<TeamAttendanceStatus> {
  await requireAttendanceSubscription(tx);
  const roleRes = await tx.execute<{ hr: boolean; hr_all: boolean; exec: boolean }>(sql`
    select public.app_has_role('hr') as hr,
           public.app_has_role('hr', true) as hr_all,
           public.app_has_role('executive') as exec
  `);
  const roles = roleRes.rows[0] ?? { hr: false, hr_all: false, exec: false };

  // 화면 표시용 후보: RLS 조회 범위(app_visible_employees) 안의 재직·휴직 확정 사원.
  // 경영진은 조회 범위가 전사이므로 리더·HR 범위만 상세(in_detail)로 표시한다.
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
    select e.id, e.emp_no, e.name,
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
    limit ${MAX_TEAM_MEMBERS + 1}
  `);
  const truncated = candRes.rows.length > MAX_TEAM_MEMBERS;
  const candidates = candRes.rows.slice(0, MAX_TEAM_MEMBERS);
  const detailRows = candidates.filter((r) => r.in_detail);
  const companyWide = Boolean(roles.exec || roles.hr_all);

  if (!roles.hr && !companyWide && detailRows.length === 0) {
    return {
      access: "none",
      reason: "팀 근태 현황은 조직장(리더)·HR 담당자·경영진만 볼 수 있습니다.",
    };
  }

  const now = opts.now ?? new Date();
  const tenant = await getTenant(tx);
  const today = localDateInTimezone(now, tenant.timezone);
  const settings = await getAttendanceSettings(tx);
  const week = resolveWeek(opts.refDate, today, settings.weekStartDay);
  const yesterday = addDays(today, -1);

  const summarySet = companyWide ? candidates : detailRows;
  const ids = summarySet.map((r) => r.id);
  // 과거·미래 주는 해당 7일만 조회하고, 현재 주일 때만 어제 자정 넘김 미퇴근 판정을 위해 최대 8일 조회한다.
  const from = week.isCurrent && yesterday < week.start ? yesterday : week.start;
  const to = week.isCurrent && today > week.end ? today : week.end;
  const records = await loadRecords(tx, ids, from, to);
  const byEmployee = new Map<string, RecordRow[]>();
  for (const r of records) {
    const list = byEmployee.get(r.employeeId);
    if (list) list.push(r);
    else byEmployee.set(r.employeeId, [r]);
  }
  const orgNames = await loadOrgNames(tx);
  // 지각·조퇴는 개인을 볼 수 있는 범위에서만 계산한다(경영진 요약에는 없음).
  const detailIds = new Set(detailRows.map((r) => r.id));
  const punctuality = await loadPunctuality(
    tx,
    records.filter((r) => detailIds.has(r.employeeId) && r.workDate >= week.start),
    tenant.timezone,
  );
  const nowMs = now.getTime();

  const computed = summarySet.map((cand) => {
    const rows = byEmployee.get(cand.id) ?? [];
    const { summary, flexible } = summarizeFor(rows, week, now, tenant.timezone);
    const open = week.isCurrent
      ? rows.find((r) => {
          if ((r.workDate !== today && r.workDate !== yesterday) || !r.clockInAt || r.clockOutAt) {
            return false;
          }
          const elapsed = nowMs - r.clockInAt.getTime();
          return elapsed >= 0 && elapsed <= 24 * 60 * 60_000;
        })
      : undefined;
    const todayRow = week.isCurrent ? (rows.find((r) => r.workDate === today) ?? null) : null;
    const todayStatus: TeamTodayStatus = open
      ? "working"
      : todayRow?.clockOutAt
        ? "done"
        : "not_in";
    return {
      cand,
      member: {
        employeeId: cand.id,
        empNo: cand.emp_no,
        name: cand.name,
        orgName: (cand.org_id && orgNames.get(cand.org_id)) || "소속 없음",
        today: todayStatus,
        todayClockInAt: open?.clockInAt ?? todayRow?.clockInAt ?? null,
        todayClockOutAt: open ? null : (todayRow?.clockOutAt ?? null),
        flexible,
        lateDays: rows.filter((r) => (punctuality.get(r.id)?.lateMinutes ?? 0) > 0).length,
        earlyDays: rows.filter((r) => (punctuality.get(r.id)?.earlyMinutes ?? 0) > 0).length,
        summary,
      } satisfies TeamMemberStatus,
    };
  });

  const members = computed
    .filter((c) => c.cand.in_detail)
    .map((c) => c.member)
    .sort(
      (a, b) =>
        LEVEL_ORDER[b.summary.level] - LEVEL_ORDER[a.summary.level] ||
        b.summary.workedMinutes - a.summary.workedMinutes ||
        a.empNo.localeCompare(b.empNo),
    );

  const orgMap = new Map<string, TeamOrgSummary & { total: number }>();
  for (const { cand, member } of computed) {
    const key = cand.org_id ?? "none";
    const org =
      orgMap.get(key) ??
      ({
        orgId: cand.org_id,
        orgName: member.orgName,
        headcount: 0,
        workingNow: 0,
        avgWorkedMinutes: 0,
        notice: 0,
        warning: 0,
        critical: 0,
        total: 0,
      } satisfies TeamOrgSummary & { total: number });
    org.headcount++;
    org.total += member.summary.workedMinutes;
    if (member.today === "working") org.workingNow++;
    if (member.summary.level !== "ok") org[member.summary.level]++;
    orgMap.set(key, org);
  }
  const orgSummary = [...orgMap.values()]
    .map(({ total, ...org }) => ({
      ...org,
      avgWorkedMinutes: org.headcount ? Math.round(total / org.headcount) : 0,
    }))
    .sort(
      (a, b) =>
        b.critical - a.critical || b.warning - a.warning || a.orgName.localeCompare(b.orgName),
    );

  // 상단 알림 합계는 항상 orgSummary 집계 대상(companyWide이면 전사, 그 외 본인 상세 범위)과 일치시킨다.
  const alertCounts: TeamAlertCounts = { notice: 0, warning: 0, critical: 0 };
  for (const org of orgSummary) {
    alertCounts.notice += org.notice;
    alertCounts.warning += org.warning;
    alertCounts.critical += org.critical;
  }

  const access = roles.hr || detailRows.length > 0 ? "detail" : "summary";
  return {
    access,
    timezone: tenant.timezone,
    today,
    week,
    // 요약 모드(경영진 전용)에서는 개인 식별 정보를 반환하지 않는다
    members: access === "detail" ? members : [],
    orgSummary,
    companyWide,
    alertCounts,
    truncated,
  };
}
