import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  formatTimeInTimezone,
  listCorrectionRequests,
  listPendingPlaceChecks,
  localDateInTimezone,
} from "@/modules/attendance";
import { hasPermission, myEmployeeId, withSession } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { requireSession } from "../../../session";
import {
  CancelCorrectionButton,
  CorrectionRequestForm,
  DecideCorrectionForm,
  DecidePlaceCheckForm,
  HrManualEditForm,
} from "./forms";

export const dynamic = "force-dynamic";

const STATUS_LABELS: Record<string, string> = {
  pending: "승인 대기",
  approved: "승인됨",
  rejected: "반려됨",
  cancelled: "취소됨",
};

export default async function AttendanceCorrectionsPage() {
  const session = await requireSession();
  const res = await withSession(getDb(), session, async (tx) => {
    try {
      const tenant = await getTenant(tx);
      const today = localDateInTimezone(new Date(), tenant.timezone);
      const employeeId = await myEmployeeId(tx);
      const isHr = await hasPermission(tx, "hr");
      const mine = await listCorrectionRequests(tx, { scope: "mine" });
      const approvals = await listCorrectionRequests(tx, { scope: "pending_approvals" });
      const placeChecks = await listPendingPlaceChecks(tx);
      let hrEmployees: Array<{ id: string; empNo: string; name: string }> = [];
      if (isHr) {
        const picker = await tx.execute<{ id: string; emp_no: string; name: string }>(
          sql`select id, emp_no, name from public.employees where registered and public.app_attendance_hr(id) order by emp_no limit 200`,
        );
        hrEmployees = picker.rows.map((r) => ({ id: r.id, empNo: r.emp_no, name: r.name }));
      }
      return {
        ok: true as const,
        timezone: tenant.timezone,
        today,
        employeeId,
        isHr,
        mine,
        approvals,
        placeChecks,
        hrEmployees,
      };
    } catch {
      return { ok: false as const };
    }
  });

  if (!res.ok) {
    return (
      <p className="alert">근태 정정 정보를 조회할 수 없습니다. 구독·권한 상태를 확인하세요.</p>
    );
  }
  const data = res;
  if (!data.employeeId && !data.isHr && data.approvals.length + data.placeChecks.length === 0) {
    return (
      <section className="panel">
        <h2>정정 요청·승인</h2>
        <p className="muted">
          사원 정보와 연결되어 있지 않고 담당 정정 승인 권한도 없어 표시할 항목이 없습니다.
        </p>
      </section>
    );
  }

  return (
    <>
      {data.employeeId && (
        <section className="panel">
          <h2>내 근태 정정 요청</h2>
          <p className="muted">
            퇴근 누락이나 출퇴근 시각 오입력은 사유와 함께 요청하면 소속 리더 또는 담당 HR 승인 후
            반영됩니다.
          </p>
          <CorrectionRequestForm defaultDate={data.today} />
        </section>
      )}

      {data.placeChecks.length > 0 && (
        <section className="panel" id="place-checks">
          <h2>출퇴근 장소 사유 승인 대기 ({data.placeChecks.length})</h2>
          <p className="muted">
            사업장에서 체크했는지 확인되지 않아 사유를 적은 기록입니다. 반려해도 출퇴근 시각은
            지워지지 않습니다.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>사번</th>
                  <th>이름</th>
                  <th>체크</th>
                  <th>사유</th>
                  <th>처리</th>
                </tr>
              </thead>
              <tbody>
                {data.placeChecks.map((check) => (
                  <tr key={check.id}>
                    <td className="nowrap">{check.empNo}</td>
                    <td className="nowrap">{check.name}</td>
                    <td className="nowrap">
                      {check.workDate} {check.kind === "clock_in" ? "출근" : "퇴근"}{" "}
                      {formatTimeInTimezone(
                        check.kind === "clock_in" ? check.clockInAt : check.clockOutAt,
                        data.timezone,
                      )}
                    </td>
                    <td>{check.reason}</td>
                    <td>
                      <DecidePlaceCheckForm checkId={check.id} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data.approvals.length > 0 && (
        <section className="panel">
          <h2>승인 대기 정정 요청 ({data.approvals.length})</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>사번</th>
                  <th>근무일</th>
                  <th>기존 시각</th>
                  <th>요청 시각</th>
                  <th>사유</th>
                  <th>처리</th>
                </tr>
              </thead>
              <tbody>
                {data.approvals.map(({ request, empNo }) => (
                  <tr key={request.id}>
                    <td className="nowrap">{empNo}</td>
                    <td className="nowrap">{request.workDate}</td>
                    <td className="nowrap">
                      {formatTimeInTimezone(request.previousClockInAt, data.timezone)} ~{" "}
                      {formatTimeInTimezone(request.previousClockOutAt, data.timezone)}
                    </td>
                    <td className="nowrap">
                      {formatTimeInTimezone(request.requestedClockInAt, data.timezone)} ~{" "}
                      {formatTimeInTimezone(request.requestedClockOutAt, data.timezone)}
                    </td>
                    <td>{request.reason}</td>
                    <td>
                      <DecideCorrectionForm requestId={request.id} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data.employeeId && (
        <section className="panel">
          <h2>내 정정 요청 내역</h2>
          {data.mine.length === 0 ? (
            <p className="empty">제출한 정정 요청이 없습니다.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>근무일</th>
                    <th>요청 시각</th>
                    <th>사유</th>
                    <th>상태</th>
                    <th>처리 메모</th>
                    <th>동작</th>
                  </tr>
                </thead>
                <tbody>
                  {data.mine.map(({ request }) => (
                    <tr key={request.id}>
                      <td className="nowrap">{request.workDate}</td>
                      <td className="nowrap">
                        {formatTimeInTimezone(request.requestedClockInAt, data.timezone)} ~{" "}
                        {formatTimeInTimezone(request.requestedClockOutAt, data.timezone)}
                      </td>
                      <td>{request.reason}</td>
                      <td>
                        <span className="badge">
                          {STATUS_LABELS[request.status] ?? request.status}
                        </span>
                      </td>
                      <td>{request.decisionNote ?? "—"}</td>
                      <td>
                        {request.status === "pending" ? (
                          <CancelCorrectionButton requestId={request.id} />
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {data.isHr && (
        <section className="panel">
          <h2>HR 근태 기록 직접 수정</h2>
          <p className="muted">
            담당 범위 내 사원의 출퇴근 기록을 사유와 함께 직접 반영합니다(원본 시각과 사유가 감사
            로그에 기록됩니다).
          </p>
          <HrManualEditForm employees={data.hrEmployees} defaultDate={data.today} />
        </section>
      )}
    </>
  );
}
