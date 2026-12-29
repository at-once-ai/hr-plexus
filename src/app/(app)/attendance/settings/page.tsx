import { sql } from "drizzle-orm";
import { attendanceLocationEnabled } from "@/config/env";
import { getDb } from "@/db/client";
import {
  formatMinuteOfDay,
  getAttendanceSettings,
  listPlaceAssignments,
  listWorkAssignments,
  listWorkTypes,
  localDateInTimezone,
  PLACE_RULE_HELP,
  PLACE_RULE_LABELS,
  WEEKDAY_LABELS,
  WORK_TYPE_KIND_LABELS,
} from "@/modules/attendance";
import { hasPermission, withSession } from "@/modules/auth";
import { getTenant } from "@/modules/core-hr";
import { requireSession } from "../../../session";
import {
  AssignPlaceRuleForm,
  AssignWorkTypeForm,
  AttendanceSettingsForm,
  CreateWorkTypeForm,
  ToggleWorkTypeButton,
} from "./forms";

export const dynamic = "force-dynamic";

export default async function AttendanceSettingsPage() {
  const session = await requireSession();
  const data = await withSession(getDb(), session, async (tx) => {
    try {
      const tenant = await getTenant(tx);
      const today = localDateInTimezone(new Date(), tenant.timezone);
      const isHrAll = await hasPermission(tx, "hr.all");
      const isHr = await hasPermission(tx, "hr");
      const settings = await getAttendanceSettings(tx);
      const workTypes = await listWorkTypes(tx, isHrAll);
      const assignments = await listWorkAssignments(tx);
      const placeAssignments = await listPlaceAssignments(tx);
      let hrEmployees: Array<{ id: string; empNo: string; name: string }> = [];
      if (isHr) {
        const picker = await tx.execute<{ id: string; emp_no: string; name: string }>(
          sql`select id, emp_no, name from public.employees where registered and public.app_attendance_hr(id) order by emp_no limit 200`,
        );
        hrEmployees = picker.rows.map((r) => ({
          id: r.id,
          empNo: r.emp_no,
          name: r.name,
        }));
      }
      return {
        ok: true as const,
        today,
        isHrAll,
        isHr,
        settings,
        workTypes,
        assignments,
        placeAssignments,
        hrEmployees,
      };
    } catch {
      return { ok: false as const };
    }
  });

  if (!data.ok) {
    return <p className="alert">근무 유형·설정을 조회할 권한이 없습니다.</p>;
  }

  return (
    <>
      <section className="panel">
        <h2>근무 유형 목록 ({data.workTypes.length})</h2>
        {data.workTypes.length === 0 ? (
          <p className="empty">등록된 근무 유형이 없습니다.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>코드</th>
                  <th>이름</th>
                  <th>종류</th>
                  <th>근로요일</th>
                  <th>기준 시각</th>
                  <th>휴게</th>
                  <th>상태</th>
                  {data.isHrAll && <th>관리</th>}
                </tr>
              </thead>
              <tbody>
                {data.workTypes.map((wt) => (
                  <tr key={wt.id}>
                    <td className="nowrap">{wt.code}</td>
                    <td>{wt.name}</td>
                    <td className="nowrap">
                      <span className="badge">{WORK_TYPE_KIND_LABELS[wt.kind]}</span>
                    </td>
                    <td className="nowrap">
                      {wt.workDays.map((d) => WEEKDAY_LABELS[d]).join("·")}
                    </td>
                    <td className="nowrap">
                      {formatMinuteOfDay(wt.startMinute)} ~ {formatMinuteOfDay(wt.endMinute)}
                    </td>
                    <td className="nowrap">
                      {wt.autoBreakStatutory ? "법정 자동" : "수동"}
                      {wt.fixedBreakMinutes > 0 ? ` (최소 ${wt.fixedBreakMinutes}분)` : ""}
                    </td>
                    <td>
                      <span className="badge">{wt.active ? "사용 중" : "중지됨"}</span>
                    </td>
                    {data.isHrAll && (
                      <td>
                        <ToggleWorkTypeButton workTypeId={wt.id} active={wt.active} />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {data.isHrAll && (
        <section className="panel">
          <h2>새 근무 유형 등록 (전사 HR)</h2>
          <CreateWorkTypeForm />
        </section>
      )}

      {data.isHr && (
        <section className="panel">
          <h2>사원 근무 유형 시점 배정</h2>
          <AssignWorkTypeForm
            employees={data.hrEmployees}
            workTypes={data.workTypes.filter((w) => w.active)}
            defaultDate={data.today}
          />
        </section>
      )}

      <section className="panel">
        <h2>근무 유형 배정 이력</h2>
        {data.assignments.length === 0 ? (
          <p className="empty">배정된 이력이 없습니다.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>사번</th>
                  <th>근무 유형</th>
                  <th>적용 시작</th>
                  <th>적용 종료</th>
                  <th>메모</th>
                </tr>
              </thead>
              <tbody>
                {data.assignments.map((a) => (
                  <tr key={a.id}>
                    <td className="nowrap">{a.empNo}</td>
                    <td>
                      <span className="badge">{WORK_TYPE_KIND_LABELS[a.workTypeKind]}</span>{" "}
                      {a.workTypeName} ({a.workTypeCode})
                      {a.startMinute !== null && ` · ${formatMinuteOfDay(a.startMinute)} 출근`}
                    </td>
                    <td className="nowrap">{a.effectiveFrom}</td>
                    <td className="nowrap">{a.effectiveTo ?? "진행 중"}</td>
                    <td>{a.note ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" id="place-rules">
        <h2>체크 장소 규칙</h2>
        <p>
          회사 기본은{" "}
          <span className="badge">{PLACE_RULE_LABELS[data.settings.defaultPlaceRule]}</span>
          입니다. 따로 배정한 사원은 배정한 규칙을 따릅니다.
        </p>
        <ul>
          {(["office", "hybrid", "remote"] as const).map((rule) => (
            <li key={rule}>
              <strong>{PLACE_RULE_LABELS[rule]}</strong>: {PLACE_RULE_HELP[rule]}
            </li>
          ))}
        </ul>
        {!data.settings.ipRestrictionEnabled &&
          data.settings.locationRestrictionEnabled &&
          !attendanceLocationEnabled() && (
            <p className="alert">
              지금은 위치 확인을 제공하지 않아 사업장을 확인할 방법이 없습니다. 출근 전용·혼합의
              사무실 체크는 모두 사유를 적고 승인받습니다. 사내 네트워크 확인을 켜 주세요.
            </p>
          )}
        {data.isHr && <AssignPlaceRuleForm employees={data.hrEmployees} defaultDate={data.today} />}
        {data.placeAssignments.length === 0 ? (
          <p className="empty">따로 배정한 사원이 없습니다.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>사번</th>
                  <th>장소 규칙</th>
                  <th>적용 시작</th>
                  <th>적용 종료</th>
                  <th>메모</th>
                </tr>
              </thead>
              <tbody>
                {data.placeAssignments.map((a) => (
                  <tr key={a.id}>
                    <td className="nowrap">{a.empNo}</td>
                    <td className="nowrap">
                      <span className="badge">{PLACE_RULE_LABELS[a.rule]}</span>
                    </td>
                    <td className="nowrap">{a.effectiveFrom}</td>
                    <td className="nowrap">{a.effectiveTo ?? "진행 중"}</td>
                    <td>{a.note ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {data.isHrAll && (
        <section className="panel">
          <h2>회사 근태 기본 설정 (전사 HR)</h2>
          <AttendanceSettingsForm
            settings={data.settings}
            locationAvailable={attendanceLocationEnabled()}
          />
        </section>
      )}
    </>
  );
}
