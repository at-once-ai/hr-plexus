import Link from "next/link";
import { getDb } from "@/db/client";
import { isCalendarDate } from "@/lib/input";
import {
  addDays,
  formatDurationMinutes,
  formatTimeInTimezone,
  getTeamAttendanceStatus,
  type TeamTodayStatus,
  WEEKLY_LEVEL_BADGE,
  WEEKLY_LEVEL_LABELS,
} from "@/modules/attendance";
import { withSession } from "@/modules/auth";
import { requireSession } from "../../../session";

export const dynamic = "force-dynamic";

const TODAY_LABELS: Record<TeamTodayStatus, string> = {
  working: "근무 중",
  done: "퇴근",
  not_in: "출근 전·미출근",
};

const TODAY_BADGE: Record<TeamTodayStatus, string> = {
  working: "badge success",
  done: "badge",
  not_in: "badge info",
};

export default async function AttendanceTeamPage({
  searchParams,
}: {
  searchParams: Promise<{ week?: string }>;
}) {
  const session = await requireSession();
  const params = await searchParams;
  const refDate =
    isCalendarDate(params.week) && params.week >= "1970-01-01" && params.week <= "2100-12-31"
      ? params.week
      : undefined;
  const result = await withSession(getDb(), session, async (tx) => {
    try {
      return { ok: true as const, value: await getTeamAttendanceStatus(tx, { refDate }) };
    } catch {
      return { ok: false as const };
    }
  });

  if (!result.ok) {
    return (
      <p className="alert">팀 근태 현황을 조회할 수 없습니다. 권한과 구독 상태를 확인하세요.</p>
    );
  }
  const data = result.value;
  if (data.access === "none") {
    return (
      <section className="panel">
        <h2>팀 현황</h2>
        <p className="muted">{data.reason}</p>
      </section>
    );
  }

  const prevWeek = addDays(data.week.start, -7);
  const nextWeek = addDays(data.week.start, 7);
  const { alertCounts } = data;

  return (
    <>
      <section className="panel" aria-labelledby="team-week-heading">
        <h2 id="team-week-heading">
          {data.companyWide ? "전사 주 52시간 현황" : "주 52시간 현황"} ({data.week.start} ~{" "}
          {data.week.end})
        </h2>
        <nav className="row" aria-label="주 이동">
          {data.week.start > "1970-01-08" ? (
            <Link href={`/attendance/team?week=${prevWeek}`}>← 이전 주</Link>
          ) : null}
          {data.week.isCurrent ? null : <Link href="/attendance/team">이번 주</Link>}
          {data.week.end < data.today ? (
            <Link href={`/attendance/team?week=${nextWeek}`}>다음 주 →</Link>
          ) : null}
        </nav>
        {alertCounts.critical > 0 ? (
          <p className="alert danger" role="alert">
            52시간에 도달한 인원이 {alertCounts.critical}명 있습니다. 추가 근무 배정을 조정해
            주세요.
          </p>
        ) : null}
        <p>
          <span className={WEEKLY_LEVEL_BADGE.critical}>52시간 도달 {alertCounts.critical}명</span>{" "}
          <span className={WEEKLY_LEVEL_BADGE.warning}>48시간 이상 {alertCounts.warning}명</span>{" "}
          <span className={WEEKLY_LEVEL_BADGE.notice}>45시간 이상 {alertCounts.notice}명</span>
        </p>
        {data.truncated ? (
          <p className="alert warning">대상 인원이 많아 앞쪽 2,000명까지만 집계했습니다.</p>
        ) : null}
        <p className="muted">
          근무 중 시간은 실시간으로 포함되며, 휴일 근로를 포함한 주간 실근로 기준의 규칙 기반
          계산입니다(법률 판단 아님).
        </p>
      </section>

      {data.access === "detail" ? (
        <section className="panel" aria-labelledby="team-members-heading">
          <h2 id="team-members-heading">팀원별 현황</h2>
          {data.members.length === 0 ? (
            <p className="empty">조회 범위에 해당하는 팀원이 없습니다.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>사번</th>
                    <th>이름</th>
                    <th>소속</th>
                    {data.week.isCurrent ? <th>오늘</th> : null}
                    <th>주간 실근로</th>
                    <th>주 40시간 초과</th>
                    <th>야간 / 휴일</th>
                    <th>지각 / 조퇴</th>
                    <th>단계</th>
                  </tr>
                </thead>
                <tbody>
                  {data.members.map((m) => (
                    <tr key={m.employeeId}>
                      <td className="nowrap">{m.empNo}</td>
                      <td className="nowrap">{m.name}</td>
                      <td>{m.orgName}</td>
                      {data.week.isCurrent ? (
                        <td className="nowrap">
                          <span className={TODAY_BADGE[m.today]}>{TODAY_LABELS[m.today]}</span>{" "}
                          {m.todayClockInAt
                            ? `${formatTimeInTimezone(m.todayClockInAt, data.timezone)}~${
                                m.todayClockOutAt
                                  ? formatTimeInTimezone(m.todayClockOutAt, data.timezone)
                                  : ""
                              }`
                            : null}
                        </td>
                      ) : null}
                      <td className="nowrap">
                        <strong>{formatDurationMinutes(m.summary.workedMinutes)}</strong>
                        {m.summary.workingNow ? <span className="muted"> (실시간)</span> : null}
                      </td>
                      <td className="nowrap">{formatDurationMinutes(m.summary.over40Minutes)}</td>
                      <td className="nowrap">
                        {formatDurationMinutes(m.summary.nightMinutes)} /{" "}
                        {formatDurationMinutes(m.summary.holidayMinutes)}
                      </td>
                      <td className="nowrap">
                        {m.flexible ? "—" : `${m.lateDays}회 / ${m.earlyDays}회`}
                      </td>
                      <td className="nowrap">
                        <span className={WEEKLY_LEVEL_BADGE[m.summary.level]}>
                          {WEEKLY_LEVEL_LABELS[m.summary.level]}
                        </span>
                        {m.flexible ? <span className="muted"> · 선택적(정산 평균)</span> : null}
                        {m.summary.staleOpenDays > 0 ? (
                          <span className="badge warning">퇴근 누락 {m.summary.staleOpenDays}</span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      <section className="panel" aria-labelledby="team-org-heading">
        <h2 id="team-org-heading">
          {data.companyWide ? "전사 조직별 요약" : "조직별 요약"}
          {data.access === "summary" ? " (읽기 전용)" : ""}
        </h2>
        {data.orgSummary.length === 0 ? (
          <p className="empty">집계할 인원이 없습니다.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>조직</th>
                  <th>인원</th>
                  {data.week.isCurrent ? <th>근무 중</th> : null}
                  <th>평균 주간 실근로</th>
                  <th>45시간 이상</th>
                  <th>48시간 이상</th>
                  <th>52시간 도달</th>
                </tr>
              </thead>
              <tbody>
                {data.orgSummary.map((o) => (
                  <tr key={o.orgId ?? "none"}>
                    <td>{o.orgName}</td>
                    <td className="nowrap">{o.headcount}명</td>
                    {data.week.isCurrent ? <td className="nowrap">{o.workingNow}명</td> : null}
                    <td className="nowrap">{formatDurationMinutes(o.avgWorkedMinutes)}</td>
                    <td className="nowrap">{o.notice}명</td>
                    <td className="nowrap">{o.warning}명</td>
                    <td className="nowrap">
                      {o.critical > 0 ? (
                        <span className="badge danger">{o.critical}명</span>
                      ) : (
                        "0명"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
