import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  formatLeaveDays,
  getMyLeaveOverview,
  LEAVE_STATUS_BADGE,
  LEAVE_STATUS_LABELS,
  LEAVE_UNIT_LABELS,
  listLeaveRequests,
  listLeaveTypes,
} from "@/modules/attendance";
import { hasPermission, withSession } from "@/modules/auth";
import { requireSession } from "../../../session";
import {
  AdjustAnnualLeaveForm,
  CancelLeaveButton,
  CreateLeaveTypeForm,
  DecideLeaveForm,
  HrLeaveSyncButtons,
  LeaveRequestForm,
  ToggleLeaveTypeButton,
} from "./forms";

export const dynamic = "force-dynamic";

export default async function AttendanceLeavePage() {
  const session = await requireSession();
  const result = await withSession(getDb(), session, async (tx) => {
    try {
      const overview = await getMyLeaveOverview(tx);
      const pendingApprovals = await listLeaveRequests(tx, { scope: "pending_approvals" });
      const isHrAll = await hasPermission(tx, "hr.all");
      const isHr = await hasPermission(tx, "hr");
      const allTypes = isHrAll ? await listLeaveTypes(tx, true) : [];
      const hrEmployees = isHr
        ? (
            await tx.execute<{ id: string; emp_no: string; name: string }>(sql`
              select e.id, e.emp_no, e.name
              from public.employees e
              where e.registered and public.app_attendance_hr(e.id)
              order by e.emp_no
              limit 500
            `)
          ).rows.map((r) => ({ id: r.id, empNo: r.emp_no, name: r.name }))
        : [];
      return {
        ok: true as const,
        overview,
        pendingApprovals,
        isHrAll,
        isHr,
        allTypes,
        hrEmployees,
      };
    } catch {
      return { ok: false as const };
    }
  });

  if (!result.ok) {
    return (
      <p className="alert">휴가·연차 정보를 조회할 수 없습니다. 권한과 구독 상태를 확인하세요.</p>
    );
  }

  const { overview, pendingApprovals, isHrAll, isHr, allTypes, hrEmployees } = result;
  const yearEnd = `${overview.asOfDate.slice(0, 4)}-12-31`;

  return (
    <>
      {overview.linkedEmployeeId && overview.balance ? (
        <section className="panel" aria-labelledby="my-leave-balance">
          <h2 id="my-leave-balance">
            내 연차 현황 ({overview.asOfDate} 기준 ·{" "}
            {overview.annualLeaveBasis === "fiscal_year" ? "회계연도 기준" : "입사일 기준"})
          </h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>유효 부여</th>
                  <th>사용</th>
                  <th>승인 대기</th>
                  <th>잔여 연차</th>
                  <th>소멸 완료</th>
                  <th>가장 빠른 소멸일</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="nowrap">
                    {formatLeaveDays(overview.balance.activeGrantedTenths)}
                  </td>
                  <td className="nowrap">{formatLeaveDays(overview.balance.usedTenths)}</td>
                  <td className="nowrap">{formatLeaveDays(overview.balance.pendingTenths)}</td>
                  <td className="nowrap">
                    <strong>{formatLeaveDays(overview.balance.remainingTenths)}</strong>
                  </td>
                  <td className="nowrap">{formatLeaveDays(overview.balance.expiredTenths)}</td>
                  <td className="nowrap">{overview.balance.nextExpiryDate ?? "—"}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="muted">
            근로기준법 제60조 기준 규칙 기반 자동 집계이며 법률 판단이 아닙니다.
          </p>
        </section>
      ) : (
        <section className="panel">
          <h2>내 연차 현황</h2>
          <p className="muted">사원 정보와 연결되지 않은 계정입니다.</p>
        </section>
      )}

      {overview.linkedEmployeeId ? (
        <section className="panel" aria-labelledby="leave-request-heading">
          <h2 id="leave-request-heading">휴가 신청</h2>
          <LeaveRequestForm leaveTypes={overview.leaveTypes} today={overview.asOfDate} />
        </section>
      ) : null}

      {overview.linkedEmployeeId ? (
        <section className="panel" aria-labelledby="my-leave-list">
          <h2 id="my-leave-list">내 휴가 신청 내역</h2>
          {overview.myRequests.length === 0 ? (
            <p className="empty">아직 신청한 휴가 내역이 없습니다.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>유형</th>
                    <th>기간</th>
                    <th>단위 / 일수</th>
                    <th>사유</th>
                    <th>상태</th>
                    <th>관리</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.myRequests.map(({ request, leaveTypeName }) => {
                    const canCancel =
                      request.status === "pending" ||
                      (request.status === "approved" && request.startDate > overview.asOfDate);
                    return (
                      <tr key={request.id}>
                        <td className="nowrap">{leaveTypeName}</td>
                        <td className="nowrap">
                          {request.startDate === request.endDate
                            ? request.startDate
                            : `${request.startDate} ~ ${request.endDate}`}
                        </td>
                        <td className="nowrap">
                          {LEAVE_UNIT_LABELS[request.unit]} · {formatLeaveDays(request.daysTenths)}
                        </td>
                        <td>{request.reason}</td>
                        <td className="nowrap">
                          <span className={LEAVE_STATUS_BADGE[request.status]}>
                            {LEAVE_STATUS_LABELS[request.status]}
                          </span>
                        </td>
                        <td className="nowrap">
                          {canCancel ? <CancelLeaveButton requestId={request.id} /> : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {pendingApprovals.length > 0 ? (
        <section className="panel" aria-labelledby="leave-approvals-heading">
          <h2 id="leave-approvals-heading">승인 대기 휴가 ({pendingApprovals.length}건)</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>사원</th>
                  <th>유형</th>
                  <th>기간 / 일수</th>
                  <th>사유</th>
                  <th>승인 · 반려</th>
                </tr>
              </thead>
              <tbody>
                {pendingApprovals.map(({ request, empNo, employeeName, leaveTypeName }) => (
                  <tr key={request.id}>
                    <td className="nowrap">
                      {employeeName} ({empNo})
                    </td>
                    <td className="nowrap">{leaveTypeName}</td>
                    <td className="nowrap">
                      {request.startDate === request.endDate
                        ? request.startDate
                        : `${request.startDate} ~ ${request.endDate}`}{" "}
                      ({formatLeaveDays(request.daysTenths)})
                    </td>
                    <td>{request.reason}</td>
                    <td>
                      <DecideLeaveForm requestId={request.id} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {isHrAll ? (
        <section className="panel" aria-labelledby="leave-types-heading">
          <h2 id="leave-types-heading">휴가 유형 · 전사 연차 동기화 (전사 HR)</h2>
          <HrLeaveSyncButtons />
          {allTypes.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>코드</th>
                    <th>이름</th>
                    <th>구분</th>
                    <th>반차</th>
                    <th>최대 일수</th>
                    <th>상태</th>
                    <th>관리</th>
                  </tr>
                </thead>
                <tbody>
                  {allTypes.map((t) => (
                    <tr key={t.id}>
                      <td className="nowrap">{t.code}</td>
                      <td className="nowrap">{t.name}</td>
                      <td className="nowrap">
                        {t.isAnnual ? "연차 차감" : "별도 휴가"} · {t.paid ? "유급" : "무급"}
                      </td>
                      <td className="nowrap">{t.allowHalfDay ? "허용" : "불가"}</td>
                      <td className="nowrap">
                        {t.maxDaysPerRequest ? `${t.maxDaysPerRequest}일` : "제한 없음"}
                      </td>
                      <td className="nowrap">
                        <span className={t.active ? "badge success" : "badge"}>
                          {t.active ? "사용 중" : "중지"}
                        </span>
                      </td>
                      <td className="nowrap">
                        <ToggleLeaveTypeButton leaveTypeId={t.id} active={t.active} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <details className="fold">
            <summary>새 휴가 유형 등록</summary>
            <CreateLeaveTypeForm />
          </details>
        </section>
      ) : null}

      {isHr && hrEmployees.length > 0 ? (
        <section className="panel" aria-labelledby="leave-adjust-heading">
          <h2 id="leave-adjust-heading">연차 수동 조정 (HR)</h2>
          <AdjustAnnualLeaveForm
            employees={hrEmployees}
            today={overview.asOfDate}
            yearEnd={yearEnd}
          />
        </section>
      ) : null}
    </>
  );
}
