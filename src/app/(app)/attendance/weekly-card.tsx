import {
  formatDurationMinutes,
  type MyWeeklyStatus,
  WEEKLY_LEVEL_BADGE,
  WEEKLY_LEVEL_LABELS,
  WEEKLY_LIMITS,
} from "@/modules/attendance";

// 2-1b 본인 주 52시간 카드(A4): 실시간 누적·단계 알림(앱 내, 무료)
export function WeeklyCard({ data }: { data: MyWeeklyStatus }) {
  const s = data.summary;
  if (!s) return null;
  const capped = Math.min(s.workedMinutes, WEEKLY_LIMITS.limitMinutes);
  return (
    <section className="panel" aria-labelledby="weekly-heading">
      <h2 id="weekly-heading">
        이번 주 근로시간 ({data.week.start} ~ {data.week.end})
      </h2>
      {s.level === "critical" ? (
        <p className="alert danger" role="alert">
          이번 주 실근로가 52시간에 도달했습니다({formatDurationMinutes(s.workedMinutes)}). 추가
          근무 전 조직장·HR과 일정을 조정해 주세요.
        </p>
      ) : s.level === "warning" ? (
        <p className="alert warning" role="status">
          이번 주 실근로가 48시간을 넘었습니다. 52시간까지{" "}
          {formatDurationMinutes(s.remainingTo52Minutes)} 남았습니다.
        </p>
      ) : s.level === "notice" ? (
        <p className="notice" role="status">
          이번 주 실근로가 45시간을 넘었습니다. 52시간까지{" "}
          {formatDurationMinutes(s.remainingTo52Minutes)} 남았습니다.
        </p>
      ) : null}
      <p>
        <span className={WEEKLY_LEVEL_BADGE[s.level]}>{WEEKLY_LEVEL_LABELS[s.level]}</span>{" "}
        <strong>{formatDurationMinutes(s.workedMinutes)}</strong> / 52시간
        {s.workingNow ? (
          <span className="muted">
            {" "}
            · 근무 중 {formatDurationMinutes(s.liveMinutes)} 포함(실시간)
          </span>
        ) : null}
      </p>
      <progress
        className="attendance-progress"
        max={WEEKLY_LIMITS.limitMinutes}
        value={capped}
        aria-label="주 52시간 대비 이번 주 실근로"
      />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>소정</th>
              <th>일 8시간 초과</th>
              <th>주 40시간 초과(연장 12시간 대상)</th>
              <th>야간</th>
              <th>휴일</th>
              <th>근무일</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="nowrap">{formatDurationMinutes(s.regularMinutes)}</td>
              <td className="nowrap">{formatDurationMinutes(s.dailyOvertimeMinutes)}</td>
              <td className="nowrap">{formatDurationMinutes(s.over40Minutes)} / 12시간</td>
              <td className="nowrap">{formatDurationMinutes(s.nightMinutes)}</td>
              <td className="nowrap">{formatDurationMinutes(s.holidayMinutes)}</td>
              <td className="nowrap">{s.recordedDays}일</td>
            </tr>
          </tbody>
        </table>
      </div>
      {s.staleOpenDays > 0 ? (
        <p className="alert warning">
          24시간이 지나도록 퇴근 체크가 없는 기록 {s.staleOpenDays}건은 집계에서 제외했습니다. 정정
          요청을 해 주세요.
        </p>
      ) : null}
      {data.flexible ? (
        <p className="muted">
          선택적 근로시간제는 정산 기간 평균으로 판단하므로 주별 수치는 참고용입니다.
        </p>
      ) : null}
      <p className="muted">
        휴일 근로를 포함한 주간 실근로 기준의 규칙 기반 계산이며 법률 판단이 아닙니다.
      </p>
    </section>
  );
}
