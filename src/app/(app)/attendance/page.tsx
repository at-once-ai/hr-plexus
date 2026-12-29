import { getDb } from "@/db/client";
import {
  formatDurationMinutes,
  formatMinuteOfDay,
  formatTimeInTimezone,
  getMyAttendanceOverview,
  getMyWeeklySummary,
  WEEKDAY_LABELS,
  WORK_TYPE_KIND_LABELS,
} from "@/modules/attendance";
import { withSession } from "@/modules/auth";
import { requireSession } from "../../session";
import { ClockPanel } from "./clock-panel";
import { WeeklyCard } from "./weekly-card";

export const dynamic = "force-dynamic";

export default async function AttendancePage() {
  const session = await requireSession();
  const data = await withSession(getDb(), session, async (tx) => {
    try {
      const now = new Date();
      return {
        ok: true as const,
        value: await getMyAttendanceOverview(tx, now),
        weekly: await getMyWeeklySummary(tx, { now }),
      };
    } catch {
      return { ok: false as const };
    }
  });

  if (!data.ok) {
    return (
      <p className="alert">근태 정보를 조회할 수 없습니다. 사원 계정 연결 및 권한을 확인하세요.</p>
    );
  }

  const overview = data.value;
  if (!overview.linkedEmployeeId) {
    return (
      <section className="panel">
        <h2>내 출퇴근</h2>
        <p className="muted">
          사원 정보와 연결되지 않은 계정입니다. 상단 탭에서 승인 대기 정정 요청이나 근무 유형·설정을
          확인하세요.
        </p>
      </section>
    );
  }

  const canClockOut = Boolean(overview.openRecord);
  const canClockIn = !canClockOut && !overview.todayRecord;

  return (
    <>
      <section className="panel">
        <h2>적용 근무 유형 ({overview.today})</h2>
        {overview.workType ? (
          <p>
            <span className="badge">{WORK_TYPE_KIND_LABELS[overview.workType.kind]}</span>{" "}
            <strong>{overview.workType.name}</strong> ({overview.workType.code}) ·{" "}
            {overview.workType.workDays.map((d) => WEEKDAY_LABELS[d]).join("·")} ·{" "}
            {formatMinuteOfDay(overview.workType.startMinute)} ~{" "}
            {formatMinuteOfDay(overview.workType.endMinute)}
            {overview.workType.autoBreakStatutory ? " · 법정 휴게 자동 적용" : ""}
          </p>
        ) : (
          <p className="muted">
            아직 배정된 근무 유형이 없습니다. 기본 규칙(월~금, 4시간 30분·8시간 60분 휴게)으로
            집계됩니다.
          </p>
        )}
      </section>

      <ClockPanel
        canClockIn={canClockIn}
        canClockOut={canClockOut}
        openWorkDate={overview.openRecord?.workDate ?? null}
        openClockInLabel={
          overview.openRecord
            ? formatTimeInTimezone(overview.openRecord.clockInAt, overview.timezone)
            : null
        }
        ipRestrictionEnabled={overview.settings.ipRestrictionEnabled}
        locationRestrictionEnabled={overview.settings.locationRestrictionEnabled}
      />

      <WeeklyCard data={data.weekly} />

      <section className="panel">
        <h2>최근 14일 출퇴근 기록</h2>
        {overview.recentRecords.length === 0 ? (
          <p className="empty">아직 기록된 출퇴근 내역이 없습니다.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>근무일</th>
                  <th>출근</th>
                  <th>퇴근</th>
                  <th>휴게</th>
                  <th>실근로</th>
                  <th>소정 / 연장</th>
                  <th>야간 / 휴일</th>
                  <th>확인</th>
                </tr>
              </thead>
              <tbody>
                {overview.recentRecords.map((row) => (
                  <tr key={row.id}>
                    <td className="nowrap">{row.workDate}</td>
                    <td className="nowrap">
                      {formatTimeInTimezone(row.clockInAt, overview.timezone)}
                    </td>
                    <td className="nowrap">
                      {formatTimeInTimezone(row.clockOutAt, overview.timezone)}
                    </td>
                    <td className="nowrap">{formatDurationMinutes(row.appliedBreakMinutes)}</td>
                    <td className="nowrap">
                      <strong>{formatDurationMinutes(row.workedMinutes)}</strong>
                    </td>
                    <td className="nowrap">
                      {formatDurationMinutes(row.regularMinutes)} /{" "}
                      {formatDurationMinutes(row.overtimeMinutes)}
                    </td>
                    <td className="nowrap">
                      {formatDurationMinutes(row.nightMinutes)} /{" "}
                      {formatDurationMinutes(row.holidayMinutes)}
                    </td>
                    <td>
                      {row.ipVerified ? <span className="badge">IP확인</span> : null}{" "}
                      {row.locationVerified ? (
                        <span className="badge">{row.locationLabel ?? "위치확인"}</span>
                      ) : null}
                      {row.clockInSource === "hr_manual" ? (
                        <span className="badge">HR수정</span>
                      ) : row.clockInSource === "correction" ? (
                        <span className="badge">정정승인</span>
                      ) : null}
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
