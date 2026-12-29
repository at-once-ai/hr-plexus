import { Fragment } from "react";
import { getDb } from "@/db/client";
import {
  CHECK_PLACE_LABELS,
  clockPanelState,
  formatDurationMinutes,
  formatMinuteOfDay,
  formatTimeInTimezone,
  getMyAttendanceOverview,
  getMyWeeklySummary,
  listMyLocationUsages,
  localDateInTimezone,
  PLACE_CHECK_STATUS_LABELS,
  PLACE_RULE_HELP,
  PLACE_RULE_LABELS,
  WEEKDAY_LABELS,
  WORK_TYPE_KIND_LABELS,
} from "@/modules/attendance";
import { withSession } from "@/modules/auth";
import { requireSession } from "../../session";
import { ClockPanel } from "./clock-panel";
import { LocationConsentPanel } from "./location-consent";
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
        usages: await listMyLocationUsages(tx),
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

  const clock = clockPanelState(overview);
  const { place, settlement } = overview;

  return (
    <>
      <ClockPanel
        state={clock}
        openClockInLabel={
          clock.openClockInAt ? formatTimeInTimezone(clock.openClockInAt, clock.timezone) : null
        }
      />

      <section className="panel">
        <h2>적용 근무 유형 ({overview.today})</h2>
        {overview.workType ? (
          <p>
            <span className="badge">{WORK_TYPE_KIND_LABELS[overview.workType.kind]}</span>{" "}
            <strong>{overview.workType.name}</strong> ({overview.workType.code}) ·{" "}
            {overview.workType.workDays.map((d) => WEEKDAY_LABELS[d]).join("·")} ·{" "}
            {formatMinuteOfDay(overview.assignedStartMinute ?? overview.workType.startMinute)} ~{" "}
            {formatMinuteOfDay(
              overview.workType.endMinute +
                (overview.assignedStartMinute ?? overview.workType.startMinute) -
                overview.workType.startMinute,
            )}
            {overview.workType.autoBreakStatutory ? " · 법정 휴게 자동 적용" : ""}
          </p>
        ) : (
          <p className="muted">
            아직 배정된 근무 유형이 없습니다. 기본 규칙(월~금, 4시간 30분·8시간 60분 휴게)으로
            집계됩니다.
          </p>
        )}
        {place && (
          <p>
            <span className="badge">{PLACE_RULE_LABELS[place.rule]}</span>{" "}
            {PLACE_RULE_HELP[place.rule]}
          </p>
        )}
        {settlement && (
          <p>
            정산 기간 {settlement.start} ~ {settlement.end} · 총 근로{" "}
            <strong>{formatDurationMinutes(settlement.workedMinutes)}</strong>{" "}
            <span className="muted">
              (주 40시간 기준 {settlement.weeks * 40}시간, 퇴근까지 기록한 날만 더합니다)
            </span>
          </p>
        )}
      </section>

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
                  <th>지각 / 조퇴</th>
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
                    <td className="nowrap">
                      {row.punctuality
                        ? `${row.punctuality.lateMinutes ? formatDurationMinutes(row.punctuality.lateMinutes) : "없음"} / ${row.punctuality.earlyMinutes ? formatDurationMinutes(row.punctuality.earlyMinutes) : "없음"}`
                        : "—"}
                    </td>
                    <td>
                      {row.placeChecks.map((check) => {
                        const word = check.kind === "clock_in" ? "출근" : "퇴근";
                        if (check.status !== "none") {
                          return (
                            <Fragment key={check.id}>
                              <span
                                className={check.status === "approved" ? "badge" : "badge warning"}
                              >
                                {word} {PLACE_CHECK_STATUS_LABELS[check.status]}
                              </span>
                              {check.decisionNote ? (
                                <span className="field-help"> {check.decisionNote}</span>
                              ) : null}
                            </Fragment>
                          );
                        }
                        return check.place && check.place !== "office" ? (
                          <span key={check.id} className="badge">
                            {word} {CHECK_PLACE_LABELS[check.place]}
                          </span>
                        ) : null;
                      })}{" "}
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
      {place && (place.location || place.consent) && (
        <LocationConsentPanel
          consent={place.consent}
          available={place.location}
          usages={data.usages.map((usage) => ({
            id: usage.id,
            when: `${localDateInTimezone(usage.usedAt, overview.timezone)} ${formatTimeInTimezone(usage.usedAt, overview.timezone)}`,
            purpose: usage.purpose === "clock_in" ? "출근 체크" : "퇴근 체크",
            result: usage.matched ? "사업장 반경 안" : "반경 밖",
          }))}
        />
      )}
    </>
  );
}
